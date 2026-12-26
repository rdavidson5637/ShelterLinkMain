'use strict';

const crypto = require('crypto');
const validator = require('validator');
const { pool } = require('../config/database');
const { todayIso, calendarDay } = require('../utils/shelterTime');
const {
  VISIBLE_PIPELINE_STAGES,
  NUDGE_THRESHOLD_DAYS,
  evaluateApplicantPipeline,
  buildVisiblePipeline,
  toVolunteerSafePipeline,
} = require('../utils/onboardingPipeline');
const { currentSchemeKey } = require('../utils/vettingScheme');

const CHECK_TYPES = new Set([
  'accessni_basic',
  'accessni_standard',
  'accessni_enhanced',
  'other',
]);

const CHECK_STATUSES = new Set([
  'not_required',
  'requested',
  'pending',
  'clear',
  'flagged',
  'expired',
]);

const REFERENCE_STATUSES = new Set(['pending', 'requested', 'received', 'declined', 'expired']);

const REFERENCE_TOKEN_TTL_DAYS = 14;
const MAX_REFEREES_PER_VOLUNTEER = 5;
const STAFF_WARN_DAYS = 60;

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function generateReferenceToken() {
  return crypto.randomBytes(32).toString('hex');
}

function normalizeRefereeEmail(value) {
  const email = String(value || '').trim().toLowerCase();
  if (!email || !validator.isEmail(email)) return null;
  return email;
}

function toSafeReference(row, { includeComments = false } = {}) {
  if (!row) return null;
  const base = {
    id: Number(row.id),
    user_id: Number(row.user_id),
    referee_name: row.referee_name,
    referee_email: row.referee_email,
    referee_relationship: row.referee_relationship || null,
    created_at: row.created_at || row.requested_at || null,
    requested_at: row.requested_at || null,
    expires_at: row.expires_at || null,
    responded_at: row.responded_at || null,
    status: row.status,
  };
  if (includeComments) {
    base.is_suitable = row.is_suitable == null ? null : Number(row.is_suitable);
    base.comments = row.comments || null;
  }
  return base;
}

function mapCheck(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    user_id: Number(row.user_id),
    check_type: row.check_type,
    reference_number: row.reference_number || null,
    issued_on: row.issued_on || null,
    expires_on: row.expires_on || null,
    status: row.status,
    notes: row.notes || null,
    updated_by: row.updated_by != null ? Number(row.updated_by) : null,
    updated_at: row.updated_at,
  };
}

function toSafeCheck(row, { includeReference = false, includeNotes = false } = {}) {
  const full = mapCheck(row);
  if (!full) return null;
  if (!includeReference) delete full.reference_number;
  if (!includeNotes) {
    delete full.notes;
    delete full.updated_by;
  }
  return full;
}

function normalizeCheckType(value) {
  if (value == null || value === '') return null;
  const v = String(value).trim();
  return CHECK_TYPES.has(v) ? v : null;
}

function normalizeCheckStatus(value) {
  if (value == null || value === '') return null;
  const v = String(value).trim();
  return CHECK_STATUSES.has(v) ? v : null;
}

/**
 * Applicant-supplied referee nomination. Saved with status='pending', no token,
 * and no expiry. No email is ever sent until staff explicitly click Send.
 */
async function nominateReference({
  userId,
  refereeName,
  refereeEmail,
  refereeRelationship = null,
} = {}) {
  if (!userId) throw new Error('userId is required');
  const name = String(refereeName || '').trim();
  if (!name) {
    const err = new Error('Referee name is required');
    err.statusCode = 400;
    throw err;
  }
  const email = normalizeRefereeEmail(refereeEmail);
  if (!email) {
    const err = new Error('A valid referee email address is required');
    err.statusCode = 400;
    throw err;
  }
  const relationship = refereeRelationship ? String(refereeRelationship).trim().slice(0, 200) : null;

  const existing = await listReferencesForUser(userId, { includeComments: false });
  if (
    existing.some(
      (r) =>
        String(r.referee_email || '').toLowerCase() === email &&
        ['pending', 'requested', 'received'].includes(r.status)
    )
  ) {
    const err = new Error('This referee email is already listed on your application');
    err.statusCode = 409;
    throw err;
  }
  if (existing.length >= MAX_REFEREES_PER_VOLUNTEER) {
    const err = new Error(`You can list up to ${MAX_REFEREES_PER_VOLUNTEER} referees`);
    err.statusCode = 400;
    throw err;
  }

  const sql = `
    INSERT INTO volunteer_references
      (user_id, referee_name, referee_email, referee_relationship, requested_at, token_hash, expires_at, status)
    VALUES (?, ?, ?, ?, NULL, NULL, NULL, 'pending')
  `;
  const [result] = await pool.execute(sql, [
    userId,
    name.slice(0, 200),
    email,
    relationship || null,
  ]);
  const row = await findReferenceById(result.insertId);
  return toSafeReference(row, { includeComments: false });
}

async function deletePendingReference(id, userId) {
  if (!id || !userId) return false;
  const [result] = await pool.execute(
    `DELETE FROM volunteer_references WHERE id = ? AND user_id = ? AND status = 'pending'`,
    [id, userId]
  );
  return Number(result.affectedRows) > 0;
}

/**
 * Staff-triggered send (or resend after expiry) for an existing referee row.
 * Generates a fresh 14-day token and moves status to 'requested'.
 */
