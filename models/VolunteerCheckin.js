'use strict';

/**
 * Optional volunteer feedback check-ins (SL-DAY-28).
 *
 * After a volunteer's 3rd completed shift, and again at every 10th (10, 20,
 * 30, ...), the volunteer dashboard offers a short optional form: how it is
 * going, what would help, and anything else. Only the most recent checkpoint
 * reached is offered; older missed ones are not chased. "Not now" records a
 * dismissal so the same checkpoint is not offered again.
 *
 * Completed shifts use the attended rule from models/Milestone.js.
 *
 * Staff read submitted responses for their own shelter (row level security).
 * Volunteer names and ids are left out unless staff explicitly ask to show
 * them. No scores, ratings or rankings.
 */

const { pool } = require('../config/database');
const { currentShelterId } = require('../utils/shelterContext');
const Milestone = require('./Milestone');

const FIRST_CHECKPOINT = 3;
const REPEAT_EVERY = 10;
const HELP_MAX = 1000;
const FREE_MAX = 2000;
const LIST_MAX = 200;

const HOW_OPTIONS = Object.freeze([
  { value: 'going_well', label: 'Going well' },
  { value: 'finding_my_feet', label: 'Still finding my feet' },
  { value: 'mixed', label: 'Mixed' },
  { value: 'hard_going', label: 'Hard going' },
]);
const HOW_VALUES = HOW_OPTIONS.map((o) => o.value);

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function requireShelterId() {
  const id = currentShelterId();
  if (!id) throw fail(403, 'Shelter context is missing');
  return id;
}

function normaliseUserId(value) {
  const id = Number(value);
  if (!Number.isInteger(id) || id < 1) throw fail(400, 'Invalid volunteer');
  return id;
}

/** Highest checkpoint reached for a completed-shift count, or null. */
function latestCheckpoint(completed) {
  const n = Math.floor(Number(completed) || 0);
  if (n < FIRST_CHECKPOINT) return null;
  if (n < REPEAT_EVERY) return FIRST_CHECKPOINT;
  return Math.floor(n / REPEAT_EVERY) * REPEAT_EVERY;
}

function isCheckpoint(value) {
  const n = Number(value);
  if (!Number.isInteger(n)) return false;
  return n === FIRST_CHECKPOINT || (n >= REPEAT_EVERY && n % REPEAT_EVERY === 0);
}

function howLabel(value) {
  const found = HOW_OPTIONS.find((o) => o.value === value);
  return found ? found.label : null;
}

function cleanText(raw, max, label) {
  if (raw == null) return null;
  const text = String(raw).trim();
  if (!text) return null;
  if (text.length > max) throw fail(400, `${label} must be ${max} characters or fewer.`);
  return text;
}

function cleanHow(raw) {
  if (raw == null || raw === '') return null;
  const value = String(raw).trim();
  if (!HOW_VALUES.includes(value)) throw fail(400, 'Choose one of the listed options.');
  return value;
}

async function answeredCheckpoint(userId, checkpoint) {
  const [rows] = await pool.execute(
    `SELECT id, status
       FROM volunteer_feedback_checkins
      WHERE user_id = ? AND checkpoint_shift_count = ?`,
    [userId, checkpoint]
  );
  return rows && rows[0] ? rows[0] : null;
}

async function assertVolunteer(userId) {
  const [rows] = await pool.execute(
    `SELECT user_id, role, anonymised_at FROM users WHERE user_id = ?`,
    [userId]
  );
  const row = rows && rows[0];
  if (!row || row.role !== 'volunteer' || row.anonymised_at) {
    throw fail(403, 'Check-ins are for volunteers');
  }
}

/**
 * Whether a check-in is due for this volunteer right now.
 * Returns { due, checkpoint, completed_shifts, options }.
 */
