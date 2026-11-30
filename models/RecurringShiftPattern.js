'use strict';

/**
 * Recurring weekly shift patterns (SL-DAY-24).
 *
 * Staff define a weekly pattern (weekday, start/end time, role, places,
 * start date and optional end date). The system generates future shifts up to
 * 8 weeks ahead, skipping shelter closure dates.
 *
 * Editing a pattern ONLY changes unbooked future shifts:
 * - Past shifts are never modified.
 * - Future shifts with any active application (pending, accepted, approved,
 *   waitlisted) or active group booking (pending, confirmed) are left intact.
 * - Manually closed/cancelled future shifts are never reopened.
 * - Unbooked future open shifts are updated in place when their date remains
 *   in the schedule, or removed when they fall outside the edited schedule
 *   (or onto a closure). Unbooked shifts with historical cancelled/rejected
 *   applications are marked 'cancelled' rather than hard-deleted so history
 *   stays intact.
 */

const { pool } = require('../config/database');
const { currentShelterId } = require('../utils/shelterContext');
const { generateCheckInCode } = require('./Opportunity');
const { todayIso, nowLocalSql } = require('../utils/shelterTime');
const { normaliseClosures } = require('../utils/closureDates');
const {
  HORIZON_WEEKS,
  buildShiftTimestamps,
  computeOccurrenceDates,
  parsePatternInput,
} = require('../utils/shiftPatternSchedule');