async function issueReferenceRequest(id, { requestedBy = null, expiresAt = null } = {}) {
  const row = await findReferenceById(id);
  if (!row) return { ok: false, error: 'not_found' };
  if (row.status !== 'pending' && row.status !== 'expired') {
    return { ok: false, error: 'invalid_status', reference: toSafeReference(row, { includeComments: true }) };
  }

  const token = generateReferenceToken();
  const tokenHash = hashToken(token);
  const expires =
    expiresAt ||
    new Date(Date.now() + REFERENCE_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000);

  const [result] = await pool.execute(
    `
      UPDATE volunteer_references
      SET token_hash = ?,
          requested_at = CURRENT_TIMESTAMP,
          requested_by = ?,
          expires_at = ?,
          responded_at = NULL,
          is_suitable = NULL,
          comments = NULL,
          status = 'requested'
      WHERE id = ? AND status IN ('pending', 'expired')
    `,
    [tokenHash, requestedBy || null, expires, row.id]
  );
  if (!result.affectedRows) {
    return { ok: false, error: 'invalid_status' };
  }
  const updated = await findReferenceById(row.id);
  return {
    ok: true,
    reference: toSafeReference(updated, { includeComments: true }),
    token,
  };
}

/** The request email failed. Put the reference back so staff can send it again. */
async function markReferenceUnsent(id) {
  await pool.execute(
    `
      UPDATE volunteer_references
      SET status = 'pending', requested_at = NULL, expires_at = NULL
      WHERE id = ? AND status = 'requested'
    `,
    [id]
  );
}

async function createReferenceRequest({
  userId,
  refereeName,
  refereeEmail,
  refereeRelationship = null,
  requestedBy = null,
  expiresAt = null,
} = {}) {
  if (!userId) throw new Error('userId is required');
  if (!refereeName || !String(refereeName).trim()) throw new Error('refereeName is required');
  const email = normalizeRefereeEmail(refereeEmail);
  if (!email) {
    const err = new Error('A valid referee email address is required');
    err.statusCode = 400;
    throw err;
  }

  const token = generateReferenceToken();
  const tokenHash = hashToken(token);
  const expires =
    expiresAt ||
    new Date(Date.now() + REFERENCE_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000);

  const sql = `
    INSERT INTO volunteer_references
      (user_id, referee_name, referee_email, referee_relationship, requested_by, token_hash, expires_at, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'requested')
  `;
  const [result] = await pool.execute(sql, [
    userId,
    String(refereeName).trim().slice(0, 200),
    email,
    refereeRelationship ? String(refereeRelationship).trim().slice(0, 200) : null,
    requestedBy || null,
    tokenHash,
    expires,
  ]);

  const row = await findReferenceById(result.insertId);
  return { reference: toSafeReference(row, { includeComments: true }), token };
}

async function findReferenceById(id) {
  const [rows] = await pool.execute(
    `SELECT * FROM volunteer_references WHERE id = ? LIMIT 1`,
    [id]
  );
  return rows[0] || null;
}

async function findReferenceByToken(token) {
  if (!token) return null;
  const tokenHash = hashToken(token);
  const [rows] = await pool.execute(
    `SELECT * FROM volunteer_references WHERE token_hash = ? LIMIT 1`,
    [tokenHash]
  );
  return rows[0] || null;
}

async function listReferencesForUser(userId, { includeComments = false } = {}) {
  const [rows] = await pool.execute(
    `
      SELECT *
      FROM volunteer_references
      WHERE user_id = ?
      ORDER BY COALESCE(requested_at, created_at) DESC, id DESC
    `,
    [userId]
  );
  return (Array.isArray(rows) ? rows : []).map((row) =>
    toSafeReference(row, { includeComments })
  );
}

async function listReferencesForUsers(userIds = [], { includeComments = false } = {}) {
  const unique = [...new Set(userIds.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0))];
  const map = new Map();
  if (!unique.length) return map;
  const placeholders = unique.map(() => '?').join(', ');
  const [rows] = await pool.execute(
    `
      SELECT *
      FROM volunteer_references
      WHERE user_id IN (${placeholders})
      ORDER BY COALESCE(requested_at, created_at) DESC, id DESC
    `,
    unique
  );
  for (const row of Array.isArray(rows) ? rows : []) {
    const uid = Number(row.user_id);
    if (!map.has(uid)) map.set(uid, []);
    map.get(uid).push(toSafeReference(row, { includeComments }));
  }
  return map;
}

/**
 * `isSuitable` is tri-state: `true`/`false` when the referee gave an answer,
 * `null`/`undefined` when they didn't. Treating "no answer" the same as an
 * explicit "not suitable" would silently flag volunteers nobody actually
 * flagged — see `reference_flagged` in the onboarding pipeline.
 */
async function submitReferenceResponse(token, { isSuitable = null, comments = null, declined = false } = {}) {
  const row = await findReferenceByToken(token);
  if (!row) return { ok: false, error: 'not_found' };
  if (row.status !== 'requested') {
    return { ok: false, error: 'already_responded', reference: toSafeReference(row) };
  }
  if (row.expires_at && new Date(row.expires_at).getTime() < Date.now()) {
    await pool.execute(
      `UPDATE volunteer_references SET status = 'expired' WHERE id = ? AND status = 'requested'`,
      [row.id]
    );
    return { ok: false, error: 'expired' };
  }

  const status = declined ? 'declined' : 'received';
  const suitable = declined || isSuitable == null ? null : isSuitable ? 1 : 0;
  const [result] = await pool.execute(
    `
      UPDATE volunteer_references
      SET status = ?,
          responded_at = CURRENT_TIMESTAMP,
          is_suitable = ?,
          comments = ?
      WHERE id = ? AND status = 'requested'
    `,
    [status, suitable, comments != null ? String(comments).slice(0, 5000) : null, row.id]
  );
  if (!result.affectedRows) {
    return { ok: false, error: 'already_responded' };
  }
  const updated = await findReferenceById(row.id);
  return { ok: true, reference: toSafeReference(updated) };
}

