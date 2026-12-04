'use strict';

/**
 * Training gates page data (SL-NEXT-23). Read-only.
 *
 * Loads the records booking already checks (qualification awards, background
 * checks, shift requirements) plus induction and shadow-shift progress, and
 * hands them to utils/trainingGates.js. No writes: this never awards a
 * qualification, clears a check, or ticks a checklist item. Tenant scoping
 * comes from RLS on every table read here.
 *
 * Background checks are read as type, status and expiry only. Reference
 * numbers and notes are never selected.
 */

const { pool } = require('../config/database');
const { currentShelterId } = require('../utils/shelterContext');
const { todayIso } = require('../utils/shelterTime');
const { currentSchemeKey } = require('../utils/vettingScheme');
const TrainingGates = require('../utils/trainingGates');

const DEFAULT_DAYS = 28;
const MAX_DAYS = 90;

function requireShelterId() {
  const id = currentShelterId();
  if (!id) {
    const err = new Error('Shelter context required');
    err.status = 403;
    throw err;
  }
  return id;
}

function clampDays(days) {
  const n = Number(days);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_DAYS;
  return Math.min(Math.trunc(n), MAX_DAYS);
}

function displayName(row) {
  return (
    `${row.first_name || ''} ${row.last_name || ''}`.trim() ||
    row.name ||
    `Volunteer #${row.user_id}`
  );
}

/**
 * Upcoming, bookable shifts in the window that need a qualification or a
 * background check. Cancelled and completed shifts are left out.
 */
async function loadGatedShifts({ today, days }) {
  const until = TrainingGates.addDays(today, days);
  const [opps] = await pool.execute(
    `
      SELECT o.opportunity_id, o.title, o.start_date, o.required_background_check_type
      FROM opportunities o
      WHERE o.status IN ('open', 'closed')
        AND o.start_date IS NOT NULL
        AND o.start_date::date >= ?::date
        AND o.start_date::date <= ?::date
      ORDER BY o.start_date ASC, o.opportunity_id ASC
      LIMIT 500
    `,
    [today, until]
  );
  const shifts = Array.isArray(opps) ? opps : [];
  if (!shifts.length) return [];

  const ids = shifts.map((s) => Number(s.opportunity_id));
  const placeholders = ids.map(() => '?').join(', ');

  const [reqRows] = await pool.execute(
    `
      SELECT oq.opportunity_id, q.id, q.name
      FROM opportunity_qualifications oq
      INNER JOIN qualifications q ON q.id = oq.qualification_id
      WHERE oq.opportunity_id IN (${placeholders})
      ORDER BY q.name ASC
    `,
    ids
  );
  const [animalRows] = await pool.execute(
    `
      SELECT oa.opportunity_id, q.id, q.name, a.name AS animal_name
      FROM opportunity_animals oa
      INNER JOIN animals a ON a.id = oa.animal_id
      INNER JOIN qualifications q ON q.id = a.requires_qualification_id
      WHERE oa.opportunity_id IN (${placeholders})
      ORDER BY a.name ASC
    `,
    ids
  );

  const reqByOpp = new Map();
  for (const r of Array.isArray(reqRows) ? reqRows : []) {
    const list = reqByOpp.get(Number(r.opportunity_id)) || [];
    list.push({ id: Number(r.id), name: r.name });
    reqByOpp.set(Number(r.opportunity_id), list);
  }
  const animalByOpp = new Map();
  for (const r of Array.isArray(animalRows) ? animalRows : []) {
    const list = animalByOpp.get(Number(r.opportunity_id)) || [];
    list.push({ id: Number(r.id), name: r.name, animal_name: r.animal_name });
    animalByOpp.set(Number(r.opportunity_id), list);
  }

  return shifts
    .map((s) => ({
      opportunity_id: Number(s.opportunity_id),
      title: s.title,
      start_date: s.start_date,
      required_background_check_type: s.required_background_check_type || null,
      required_qualifications: reqByOpp.get(Number(s.opportunity_id)) || [],
      animal_qualifications: animalByOpp.get(Number(s.opportunity_id)) || [],
    }))
    .filter(
      (s) =>
        s.required_background_check_type ||
        s.required_qualifications.length ||
        s.animal_qualifications.length
    );
}