function fail(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function requireShelter() {
  const id = currentShelterId();
  if (!id) throw fail(403, 'Shelter context is missing');
  return id;
}

function mapPatternRow(row) {
  if (!row) return null;
  const maxVol = Number(row.max_volunteers);
  return {
    id: Number(row.id),
    title: row.title,
    role: row.title,
    description: row.description ?? null,
    requirements: row.requirements ?? null,
    location: row.location ?? null,
    weekday: row.weekday,
    start_time: String(row.start_time || '').slice(0, 5),
    end_time: String(row.end_time || '').slice(0, 5),
    max_volunteers: maxVol,
    places: maxVol,
    start_date: row.start_date ? String(row.start_date).slice(0, 10) : null,
    end_date: row.end_date ? String(row.end_date).slice(0, 10) : null,
    cancellation_cutoff_hours: Number(row.cancellation_cutoff_hours ?? 24),
    active: Boolean(Number(row.active)),
    archived_at: row.archived_at || null,
    created_by: row.created_by == null ? null : Number(row.created_by),
    created_at: row.created_at || null,
    updated_at: row.updated_at || null,
    upcoming_count: Number(row.upcoming_count || 0),
    booked_upcoming_count: Number(row.booked_upcoming_count || 0),
  };
}

const PATTERN_SELECT = `
  p.id,
  p.title,
  p.description,
  p.requirements,
  p.location,
  p.weekday,
  p.start_time,
  p.end_time,
  p.max_volunteers,
  p.start_date,
  p.end_date,
  p.cancellation_cutoff_hours,
  p.active,
  p.archived_at,
  p.created_by,
  p.created_at,
  p.updated_at,
  (
    SELECT COUNT(*)
    FROM opportunities o
    WHERE o.pattern_id = p.id
      AND o.status = 'open'
      AND o.start_date > ?
  ) AS upcoming_count,
  (
    SELECT COUNT(*)
    FROM opportunities o
    WHERE o.pattern_id = p.id
      AND o.start_date > ?
      AND (
        EXISTS (
          SELECT 1
          FROM applications a
          WHERE a.opportunity_id = o.opportunity_id
            AND a.status IN ('pending', 'accepted', 'approved', 'waitlisted')
        )
        OR EXISTS (
          SELECT 1
          FROM group_bookings gb
          WHERE gb.opportunity_id = o.opportunity_id
            AND gb.status IN ('pending', 'confirmed')
        )
      )
  ) AS booked_upcoming_count
`;

const WEEKDAY_ORDER_SQL = `
  CASE p.weekday
    WHEN 'mon' THEN 1
    WHEN 'tue' THEN 2
    WHEN 'wed' THEN 3
    WHEN 'thu' THEN 4
    WHEN 'fri' THEN 5
    WHEN 'sat' THEN 6
    WHEN 'sun' THEN 7
    ELSE 8
  END
`;

async function list({ includeArchived = false, now = new Date() } = {}) {
  const shelterId = requireShelter();
  const nowSql = nowLocalSql(now);
  const whereArchived = includeArchived ? '' : 'AND p.archived_at IS NULL';
  const [rows] = await pool.execute(
    `
      SELECT ${PATTERN_SELECT}
      FROM recurring_shift_patterns p
      WHERE p.shelter_id = ?
        ${whereArchived}
      ORDER BY
        CASE WHEN p.archived_at IS NULL THEN 0 ELSE 1 END ASC,
        p.active DESC,
        ${WEEKDAY_ORDER_SQL} ASC,
        p.start_time ASC,
        p.id ASC
    `,
    [nowSql, nowSql, shelterId]
  );
  return (rows || []).map(mapPatternRow);
}

async function findById(id, { now = new Date(), db = pool } = {}) {
  const shelterId = requireShelter();
  const nowSql = nowLocalSql(now);
  const [rows] = await db.execute(
    `
      SELECT ${PATTERN_SELECT}
      FROM recurring_shift_patterns p
      WHERE p.shelter_id = ?
        AND p.id = ?
      LIMIT 1
    `,
    [nowSql, nowSql, shelterId, id]
  );
  return mapPatternRow(rows?.[0] || null);
}

async function loadClosuresInRange(db, fromDay, toDay) {
  if (!fromDay || !toDay || fromDay > toDay) return [];
  const [rows] = await db.execute(
    `
      SELECT id, starts_on, ends_on, reason, created_at
      FROM shelter_closures
      WHERE starts_on <= ?::date
        AND ends_on >= ?::date
      ORDER BY starts_on ASC, id ASC
    `,
    [toDay, fromDay]
  );
  return normaliseClosures(rows);
}

async function loadLinkedOpportunities(db, patternId, nowSql, windowStart) {
  const [rows] = await db.execute(
    `
      SELECT
        o.opportunity_id,
        o.pattern_id,
        o.pattern_occurrence_date,
        o.title,
        o.start_date,
        o.end_date,
        o.max_volunteers,
        o.status,
        (
          (
            SELECT COUNT(*)
            FROM applications a
            WHERE a.opportunity_id = o.opportunity_id
              AND a.status IN ('pending', 'accepted', 'approved', 'waitlisted')
          )
          +
          (
            SELECT COUNT(*)
            FROM group_bookings gb
            WHERE gb.opportunity_id = o.opportunity_id
              AND gb.status IN ('pending', 'confirmed')
          )
        ) AS active_booking_count,
        (
          (
            SELECT COUNT(*)
            FROM applications a
            WHERE a.opportunity_id = o.opportunity_id
          )
          +
          (
            SELECT COUNT(*)
            FROM group_bookings gb
            WHERE gb.opportunity_id = o.opportunity_id
          )
          +
          (
            SELECT COUNT(*)
            FROM volunteer_hours vh
            WHERE vh.opportunity_id = o.opportunity_id
          )
        ) AS total_history_count
      FROM opportunities o
      WHERE o.pattern_id = ?
        AND (
          o.start_date > ?
          OR (o.pattern_occurrence_date IS NOT NULL AND o.pattern_occurrence_date >= ?::date)
        )
      ORDER BY o.start_date ASC, o.opportunity_id ASC
    `,
    [patternId, nowSql, windowStart]
  );
  return rows || [];
}

/**
 * Synchronise generated shifts for one pattern inside an open transaction.
 *
 * When `mode === 'generate'` (rolling top-up / daily job): only inserts missing
 * future shifts within the 8-week horizon, skipping closure dates. Never edits
 * or removes existing shifts.
 *
 * When `mode === 'sync'` (pattern edit or archive): updates unbooked future
 * open shifts whose date remains in the schedule, removes unbooked future open
 * shifts that fall outside the edited schedule or onto a closure, inserts new
 * future dates within the 8-week horizon, and leaves all booked future shifts,
 * past shifts, and manually closed shifts untouched.
 */
async function syncPatternInTx(
  conn,
  pattern,
  { createdBy = null, now = new Date(), mode = 'sync', horizonWeeks = HORIZON_WEEKS } = {}
) {
  const today = todayIso(now);
  const nowSql = nowLocalSql(now);
  const nowTime = nowSql.slice(11, 16);

  const schedulePreview = computeOccurrenceDates(pattern, {
    today,
    nowTime,
    closures: [],
    horizonWeeks,
  });

  const closures = schedulePreview.dates.length
    ? await loadClosuresInRange(conn, schedulePreview.windowStart, schedulePreview.windowEnd)
    : [];

  const { dates, skippedClosures, windowStart } = computeOccurrenceDates(pattern, {
    today,
    nowTime,
    closures,
    horizonWeeks,
  });
  const desiredDates = new Set(dates);

  const linked = await loadLinkedOpportunities(conn, pattern.id, nowSql, windowStart);

  const existingDates = new Set();
  const toUpdate = [];
  const toDeleteIds = [];
  const toCancelIds = [];
  let preservedBooked = 0;

  for (const row of linked) {
    const occDate = row.pattern_occurrence_date
      ? String(row.pattern_occurrence_date).slice(0, 10)
      : String(row.start_date || '').slice(0, 10);

    if (occDate) existingDates.add(occDate);

    const isFuture = String(row.start_date || '') > nowSql;
    if (!isFuture) continue;

    const activeBookings = Number(row.active_booking_count || 0);
    if (activeBookings > 0) {
      preservedBooked += 1;
      continue;
    }

    // Respect manually closed/cancelled/completed occurrences.
    if (row.status !== 'open') continue;

    if (mode !== 'sync') continue;

    if (desiredDates.has(occDate)) {
      toUpdate.push({ opportunityId: Number(row.opportunity_id), occDate });
    } else if (Number(row.total_history_count || 0) === 0) {
      toDeleteIds.push(Number(row.opportunity_id));
    } else {
      toCancelIds.push(Number(row.opportunity_id));
    }
  }

  let updated = 0;
  for (const item of toUpdate) {
    const { start_date: startTs, end_date: endTs } = buildShiftTimestamps(
      item.occDate,
      pattern.start_time,
      pattern.end_time
    );
    const [res] = await conn.execute(
      `
        UPDATE opportunities
        SET title = ?,
            description = ?,
            requirements = ?,
            location = ?,
            start_date = ?,
            end_date = ?,
            max_volunteers = ?,
            cancellation_cutoff_hours = ?
        WHERE opportunity_id = ?
          AND pattern_id = ?
          AND status = 'open'
      `,
      [
        pattern.title,
        pattern.description,
        pattern.requirements,
        pattern.location,
        startTs,
        endTs,
        pattern.max_volunteers,
        pattern.cancellation_cutoff_hours,
        item.opportunityId,
        pattern.id,
      ]
    );
    if (res && res.affectedRows) updated += 1;
  }

  let removed = 0;
  if (toDeleteIds.length) {
    const placeholders = toDeleteIds.map(() => '?').join(', ');
    const [res] = await conn.execute(
      `
        DELETE FROM opportunities
        WHERE pattern_id = ?
          AND opportunity_id IN (${placeholders})
          AND status = 'open'
      `,
      [pattern.id, ...toDeleteIds]
    );
    removed += Number(res?.affectedRows || 0);
  }

  if (toCancelIds.length) {
    const placeholders = toCancelIds.map(() => '?').join(', ');
    const [res] = await conn.execute(
      `
        UPDATE opportunities
        SET status = 'cancelled'
        WHERE pattern_id = ?
          AND opportunity_id IN (${placeholders})
          AND status = 'open'
      `,
      [pattern.id, ...toCancelIds]
    );
    removed += Number(res?.affectedRows || 0);
  }

  const datesToInsert = dates.filter((day) => !existingDates.has(day));
  let created = 0;

  if (datesToInsert.length && pattern.active && !pattern.archived_at) {
    const valueRows = [];
    const params = [];
    const authorId = createdBy != null ? createdBy : pattern.created_by;

    for (const day of datesToInsert) {
      const { start_date: startTs, end_date: endTs } = buildShiftTimestamps(
        day,
        pattern.start_time,
        pattern.end_time
      );
      valueRows.push("(?, ?, ?, ?, ?, ?, ?, 'open', ?, 'none', ?, ?, ?, ?)");
      params.push(
        pattern.title,
        pattern.description,
        pattern.requirements,
        pattern.location,
        startTs,
        endTs,
        pattern.max_volunteers,
        authorId,
        generateCheckInCode(),
        pattern.cancellation_cutoff_hours,
        pattern.id,
        day
      );
    }

    const [inserted] = await conn.execute(
      `
        INSERT INTO opportunities
          (title, description, requirements, location, start_date, end_date, max_volunteers,
           status, created_by, recurrence_rule, check_in_code, cancellation_cutoff_hours,
           pattern_id, pattern_occurrence_date)
        VALUES
          ${valueRows.join(',\n          ')}
        ON CONFLICT (pattern_id, pattern_occurrence_date)
          WHERE pattern_id IS NOT NULL AND pattern_occurrence_date IS NOT NULL
        DO NOTHING
        RETURNING opportunity_id
      `,
      params
    );
    created = Array.isArray(inserted)
      ? inserted.length
      : Number(inserted?.affectedRows || 0);
  }

  return {
    created,
    updated,
    removed,
    preserved_booked: preservedBooked,
    skipped_closures: skippedClosures,
  };
}

async function create(body, { createdBy = null, now = new Date() } = {}) {
  const shelterId = requireShelter();
  const parsed = parsePatternInput(body);
  if (parsed.error) throw fail(400, parsed.error);
  const v = parsed.value;

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.execute('SELECT pg_advisory_xact_lock(hashtext(?))', [
      `shift-pattern:${shelterId}:create`,
    ]);

    const [inserted] = await conn.execute(
      `
        INSERT INTO recurring_shift_patterns
          (shelter_id, title, description, requirements, location, weekday,
           start_time, end_time, max_volunteers, start_date, end_date,
           cancellation_cutoff_hours, active, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?::date, ?::date, ?, ?, ?)
        RETURNING id
      `,
      [
        shelterId,
        v.title,
        v.description,
        v.requirements,
        v.location,
        v.weekday,
        v.start_time,
        v.end_time,
        v.max_volunteers,
        v.start_date,
        v.end_date,
        v.cancellation_cutoff_hours,
        v.active,
        createdBy,
      ]
    );

    const patternId = Number(inserted?.insertId ?? inserted?.[0]?.id);
    const pattern = await findById(patternId, { now, db: conn });
    const summary = await syncPatternInTx(conn, pattern, {
      createdBy,
      now,
      mode: 'generate',
    });
    const refreshed = await findById(patternId, { now, db: conn });
    await conn.commit();
    return { pattern: refreshed || pattern, summary };
  } catch (error) {
    try {
      await conn.rollback();
    } catch {
      /* already aborted */
    }
    throw error;
  } finally {
    conn.release();
  }
}