async function expireStaleReferences(now = new Date()) {
  const [result] = await pool.execute(
    `
      UPDATE volunteer_references
      SET status = 'expired'
      WHERE status = 'requested'
        AND expires_at < ?
    `,
    [now]
  );
  return Number(result.affectedRows) || 0;
}

async function upsertBackgroundCheck({
  userId,
  checkType,
  referenceNumber = null,
  issuedOn = null,
  expiresOn = null,
  status = 'pending',
  notes = null,
  updatedBy = null,
  id = null,
} = {}) {
  if (!userId) throw new Error('userId is required');
  const type = normalizeCheckType(checkType);
  if (!type) throw new Error('Invalid check_type');
  const safeStatus = normalizeCheckStatus(status) || 'pending';

  if (id) {
    const [result] = await pool.execute(
      `
        UPDATE background_checks
        SET check_type = ?,
            reference_number = ?,
            issued_on = ?,
            expires_on = ?,
            status = ?,
            notes = ?,
            updated_by = ?,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND user_id = ?
      `,
      [
        type,
        referenceNumber || null,
        issuedOn || null,
        expiresOn || null,
        safeStatus,
        notes || null,
        updatedBy,
        id,
        userId,
      ]
    );
    if (!result.affectedRows) return null;
    return findBackgroundCheckById(id, { full: true });
  }

  const [result] = await pool.execute(
    `
      INSERT INTO background_checks
        (user_id, check_type, reference_number, issued_on, expires_on, status, notes, updated_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `,
    [
      userId,
      type,
      referenceNumber || null,
      issuedOn || null,
      expiresOn || null,
      safeStatus,
      notes || null,
      updatedBy,
    ]
  );
  return findBackgroundCheckById(result.insertId, { full: true });
}

async function findBackgroundCheckById(id, { full = false } = {}) {
  const [rows] = await pool.execute(
    `SELECT * FROM background_checks WHERE id = ? LIMIT 1`,
    [id]
  );
  const row = rows[0] || null;
  return full ? mapCheck(row) : toSafeCheck(row);
}

async function listBackgroundChecksForUser(userId, options = {}) {
  const [rows] = await pool.execute(
    `
      SELECT *
      FROM background_checks
      WHERE user_id = ?
      ORDER BY updated_at DESC, id DESC
    `,
    [userId]
  );
  return rows.map((row) => toSafeCheck(row, options));
}

/**
 * Calendar day the check must still be valid. A future shift uses its start
 * date. A missing or past start date uses today in the shelter timezone.
 */
function shiftCoverageDay(opportunity, now = new Date()) {
  const today = todayIso(now);
  const start = calendarDay(
    opportunity && (opportunity.start_date || opportunity.startDate)
  );
  if (!start || start < today) return today;
  return start;
}

function checkLabel(checkType) {
  return String(checkType || 'background').replace(/_/g, ' ');
}

/**
 * True when volunteer has a clear, non-expired check of the required type.
 */
async function hasClearCheck(userId, checkType, now = new Date()) {
  const type = normalizeCheckType(checkType);
  if (!type) return true;
  const today = String(now.toISOString()).slice(0, 10);
  const [rows] = await pool.execute(
    `
      SELECT id
      FROM background_checks
      WHERE user_id = ?
        AND check_type = ?
        AND status = 'clear'
        AND (expires_on IS NULL OR expires_on >= ?)
      LIMIT 1
    `,
    [userId, type, today]
  );
  return rows.length > 0;
}

/**
 * Whether a required check is clear on the shift date, not only today.
 * `ok` is true when the shift does not require a check.
 */
async function assessRequiredCheck(userId, opportunity, now = new Date()) {
  const checkType = normalizeCheckType(
    opportunity &&
      (opportunity.required_background_check_type || opportunity.requiredBackgroundCheckType)
  );
  if (!checkType) return { ok: true };

  const coverDay = shiftCoverageDay(opportunity, now);
  const today = todayIso(now);
  const covers = await hasClearCheck(userId, checkType, new Date(`${coverDay}T12:00:00.000Z`));
  if (covers) return { ok: true, checkType, coverDay };

  let expiresBeforeShift = false;
  if (coverDay > today) {
    expiresBeforeShift = await hasClearCheck(userId, checkType, now);
  }
  return { ok: false, checkType, coverDay, expiresBeforeShift };
}

function requiredCheckMessage(assessment, action = 'apply') {
  const label = checkLabel(assessment && assessment.checkType);
  if (assessment && assessment.expiresBeforeShift) {
    return `This shift is on ${assessment.coverDay}. A clear ${label} check has to still be valid that day.`;
  }
  if (action === 'accept') {
    return `This volunteer needs a clear ${label} background check before they can be accepted.`;
  }
  if (action === 'claim') {
    return `This shift requires a clear ${label} background check before you can claim it.`;
  }
  return `This opportunity requires a clear ${label} background check before you can apply.`;
}