async function statusForUser(userId) {
  requireShelterId();
  const id = normaliseUserId(userId);
  const completed = await Milestone.attendedCountForUser(id);
  const checkpoint = latestCheckpoint(completed);
  let due = false;
  if (checkpoint != null) {
    const existing = await answeredCheckpoint(id, checkpoint);
    due = !existing;
  }
  return {
    due,
    checkpoint: due ? checkpoint : null,
    completed_shifts: completed,
    options: HOW_OPTIONS,
  };
}

async function record(userId, { status, howItWent = null, whatWouldHelp = null, freeText = null }) {
  requireShelterId();
  const id = normaliseUserId(userId);
  await assertVolunteer(id);
  const completed = await Milestone.attendedCountForUser(id);
  const checkpoint = latestCheckpoint(completed);
  if (checkpoint == null) throw fail(409, 'No check-in is due yet.');
  const existing = await answeredCheckpoint(id, checkpoint);
  if (existing) throw fail(409, 'This check-in has already been answered.');

  const [result] = await pool.execute(
    `INSERT INTO volunteer_feedback_checkins
       (user_id, checkpoint_shift_count, completed_shifts_at_submission,
        status, how_it_went, what_would_help, free_text)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (shelter_id, user_id, checkpoint_shift_count) DO NOTHING
     RETURNING id`,
    [id, checkpoint, completed, status, howItWent, whatWouldHelp, freeText]
  );
  if (!result || Number(result.affectedRows) === 0) {
    throw fail(409, 'This check-in has already been answered.');
  }
  return { id: result.insertId == null ? null : Number(result.insertId), checkpoint, status };
}

async function submit(userId, body = {}) {
  const howItWent = cleanHow(body.how_it_went ?? body.howItWent);
  const whatWouldHelp = cleanText(body.what_would_help ?? body.whatWouldHelp, HELP_MAX, 'What would help');
  const freeText = cleanText(body.free_text ?? body.freeText, FREE_MAX, 'Anything else');
  if (!howItWent && !whatWouldHelp && !freeText) {
    throw fail(400, 'Answer at least one question, or choose Not now.');
  }
  return record(userId, { status: 'submitted', howItWent, whatWouldHelp, freeText });
}

async function dismiss(userId) {
  return record(userId, { status: 'dismissed' });
}

function mapResponse(row, { showNames }) {
  const item = {
    id: Number(row.id),
    checkpoint: Number(row.checkpoint_shift_count),
    how_it_went: row.how_it_went || null,
    how_it_went_label: howLabel(row.how_it_went),
    what_would_help: row.what_would_help || null,
    free_text: row.free_text || null,
    created_at: row.created_at,
  };
  if (showNames) {
    const name = [row.first_name, row.last_name].filter(Boolean).join(' ').trim();
    item.user_id = Number(row.user_id);
    item.volunteer_name = name || 'Volunteer';
  }
  return item;
}

/**
 * Submitted responses for the current shelter, newest first.
 * Names and user ids are only selected when showNames is true.
 */
async function listForShelter({ showNames = false, limit = 100 } = {}) {
  requireShelterId();
  const capped = Math.min(Math.max(Number(limit) || 100, 1), LIST_MAX);
  const nameCols = showNames ? ', c.user_id, u.first_name, u.last_name' : '';
  const nameJoin = showNames ? 'LEFT JOIN users u ON u.user_id = c.user_id' : '';
  const [rows] = await pool.execute(
    `SELECT c.id, c.checkpoint_shift_count, c.how_it_went, c.what_would_help,
            c.free_text, c.created_at${nameCols}
       FROM volunteer_feedback_checkins c
       ${nameJoin}
      WHERE c.status = 'submitted'
      ORDER BY c.created_at DESC, c.id DESC
      LIMIT ${capped}`,
    []
  );
  return (rows || []).map((row) => mapResponse(row, { showNames }));
}

module.exports = {
  FIRST_CHECKPOINT,
  REPEAT_EVERY,
  HELP_MAX,
  FREE_MAX,
  HOW_OPTIONS,
  HOW_VALUES,
  latestCheckpoint,
  isCheckpoint,
  howLabel,
  statusForUser,
  submit,
  dismiss,
  listForShelter,
};