async function update(id, body, { updatedBy = null, now = new Date() } = {}) {
  const shelterId = requireShelter();
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.execute('SELECT pg_advisory_xact_lock(hashtext(?))', [
      `shift-pattern:${shelterId}:${id}`,
    ]);

    const existing = await findById(id, { now, db: conn });
    if (!existing) {
      await conn.rollback();
      return null;
    }
    if (existing.archived_at) {
      throw fail(400, 'Archived patterns cannot be edited');
    }

    const parsed = parsePatternInput(body, { existing });
    if (parsed.error) throw fail(400, parsed.error);
    const v = parsed.value;

    await conn.execute(
      `
        UPDATE recurring_shift_patterns
        SET title = ?,
            description = ?,
            requirements = ?,
            location = ?,
            weekday = ?,
            start_time = ?,
            end_time = ?,
            max_volunteers = ?,
            start_date = ?::date,
            end_date = ?::date,
            cancellation_cutoff_hours = ?,
            active = ?,
            updated_at = CURRENT_TIMESTAMP
        WHERE shelter_id = ?
          AND id = ?
      `,
      [
        v.title,
        v.description,
        v.requirements,
        v.location,
        v.weekday,
        v.start_time,
        v.end_time,
        v.max_volunteers,
        v.start_date,
        v.end_date,
        v.cancellation_cutoff_hours,
        v.active,
        shelterId,
        id,
      ]
    );

    const updatedPattern = await findById(id, { now, db: conn });
    const summary = await syncPatternInTx(conn, updatedPattern, {
      createdBy: updatedBy,
      now,
      mode: 'sync',
    });
    const refreshed = await findById(id, { now, db: conn });
    await conn.commit();
    return { pattern: refreshed || updatedPattern, summary };
  } catch (error) {
    try {
      await conn.rollback();
    } catch {
      /* already aborted */
    }
    throw error;
  } finally {
    conn.release();
  }
}