async function markExpiredChecks(now = new Date()) {
  const today = String(now.toISOString()).slice(0, 10);
  const [result] = await pool.execute(
    `
      UPDATE background_checks
      SET status = 'expired', updated_at = CURRENT_TIMESTAMP
      WHERE status IN ('clear', 'pending', 'requested')
        AND expires_on IS NOT NULL
        AND expires_on < ?
    `,
    [today]
  );
  return Number(result.affectedRows) || 0;
}

async function findChecksNeedingStaffWarning(now = new Date(), days = STAFF_WARN_DAYS) {
  const today = String(now.toISOString()).slice(0, 10);
  const warnDate = new Date(now);
  warnDate.setUTCDate(warnDate.getUTCDate() + Number(days) || STAFF_WARN_DAYS);
  const warnDay = String(warnDate.toISOString()).slice(0, 10);

  const [rows] = await pool.execute(
    `
      SELECT
        bc.*,
        u.first_name,
        u.last_name
      FROM background_checks bc
      INNER JOIN users u ON u.user_id = bc.user_id
      WHERE bc.status = 'clear'
        AND bc.expires_on IS NOT NULL
        AND bc.expires_on >= ?
        AND bc.expires_on <= ?
      ORDER BY bc.expires_on ASC, bc.id ASC
    `,
    [today, warnDay]
  );
  if (!Array.isArray(rows)) return [];
  return rows.map((row) => ({
    ...toSafeCheck(row),
    first_name: row.first_name,
    last_name: row.last_name,
  }));
}

/**
 * Accepted future shifts whose required check is not clear on the shift date.
 * Names and shift titles only. No reference numbers or notes.
 */
async function findRosteredShiftsMissingCheck(now = new Date()) {
  const today = todayIso(now);
  const [rows] = await pool.execute(
    `
      SELECT
        u.user_id,
        u.first_name,
        u.last_name,
        o.opportunity_id,
        o.title,
        o.start_date,
        o.required_background_check_type AS check_type
      FROM applications a
      INNER JOIN opportunities o ON o.opportunity_id = a.opportunity_id
      INNER JOIN users u ON u.user_id = a.user_id
      WHERE a.status IN ('accepted', 'approved')
        AND o.required_background_check_type IS NOT NULL
        AND o.start_date::date >= ?::date
        AND NOT EXISTS (
          SELECT 1
          FROM background_checks bc
          WHERE bc.user_id = a.user_id
            AND bc.check_type = o.required_background_check_type
            AND bc.status = 'clear'
            AND (bc.expires_on IS NULL OR o.start_date::date <= bc.expires_on)
        )
      ORDER BY o.start_date ASC, u.last_name ASC, u.user_id ASC
      LIMIT 50
    `,
    [today]
  );
  if (!Array.isArray(rows)) return [];
  return rows.map((row) => ({
    user_id: row.user_id,
    first_name: row.first_name,
    last_name: row.last_name,
    opportunity_id: row.opportunity_id,
    title: row.title,
    start_date: row.start_date,
    check_type: row.check_type,
  }));
}

/**
 * Volunteer-facing onboarding checklist (no referee comments).
 */
async function getOnboardingChecklist(userId) {
  const VolunteerProfile = require('./VolunteerProfile');
  const Waiver = require('./Waiver');

  const profile = await VolunteerProfile.findByUserId(userId);
  const references = await listReferencesForUser(userId, { includeComments: false });
  const checks = await listBackgroundChecksForUser(userId, { includeReference: true });
  const pendingWaivers = await Waiver.findPendingForUser(userId);

  const pendingRefs = references.filter((r) => r.status === 'pending');
  const requestedRefs = references.filter((r) => r.status !== 'pending');
  const receivedRefs = references.filter((r) => r.status === 'received');
  const clearChecks = checks.filter(
    (c) =>
      c.status === 'clear' &&
      (!c.expires_on || String(c.expires_on).slice(0, 10) >= new Date().toISOString().slice(0, 10))
  );

  let pipelineSummary = null;
  try {
    const evaluated = await getOnboardingPipelineForUser(userId);
    if (evaluated) {
      pipelineSummary = toVolunteerSafePipeline(evaluated);
    }
  } catch {
    pipelineSummary = null;
  }

  if (!pipelineSummary) {
    const fallback = evaluateApplicantPipeline({
      user_id: userId,
      has_profile: Boolean(profile),
      approved: Boolean(profile && Number(profile.approved) === 1),
      pending_waiver_count: pendingWaivers.length,
      references_pending: pendingRefs.length,
      references_requested: references.filter((r) => r.status === 'requested').length,
      references_received: receivedRefs.length,
      references_declined: references.filter((r) => r.status === 'declined').length,
      references_expired: references.filter((r) => r.status === 'expired').length,
      clear_checks: clearChecks.length,
      pending_checks: checks.filter((c) => c.status === 'pending' || c.status === 'requested').length,
      flagged_checks: checks.filter((c) => c.status === 'flagged').length,
      created_at: profile && profile.created_at ? profile.created_at : null,
      profile_created_at: profile && profile.created_at ? profile.created_at : null,
    }, { vettingScheme: await currentSchemeKey() });
    pipelineSummary = toVolunteerSafePipeline(fallback);
  }

  return {
    profile_complete: Boolean(profile),
    profile_approved: Boolean(profile && Number(profile.approved) === 1),
    references_pending: pendingRefs.length,
    references_requested: requestedRefs.length,
    references_received: receivedRefs.length,
    references: references,
    background_checks: checks,
    has_clear_background_check: clearChecks.length > 0,
    pending_waivers: pendingWaivers.map((w) => ({
      id: w.id,
      title: w.title,
      version: w.version,
    })),
    waivers_complete: pendingWaivers.length === 0,
    pipeline: pipelineSummary,
  };
}

