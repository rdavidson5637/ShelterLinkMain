const { pool } = require('../config/database');

const TABLE = 'volunteer_hours';

async function create(userId, opportunityId, date, hours, options = {}) {
  try {
    if (!userId || !date || typeof hours !== 'number') {
      throw new Error('userId, date, and hours are required');
    }

    const verified = options.verified_by_checkin ? 1 : 0;
    // Hours measured by a real check-in and check-out are approved on the spot
    // (SL-NEXT-17). Hand-logged hours still wait for staff approval.
    // approved is a literal 0 or 1 chosen here, never caller text.
    const approved = options.approved ? 1 : 0;
    const sql = `
      INSERT INTO ${TABLE} (user_id, opportunity_id, date, hours, approved, verified_by_checkin)
      VALUES (?, ?, ?, ?, ${approved}, ?)
    `;

    const [result] = await pool.execute(sql, [userId, opportunityId || null, date, hours, verified]);
    return findById(result.insertId);
  } catch (error) {
    console.error('[VolunteerHours] create error:', error.message);
    throw error;
  }
}

async function findById(hoursId) {
  try {
    const sql = `
      SELECT
        vh.record_id,
        vh.user_id,
        vh.opportunity_id,
        vh.date,
        vh.hours,
        vh.approved,
        vh.verified_by_checkin,
        o.title AS opportunity_title,
        o.location AS opportunity_location
      FROM ${TABLE} vh
      LEFT JOIN opportunities o ON o.opportunity_id = vh.opportunity_id
      WHERE vh.record_id = ?
      LIMIT 1
    `;
    const [rows] = await pool.execute(sql, [hoursId]);
    const result = rows[0] || null;
    if (result) {
      result.id = result.record_id;
    }
    return result;
  } catch (error) {
    console.error('[VolunteerHours] findById error:', error.message);
    throw error;
  }
}

async function findByUserId(userId) {
  try {
    if (!userId) throw new Error('userId is required');

    const sql = `
      SELECT
        vh.record_id,
        vh.user_id,
        vh.opportunity_id,
        vh.date,
        vh.hours,
        vh.approved,
        vh.verified_by_checkin,
        o.title AS opportunity_title,
        o.location AS opportunity_location,
        o.start_date AS opportunity_start_date,
        o.end_date AS opportunity_end_date
      FROM ${TABLE} vh
      LEFT JOIN opportunities o ON o.opportunity_id = vh.opportunity_id
      WHERE vh.user_id = ?
      ORDER BY vh.date DESC
    `;
    const [rows] = await pool.execute(sql, [userId]);
    return rows.map(row => {
      row.id = row.record_id;
      return row;
    });
  } catch (error) {
    console.error('[VolunteerHours] findByUserId error:', error.message);
    throw error;
  }
}

async function findByOpportunityId(opportunityId) {
  try {
    if (!opportunityId) throw new Error('opportunityId is required');

    const sql = `
      SELECT
        vh.record_id,
        vh.user_id,
        vh.opportunity_id,
        vh.date,
        vh.hours,
        vh.approved,
        u.name,
        u.email
      FROM ${TABLE} vh
      LEFT JOIN users u ON u.user_id = vh.user_id
      WHERE vh.opportunity_id = ?
      ORDER BY vh.date DESC
    `;
    const [rows] = await pool.execute(sql, [opportunityId]);
    return rows.map(row => {
      row.id = row.record_id;
      return row;
    });
  } catch (error) {
    console.error('[VolunteerHours] findByOpportunityId error:', error.message);
    throw error;
  }
}

async function findPending() {
  try {
    const sql = `
      SELECT
        vh.record_id,
        vh.user_id,
        vh.opportunity_id,
        vh.date,
        vh.hours,
        vh.approved,
        vh.verified_by_checkin,
        u.first_name,
        u.last_name,
        u.name,
        u.email,
        o.title AS opportunity_title,
        o.location AS opportunity_location,
        same.approved_hours AS same_shift_approved_hours,
        same.waiting AS same_shift_waiting
      FROM ${TABLE} vh
      LEFT JOIN users u ON u.user_id = vh.user_id
      LEFT JOIN opportunities o ON o.opportunity_id = vh.opportunity_id
      -- Anything else this person has down for the same shift on the same day,
      -- so staff can see when approving would count it twice.
      LEFT JOIN LATERAL (
        SELECT COALESCE(SUM(other.hours) FILTER (WHERE other.approved = 1), 0)::float AS approved_hours,
               COUNT(*) FILTER (WHERE other.approved = 0) AS waiting
          FROM ${TABLE} other
         WHERE other.user_id = vh.user_id
           AND other.opportunity_id = vh.opportunity_id
           AND other.date = vh.date
           AND other.record_id <> vh.record_id
      ) same ON TRUE
      WHERE vh.approved = 0
      ORDER BY vh.date ASC
    `;
    const [rows] = await pool.execute(sql);
    return rows.map(row => {
      row.id = row.record_id;
      return row;
    });
  } catch (error) {
    console.error('[VolunteerHours] findPending error:', error.message);
    throw error;
  }
}

async function approve(hoursId) {
  const sql = `UPDATE ${TABLE} SET approved = 1 WHERE record_id = ?`;
  const [result] = await pool.execute(sql, [hoursId]);
  if (!result.affectedRows) return null;
  return findById(hoursId);
}

async function getTotalHours(userId) {
  try {
    if (!userId) throw new Error('userId is required');

    const sql = `
      SELECT COALESCE(SUM(hours), 0) AS total_hours
      FROM ${TABLE}
      WHERE user_id = ? AND approved = 1
    `;
    const [rows] = await pool.execute(sql, [userId]);
    return rows[0]?.total_hours || 0;
  } catch (error) {
    console.error('[VolunteerHours] getTotalHours error:', error.message);
    throw error;
  }
}

/**
 * Approved hours for a printable statement (school / DofE / job reference).
 * Optional inclusive date range on vh.date.
 */
async function findApprovedStatement(userId, { startDate = null, endDate = null } = {}) {
  if (!userId) throw new Error('userId is required');

  const where = ['vh.user_id = ?', 'vh.approved = 1'];
  const params = [Number(userId)];
  if (startDate) {
    where.push('vh.date >= ?');
    params.push(startDate);
  }
  if (endDate) {
    where.push('vh.date <= ?');
    params.push(endDate);
  }

  const sql = `
    SELECT
      vh.record_id,
      vh.date,
      vh.hours,
      o.title AS opportunity_title,
      o.location AS opportunity_location
    FROM ${TABLE} vh
    LEFT JOIN opportunities o ON o.opportunity_id = vh.opportunity_id
    WHERE ${where.join(' AND ')}
    ORDER BY vh.date ASC, vh.record_id ASC
  `;
  const [rows] = await pool.execute(sql, params);
  const shifts = rows.map((row) => ({
    id: row.record_id,
    date: row.date,
    hours: Number(row.hours) || 0,
    title: row.opportunity_title || 'Volunteer shift',
    location: row.opportunity_location || null,
  }));
  const total_hours = shifts.reduce((sum, s) => sum + s.hours, 0);
  return {
    shifts,
    total_hours,
    shift_count: shifts.length,
    start_date: startDate || null,
    end_date: endDate || null,
  };
}

module.exports = {
  create,
  findById,
  findByUserId,
  findByOpportunityId,
  findPending,
  approve,
  getTotalHours,
  findApprovedStatement,
};