async function archive(id, { now = new Date() } = {}) {
  const shelterId = requireShelter();
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.execute('SELECT pg_advisory_xact_lock(hashtext(?))', [
      `shift-pattern:${shelterId}:${id}`,
    ]);

    const existing = await findById(id, { now, db: conn });
    if (!existing) {
      await conn.rollback();
      return null;
    }

    await conn.execute(
      `
        UPDATE recurring_shift_patterns
        SET active = 0,
            archived_at = COALESCE(archived_at, CURRENT_TIMESTAMP),
            updated_at = CURRENT_TIMESTAMP
        WHERE shelter_id = ?
          AND id = ?
      `,
      [shelterId, id]
    );

    const archivedPattern = await findById(id, { now, db: conn });
    const summary = await syncPatternInTx(conn, archivedPattern, {
      now,
      mode: 'sync',
    });
    const refreshed = await findById(id, { now, db: conn });
    await conn.commit();
    return { pattern: refreshed || archivedPattern, summary };
  } catch (error) {
    try {
      await conn.rollback();
    } catch {
      /* already aborted */
    }
    throw error;
  } finally {
    conn.release();
  }
}

async function generateUpcomingForPattern(id, { createdBy = null, now = new Date() } = {}) {
  const shelterId = requireShelter();
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.execute('SELECT pg_advisory_xact_lock(hashtext(?))', [
      `shift-pattern:${shelterId}:${id}`,
    ]);

    const pattern = await findById(id, { now, db: conn });
    if (!pattern) {
      await conn.rollback();
      return null;
    }

    const summary = await syncPatternInTx(conn, pattern, {
      createdBy,
      now,
      mode: 'generate',
    });
    const refreshed = await findById(id, { now, db: conn });
    await conn.commit();
    return { pattern: refreshed || pattern, summary };
  } catch (error) {
    try {
      await conn.rollback();
    } catch {
      /* already aborted */
    }
    throw error;
  } finally {
    conn.release();
  }
}