const PIPELINE_STAGES = [
  'needs_profile',
  'awaiting_approval',
  'needs_waiver',
  'needs_references',
  'reference_flagged',
  'needs_accessni',
  'ready',
];

/**
 * Classify a volunteer into the first incomplete onboarding stage.
 *
 * A reference with status='received' only means the referee responded —
 * it does NOT mean they vouched for the volunteer. `referencesFlagged` must
 * be checked separately so a referee's explicit "not suitable" blocks
 * `ready` instead of being silently absorbed into "references complete".
 */
function classifyOnboardingStage({
  hasProfile,
  approved,
  waiversComplete,
  referencesReceived,
  referencesFlagged = 0,
  hasClearCheck,
}) {
  if (!hasProfile) return 'needs_profile';
  if (!approved) return 'awaiting_approval';
  if (!waiversComplete) return 'needs_waiver';
  if (!(Number(referencesReceived) > 0)) return 'needs_references';
  if (Number(referencesFlagged) > 0) return 'reference_flagged';
  if (!hasClearCheck) return 'needs_accessni';
  return 'ready';
}

/**
 * Query volunteer rows enriched with existing application, reference,
 * background check, induction checklist, induction/shadow booking, buddy,
 * training-gate, and audit nudge data (all tenant-scoped via RLS).
 */