async function loadVolunteer(userId) {
  const [rows] = await pool.execute(
    `
      SELECT u.user_id, u.first_name, u.last_name, u.name
      FROM users u
      WHERE u.user_id = ?
        AND u.role = 'volunteer'
        AND u.archived_at IS NULL
        AND u.anonymised_at IS NULL
      LIMIT 1
    `,
    [userId]
  );
  return Array.isArray(rows) && rows[0] ? rows[0] : null;
}

async function loadProgress(userId) {
  const [rows] = await pool.execute(
    `
      SELECT
        (SELECT COUNT(*)::int FROM induction_checklist_items ici
          WHERE ici.active = 1 AND LOWER(ici.title) NOT LIKE '%shadow%') AS induction_total,
        (SELECT COUNT(*)::int FROM induction_checklist_progress icp
          INNER JOIN induction_checklist_items ici ON ici.id = icp.item_id
          WHERE icp.user_id = ? AND ici.active = 1
            AND LOWER(ici.title) NOT LIKE '%shadow%') AS induction_done,
        (SELECT ici.title FROM induction_checklist_items ici
          LEFT JOIN induction_checklist_progress icp
            ON icp.item_id = ici.id AND icp.user_id = ?
          WHERE ici.active = 1 AND LOWER(ici.title) NOT LIKE '%shadow%' AND icp.id IS NULL
          ORDER BY ici.sort_order ASC, ici.id ASC LIMIT 1) AS next_induction_item,
        (SELECT COUNT(*)::int FROM induction_checklist_items ici
          WHERE ici.active = 1 AND LOWER(ici.title) LIKE '%shadow%') AS shadow_checklist_total,
        (SELECT COUNT(*)::int FROM induction_checklist_progress icp
          INNER JOIN induction_checklist_items ici ON ici.id = icp.item_id
          WHERE icp.user_id = ? AND ici.active = 1
            AND LOWER(ici.title) LIKE '%shadow%') AS shadow_checklist_done,
        (SELECT COUNT(*)::int FROM applications a
          INNER JOIN opportunities o ON o.opportunity_id = a.opportunity_id
          WHERE a.user_id = ? AND a.status IN ('accepted', 'approved')
            AND (a.checked_in_at IS NOT NULL OR o.status = 'completed')
            AND LOWER(o.title) LIKE '%shadow%') AS shadow_completed,
        (SELECT MIN(o.start_date) FROM applications a
          INNER JOIN opportunities o ON o.opportunity_id = a.opportunity_id
          WHERE a.user_id = ? AND a.status IN ('pending', 'accepted', 'approved')
            AND o.status <> 'cancelled'
            AND LOWER(o.title) LIKE '%shadow%') AS shadow_booked_date
    `,
    [userId, userId, userId, userId, userId]
  );
  return (Array.isArray(rows) && rows[0]) || {};
}

async function loadHeld(userIds = null) {
  const filter = userIds ? `WHERE vq.user_id IN (${userIds.map(() => '?').join(', ')})` : '';
  const [rows] = await pool.execute(
    `
      SELECT vq.user_id, vq.qualification_id, vq.awarded_at, vq.expires_at
      FROM volunteer_qualifications vq
      ${filter}
    `,
    userIds || []
  );
  return Array.isArray(rows) ? rows : [];
}

async function loadChecks(userIds = null) {
  const filter = userIds ? `WHERE bc.user_id IN (${userIds.map(() => '?').join(', ')})` : '';
  const [rows] = await pool.execute(
    `
      SELECT bc.user_id, bc.check_type, bc.status, bc.expires_on
      FROM background_checks bc
      ${filter}
    `,
    userIds || []
  );
  return Array.isArray(rows) ? rows : [];
}