async function generateUpcomingForAllActive({ createdBy = null, now = new Date() } = {}) {
  const shelterId = requireShelter();
  const patterns = await list({ includeArchived: false, now });
  const activePatterns = patterns.filter((p) => p.active && !p.archived_at);

  let patternsChecked = 0;
  let totalCreated = 0;
  let totalSkippedClosures = 0;

  for (const p of activePatterns) {
    const out = await generateUpcomingForPattern(p.id, { createdBy, now });
    patternsChecked += 1;
    if (out?.summary) {
      totalCreated += out.summary.created;
      totalSkippedClosures += out.summary.skipped_closures.length;
    }
  }

  return {
    shelter_id: shelterId,
    patterns_checked: patternsChecked,
    created: totalCreated,
    skipped_closures: totalSkippedClosures,
  };
}

async function listUpcomingShifts(patternId, { now = new Date() } = {}) {
  requireShelter();
  const nowSql = nowLocalSql(now);
  const [rows] = await pool.execute(
    `
      SELECT
        o.opportunity_id,
        o.title,
        o.location,
        o.start_date,
        o.end_date,
        o.max_volunteers,
        o.status,
        o.pattern_occurrence_date,
        (
          (
            SELECT COUNT(*)
            FROM applications a
            WHERE a.opportunity_id = o.opportunity_id
              AND a.status IN ('accepted', 'approved')
          )
          +
          (
            SELECT COALESCE(SUM(gb.size), 0)
            FROM group_bookings gb
            WHERE gb.opportunity_id = o.opportunity_id
              AND gb.status = 'confirmed'
          )
        ) AS spots_filled,
        (
          (
            SELECT COUNT(*)
            FROM applications a
            WHERE a.opportunity_id = o.opportunity_id
              AND a.status IN ('pending', 'accepted', 'approved', 'waitlisted')
          )
          +
          (
            SELECT COUNT(*)
            FROM group_bookings gb
            WHERE gb.opportunity_id = o.opportunity_id
              AND gb.status IN ('pending', 'confirmed')
          )
        ) AS active_bookings
      FROM opportunities o
      WHERE o.pattern_id = ?
        AND o.start_date > ?
      ORDER BY o.start_date ASC, o.opportunity_id ASC
    `,
    [patternId, nowSql]
  );

  return (rows || []).map((row) => {
    const activeBookings = Number(row.active_bookings || 0);
    return {
      opportunity_id: Number(row.opportunity_id),
      title: row.title,
      location: row.location || null,
      start_date: row.start_date,
      end_date: row.end_date,
      max_volunteers: row.max_volunteers == null ? null : Number(row.max_volunteers),
      status: row.status,
      pattern_occurrence_date: row.pattern_occurrence_date
        ? String(row.pattern_occurrence_date).slice(0, 10)
        : String(row.start_date || '').slice(0, 10),
      spots_filled: Number(row.spots_filled || 0),
      active_bookings: activeBookings,
      booked: activeBookings > 0,
    };
  });
}

module.exports = {
  list,
  findById,
  create,
  update,
  archive,
  generateUpcomingForPattern,
  generateUpcomingForAllActive,
  listUpcomingShifts,
  HORIZON_WEEKS,
};