async function queryPipelineRows({ today, userId = null } = {}) {
  const params = [today, today];
  let userFilter = '';
  if (userId != null) {
    userFilter = 'AND u.user_id = ?';
    params.push(Number(userId));
  }

  const [rows] = await pool.execute(
    `
      SELECT
        u.user_id,
        u.email,
        u.first_name,
        u.last_name,
        u.name,
        u.phone,
        u.created_at,
        vp.profile_id,
        vp.created_at AS profile_created_at,
        COALESCE(vp.approved, 0) AS approved,
        -- Same rule as Waiver.findPendingForUser, for everyone in one query.
        (
          SELECT COUNT(*)::int
          FROM waivers w
          WHERE w.active = 1
            AND NOT EXISTS (
              SELECT 1
              FROM waiver_acceptances wa
              WHERE wa.waiver_id = w.id
                AND wa.user_id = u.user_id
                AND (wa.version = w.version OR w.requires_reacceptance = 0)
            )
        ) AS pending_waivers,
        (
          SELECT COUNT(*)::int
          FROM volunteer_references vr
          WHERE vr.user_id = u.user_id AND vr.status = 'pending'
        ) AS references_pending,
        (
          SELECT COUNT(*)::int
          FROM volunteer_references vr
          WHERE vr.user_id = u.user_id AND vr.status = 'requested'
        ) AS references_requested,
        (
          SELECT COUNT(*)::int
          FROM volunteer_references vr
          WHERE vr.user_id = u.user_id AND vr.status = 'received'
        ) AS references_received,
        (
          SELECT COUNT(*)::int
          FROM volunteer_references vr
          WHERE vr.user_id = u.user_id
            AND vr.status = 'received'
            AND (vr.is_suitable IS NULL OR vr.is_suitable = 1)
        ) AS references_suitable,
        (
          SELECT COUNT(*)::int
          FROM volunteer_references vr
          WHERE vr.user_id = u.user_id AND vr.status = 'received' AND vr.is_suitable = 0
        ) AS references_flagged,
        (
          SELECT COUNT(*)::int
          FROM volunteer_references vr
          WHERE vr.user_id = u.user_id AND vr.status = 'declined'
        ) AS references_declined,
        (
          SELECT COUNT(*)::int
          FROM volunteer_references vr
          WHERE vr.user_id = u.user_id AND vr.status = 'expired'
        ) AS references_expired,
        (
          SELECT MIN(vr.created_at)
          FROM volunteer_references vr
          WHERE vr.user_id = u.user_id AND vr.status = 'pending'
        ) AS reference_pending_since,
        (
          SELECT MIN(vr.requested_at)
          FROM volunteer_references vr
          WHERE vr.user_id = u.user_id AND vr.status = 'requested'
        ) AS reference_requested_since,
        (
          SELECT vr.referee_name
          FROM volunteer_references vr
          WHERE vr.user_id = u.user_id AND vr.status = 'requested'
          ORDER BY vr.requested_at ASC NULLS LAST, vr.id ASC
          LIMIT 1
        ) AS requested_referee_name,
        (
          SELECT MAX(vr.responded_at)
          FROM volunteer_references vr
          WHERE vr.user_id = u.user_id AND vr.status = 'received' AND vr.is_suitable = 0
        ) AS reference_flagged_since,
        (
          SELECT MAX(vr.responded_at)
          FROM volunteer_references vr
          WHERE vr.user_id = u.user_id
            AND vr.status = 'received'
            AND (vr.is_suitable IS NULL OR vr.is_suitable = 1)
        ) AS reference_received_at,
        (
          SELECT MAX(COALESCE(vr.responded_at, vr.requested_at, vr.created_at))
          FROM volunteer_references vr
          WHERE vr.user_id = u.user_id
        ) AS latest_reference_at,
        (
          SELECT COUNT(*)::int
          FROM background_checks bc
          WHERE bc.user_id = u.user_id
            AND bc.status = 'clear'
            AND (bc.expires_on IS NULL OR bc.expires_on >= ?)
        ) AS clear_checks,
        (
          SELECT COUNT(*)::int
          FROM background_checks bc
          WHERE bc.user_id = u.user_id
            AND bc.status IN ('requested', 'pending')
        ) AS pending_checks,
        (
          SELECT COUNT(*)::int
          FROM background_checks bc
          WHERE bc.user_id = u.user_id
            AND bc.status = 'flagged'
        ) AS flagged_checks,
        (
          SELECT MAX(bc.updated_at)
          FROM background_checks bc
          WHERE bc.user_id = u.user_id
        ) AS latest_check_at,
        (
          SELECT COUNT(*)::int
          FROM induction_checklist_items ici
          WHERE ici.active = 1
        ) AS induction_total,
        (
          SELECT COUNT(*)::int
          FROM induction_checklist_progress icp
          INNER JOIN induction_checklist_items ici ON ici.id = icp.item_id
          WHERE icp.user_id = u.user_id AND ici.active = 1
        ) AS induction_done,
        (
          SELECT COUNT(*)::int
          FROM induction_checklist_items ici
          WHERE ici.active = 1
            AND LOWER(ici.title) NOT LIKE '%shadow%'
        ) AS induction_non_shadow_total,
        (
          SELECT COUNT(*)::int
          FROM induction_checklist_progress icp
          INNER JOIN induction_checklist_items ici ON ici.id = icp.item_id
          WHERE icp.user_id = u.user_id
            AND ici.active = 1
            AND LOWER(ici.title) NOT LIKE '%shadow%'
        ) AS induction_non_shadow_done,
        (
          SELECT COUNT(*)::int
          FROM induction_checklist_items ici
          WHERE ici.active = 1
            AND LOWER(ici.title) LIKE '%shadow%'
        ) AS shadow_checklist_total,
        (
          SELECT COUNT(*)::int
          FROM induction_checklist_progress icp
          INNER JOIN induction_checklist_items ici ON ici.id = icp.item_id
          WHERE icp.user_id = u.user_id
            AND ici.active = 1
            AND LOWER(ici.title) LIKE '%shadow%'
        ) AS shadow_checklist_done,
        (
          SELECT ici.title
          FROM induction_checklist_items ici
          LEFT JOIN induction_checklist_progress icp
            ON icp.item_id = ici.id AND icp.user_id = u.user_id
          WHERE ici.active = 1
            AND LOWER(ici.title) NOT LIKE '%shadow%'
            AND icp.id IS NULL
          ORDER BY ici.sort_order ASC, ici.id ASC
          LIMIT 1
        ) AS next_induction_item_title,
        (
          SELECT MAX(icp.completed_at)
          FROM induction_checklist_progress icp
          INNER JOIN induction_checklist_items ici ON ici.id = icp.item_id
          WHERE icp.user_id = u.user_id AND ici.active = 1
        ) AS latest_induction_at,
        (
          SELECT MAX(icp.completed_at)
          FROM induction_checklist_progress icp
          INNER JOIN induction_checklist_items ici ON ici.id = icp.item_id
          WHERE icp.user_id = u.user_id
            AND ici.active = 1
            AND LOWER(ici.title) NOT LIKE '%shadow%'
        ) AS latest_non_shadow_induction_at,
        (
          SELECT COUNT(*)::int
          FROM shelter_event_signups ses
          INNER JOIN shelter_events se ON se.id = ses.event_id
          WHERE ses.user_id = u.user_id
            AND ses.cancelled_at IS NULL
            AND se.archived_at IS NULL
            AND (
              LOWER(se.title) LIKE '%induct%'
              OR LOWER(se.title) LIKE '%orient%'
              OR LOWER(se.title) LIKE '%tour%'
            )
        ) AS induction_event_booked,
        (
          SELECT MIN(se.event_date)
          FROM shelter_event_signups ses
          INNER JOIN shelter_events se ON se.id = ses.event_id
          WHERE ses.user_id = u.user_id
            AND ses.cancelled_at IS NULL
            AND se.archived_at IS NULL
            AND (
              LOWER(se.title) LIKE '%induct%'
              OR LOWER(se.title) LIKE '%orient%'
              OR LOWER(se.title) LIKE '%tour%'
            )
        ) AS induction_event_date,
        (
          SELECT MAX(ses.signed_up_at)
          FROM shelter_event_signups ses
          INNER JOIN shelter_events se ON se.id = ses.event_id
          WHERE ses.user_id = u.user_id
            AND ses.cancelled_at IS NULL
            AND se.archived_at IS NULL
            AND (
              LOWER(se.title) LIKE '%induct%'
              OR LOWER(se.title) LIKE '%orient%'
              OR LOWER(se.title) LIKE '%tour%'
            )
        ) AS induction_event_signed_up_at,
        (
          SELECT COUNT(*)::int
          FROM applications a
          INNER JOIN opportunities o ON o.opportunity_id = a.opportunity_id
          WHERE a.user_id = u.user_id
            AND a.status IN ('pending', 'accepted', 'approved')
            AND o.status <> 'cancelled'
            AND (
              LOWER(o.title) LIKE '%induct%'
              OR LOWER(o.title) LIKE '%orient%'
              OR LOWER(o.title) LIKE '%tour%'
            )
        ) AS induction_shift_booked,
        (
          SELECT MIN(o.start_date)
          FROM applications a
          INNER JOIN opportunities o ON o.opportunity_id = a.opportunity_id
          WHERE a.user_id = u.user_id
            AND a.status IN ('pending', 'accepted', 'approved')
            AND o.status <> 'cancelled'
            AND (
              LOWER(o.title) LIKE '%induct%'
              OR LOWER(o.title) LIKE '%orient%'
              OR LOWER(o.title) LIKE '%tour%'
            )
        ) AS induction_shift_date,
        (
          SELECT MAX(a.applied_at)
          FROM applications a
          INNER JOIN opportunities o ON o.opportunity_id = a.opportunity_id
          WHERE a.user_id = u.user_id
            AND a.status IN ('pending', 'accepted', 'approved')
            AND o.status <> 'cancelled'
            AND (
              LOWER(o.title) LIKE '%induct%'
              OR LOWER(o.title) LIKE '%orient%'
              OR LOWER(o.title) LIKE '%tour%'
            )
        ) AS induction_shift_applied_at,
        (
          SELECT COUNT(*)::int
          FROM applications a
          INNER JOIN opportunities o ON o.opportunity_id = a.opportunity_id
          WHERE a.user_id = u.user_id
            AND a.status IN ('accepted', 'approved')
            AND (a.checked_in_at IS NOT NULL OR o.status = 'completed')
            AND (
              LOWER(o.title) LIKE '%induct%'
              OR LOWER(o.title) LIKE '%orient%'
              OR LOWER(o.title) LIKE '%tour%'
            )
        ) AS induction_shift_completed,
        (
          SELECT COUNT(*)::int
          FROM applications a
          INNER JOIN opportunities o ON o.opportunity_id = a.opportunity_id
          WHERE a.user_id = u.user_id
            AND a.status IN ('pending', 'accepted', 'approved')
            AND o.status <> 'cancelled'
            AND LOWER(o.title) LIKE '%shadow%'
        ) AS shadow_shift_booked,
        (
          SELECT MIN(o.start_date)
          FROM applications a
          INNER JOIN opportunities o ON o.opportunity_id = a.opportunity_id
          WHERE a.user_id = u.user_id
            AND a.status IN ('pending', 'accepted', 'approved')
            AND o.status <> 'cancelled'
            AND LOWER(o.title) LIKE '%shadow%'
        ) AS shadow_shift_date,
        (
          SELECT MAX(a.applied_at)
          FROM applications a
          INNER JOIN opportunities o ON o.opportunity_id = a.opportunity_id
          WHERE a.user_id = u.user_id
            AND a.status IN ('pending', 'accepted', 'approved')
            AND o.status <> 'cancelled'
            AND LOWER(o.title) LIKE '%shadow%'
        ) AS shadow_shift_applied_at,
        (
          SELECT COUNT(*)::int
          FROM applications a
          INNER JOIN opportunities o ON o.opportunity_id = a.opportunity_id
          WHERE a.user_id = u.user_id
            AND a.status IN ('accepted', 'approved')
            AND (a.checked_in_at IS NOT NULL OR o.status = 'completed')
            AND LOWER(o.title) LIKE '%shadow%'
        ) AS shadow_shift_completed,
        (
          SELECT COUNT(*)::int
          FROM applications a
          INNER JOIN opportunities o ON o.opportunity_id = a.opportunity_id
          WHERE a.user_id = u.user_id
            AND a.status IN ('accepted', 'approved')
            AND (a.checked_in_at IS NOT NULL OR o.status = 'completed')
        ) AS completed_shifts_count,
        (
          SELECT COUNT(*)::int
          FROM volunteer_hours vh
          WHERE vh.user_id = u.user_id AND vh.approved = 1
        ) AS approved_hours_count,
        (
          SELECT vb.buddy_user_id
          FROM volunteer_buddies vb
          WHERE vb.volunteer_user_id = u.user_id
          LIMIT 1
        ) AS buddy_user_id,
        (
          SELECT COALESCE(
            NULLIF(TRIM(CONCAT(COALESCE(bu.first_name, ''), ' ', COALESCE(bu.last_name, ''))), ''),
            bu.name
          )
          FROM volunteer_buddies vb
          INNER JOIN users bu ON bu.user_id = vb.buddy_user_id
          WHERE vb.volunteer_user_id = u.user_id
          LIMIT 1
        ) AS buddy_name,
        (
          SELECT vb.assigned_at
          FROM volunteer_buddies vb
          WHERE vb.volunteer_user_id = u.user_id
          LIMIT 1
        ) AS buddy_assigned_at,
        (
          SELECT COUNT(*)::int
          FROM training_modules tm
          WHERE tm.active = 1
        ) AS training_modules_total,
        (
          SELECT COUNT(DISTINCT ta.module_id)::int
          FROM training_attempts ta
          INNER JOIN training_modules tm ON tm.id = ta.module_id
          WHERE ta.user_id = u.user_id AND ta.passed = 1 AND tm.active = 1
        ) AS training_modules_passed,
        (
          SELECT MAX(ta.attempted_at)
          FROM training_attempts ta
          INNER JOIN training_modules tm ON tm.id = ta.module_id
          WHERE ta.user_id = u.user_id AND ta.passed = 1 AND tm.active = 1
        ) AS latest_training_at,
        (
          SELECT COUNT(*)::int
          FROM volunteer_qualifications vq
          WHERE vq.user_id = u.user_id
            AND (vq.expires_at IS NULL OR vq.expires_at >= ?)
        ) AS active_qualifications_count,
        (
          SELECT MAX(al.created_at)
          FROM audit_log al
          WHERE al.action = 'onboarding.pipeline.nudge'
            AND al.entity_type = 'volunteer'
            AND al.entity_id = CAST(u.user_id AS TEXT)
        ) AS last_nudged_at
      FROM users u
      LEFT JOIN volunteer_profiles vp ON vp.user_id = u.user_id
      WHERE u.role = 'volunteer'
        AND u.anonymised_at IS NULL
        AND u.archived_at IS NULL
        ${userFilter}
      ORDER BY u.created_at ASC, u.user_id ASC
    `,
    params
  );

  return Array.isArray(rows) ? rows : [];
}