async function loadQualifications() {
  const [rows] = await pool.execute(
    'SELECT id, name FROM qualifications ORDER BY name ASC, id ASC'
  );
  return Array.isArray(rows) ? rows : [];
}

/**
 * One volunteer's gates page. Returns null when the user is not an active
 * volunteer at this shelter.
 */
async function getForVolunteer(userId, { days = DEFAULT_DAYS, now = new Date() } = {}) {
  requireShelterId();
  const id = Number(userId);
  const volunteer = await loadVolunteer(id);
  if (!volunteer) return null;

  const today = todayIso(now);
  const dayCount = clampDays(days);
  const [qualifications, held, checks, progress, shifts, schemeKey] = await Promise.all([
    loadQualifications(),
    loadHeld([id]),
    loadChecks([id]),
    loadProgress(id),
    loadGatedShifts({ today, days: dayCount }),
    currentSchemeKey(),
  ]);

  const result = TrainingGates.buildVolunteerGates({
    qualifications,
    held,
    checks,
    induction: {
      total: Number(progress.induction_total) || 0,
      done: Number(progress.induction_done) || 0,
      next_item: progress.next_induction_item || null,
    },
    shadow: {
      checklist_total: Number(progress.shadow_checklist_total) || 0,
      checklist_done: Number(progress.shadow_checklist_done) || 0,
      completed: Number(progress.shadow_completed) || 0,
      booked_date: progress.shadow_booked_date || null,
    },
    shifts,
    schemeKey,
    today,
  });

  return {
    volunteer: { user_id: id, name: displayName(volunteer) },
    days: dayCount,
    ...result,
  };
}

/**
 * Manager view: who is blocked from which upcoming gated shifts.
 * Only approved, active volunteers are listed; an unapproved volunteer is
 * blocked from everything already and belongs on the onboarding page.
 */
async function getBlockedRoster({ days = DEFAULT_DAYS, now = new Date() } = {}) {
  requireShelterId();
  const today = todayIso(now);
  const dayCount = clampDays(days);

  const [vRows] = await pool.execute(
    `
      SELECT u.user_id, u.first_name, u.last_name, u.name
      FROM users u
      INNER JOIN volunteer_profiles vp ON vp.user_id = u.user_id
      WHERE u.role = 'volunteer'
        AND vp.approved = 1
        AND u.archived_at IS NULL
        AND u.anonymised_at IS NULL
      ORDER BY u.last_name ASC NULLS LAST, u.first_name ASC NULLS LAST, u.user_id ASC
    `
  );
  const people = Array.isArray(vRows) ? vRows : [];

  const [shifts, held, checks, schemeKey] = await Promise.all([
    loadGatedShifts({ today, days: dayCount }),
    loadHeld(),
    loadChecks(),
    currentSchemeKey(),
  ]);

  const heldByUser = new Map();
  for (const h of held) {
    const list = heldByUser.get(Number(h.user_id)) || [];
    list.push(h);
    heldByUser.set(Number(h.user_id), list);
  }
  const checksByUser = new Map();
  for (const c of checks) {
    const list = checksByUser.get(Number(c.user_id)) || [];
    list.push(c);
    checksByUser.set(Number(c.user_id), list);
  }

  const volunteers = people.map((p) => ({
    user_id: Number(p.user_id),
    name: displayName(p),
    held: heldByUser.get(Number(p.user_id)) || [],
    checks: checksByUser.get(Number(p.user_id)) || [],
  }));

  return {
    days: dayCount,
    ...TrainingGates.buildBlockedRoster({ volunteers, shifts, schemeKey, today }),
  };
}

module.exports = {
  DEFAULT_DAYS,
  MAX_DAYS,
  clampDays,
  getForVolunteer,
  getBlockedRoster,
  loadGatedShifts,
};