/**
 * Staff pipeline: volunteers grouped by legacy vetting stage AND the 5 visible
 * onboarding stages (Applied, Reference, Induction booked, Shadow shift, Ready)
 * with next step, owner, and >3-day nudge flags.
 */
async function getOnboardingPipeline({ now = new Date() } = {}) {
  const today = (now instanceof Date ? now : new Date(now)).toISOString().slice(0, 10);

  const rows = await queryPipelineRows({ today });

  const pipeline = Object.fromEntries(PIPELINE_STAGES.map((s) => [s, []]));
  const enrichedRows = [];

  for (const row of rows) {
    const userId = Number(row.user_id);
    const pendingWaiverCount = Number(row.pending_waivers) || 0;
    const referencesFlagged = Number(row.references_flagged) || 0;
    const stage = classifyOnboardingStage({
      hasProfile: row.profile_id != null,
      approved: Number(row.approved) === 1,
      waiversComplete: pendingWaiverCount === 0,
      referencesReceived: Number(row.references_received) || 0,
      referencesFlagged,
      hasClearCheck: Number(row.clear_checks) > 0,
    });

    const enriched = {
      ...row,
      user_id: userId,
      pending_waiver_count: pendingWaiverCount,
      induction_event_booked: Number(row.induction_event_booked) > 0,
      induction_shift_booked: Number(row.induction_shift_booked) > 0,
      induction_shift_completed: Number(row.induction_shift_completed) > 0,
      shadow_shift_booked: Number(row.shadow_shift_booked) > 0,
      shadow_shift_completed: Number(row.shadow_shift_completed) > 0,
    };
    enrichedRows.push(enriched);

    pipeline[stage].push({
      user_id: userId,
      email: row.email,
      first_name: row.first_name,
      last_name: row.last_name,
      phone: row.phone || null,
      created_at: row.created_at,
      approved: Number(row.approved) === 1,
      references_pending: Number(row.references_pending) || 0,
      references_received: Number(row.references_received) || 0,
      references_flagged: referencesFlagged,
      has_clear_background_check: Number(row.clear_checks) > 0,
      pending_waiver_count: pendingWaiverCount,
      stage,
    });
  }

  const vettingScheme = await currentSchemeKey();
  const visible = buildVisiblePipeline(enrichedRows, { now, vettingScheme });

  return {
    stages: PIPELINE_STAGES,
    counts: Object.fromEntries(
      PIPELINE_STAGES.map((s) => [s, pipeline[s].length])
    ),
    pipeline,
    ...visible,
  };
}

/**
 * Evaluate the visible onboarding pipeline entry for one volunteer in the
 * current shelter (RLS-scoped). Returns null when the volunteer does not exist.
 */
async function getOnboardingPipelineForUser(userId, { now = new Date() } = {}) {
  const uid = Number(userId);
  if (!Number.isInteger(uid) || uid <= 0) return null;
  const today = (now instanceof Date ? now : new Date(now)).toISOString().slice(0, 10);

  const rows = await queryPipelineRows({ today, userId: uid });
  const row = rows[0];
  if (!row) return null;

  return evaluateApplicantPipeline(
    {
      ...row,
      user_id: uid,
      pending_waiver_count: Number(row.pending_waivers) || 0,
      induction_event_booked: Number(row.induction_event_booked) > 0,
      induction_shift_booked: Number(row.induction_shift_booked) > 0,
      induction_shift_completed: Number(row.induction_shift_completed) > 0,
      shadow_shift_booked: Number(row.shadow_shift_booked) > 0,
      shadow_shift_completed: Number(row.shadow_shift_completed) > 0,
    },
    { now, vettingScheme: await currentSchemeKey() }
  );
}

module.exports = {
  CHECK_TYPES,
  CHECK_STATUSES,
  REFERENCE_STATUSES,
  REFERENCE_TOKEN_TTL_DAYS,
  MAX_REFEREES_PER_VOLUNTEER,
  STAFF_WARN_DAYS,
  PIPELINE_STAGES,
  VISIBLE_PIPELINE_STAGES,
  NUDGE_THRESHOLD_DAYS,
  hashToken,
  generateReferenceToken,
  normalizeRefereeEmail,
  toSafeReference,
  mapCheck,
  toSafeCheck,
  normalizeCheckType,
  normalizeCheckStatus,
  nominateReference,
  deletePendingReference,
  issueReferenceRequest,
  markReferenceUnsent,
  createReferenceRequest,
  findReferenceById,
  findReferenceByToken,
  listReferencesForUser,
  listReferencesForUsers,
  submitReferenceResponse,
  expireStaleReferences,
  upsertBackgroundCheck,
  findBackgroundCheckById,
  listBackgroundChecksForUser,
  hasClearCheck,
  shiftCoverageDay,
  assessRequiredCheck,
  requiredCheckMessage,
  markExpiredChecks,
  findChecksNeedingStaffWarning,
  findRosteredShiftsMissingCheck,
  getOnboardingChecklist,
  classifyOnboardingStage,
  getOnboardingPipeline,
  getOnboardingPipelineForUser,
};
