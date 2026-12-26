'use strict';

const { pool } = require('../config/database');
const { withShiftLock } = require('../utils/seatLock');

const TABLE = 'group_bookings';
const ALLOWED_STATUSES = new Set(['pending', 'confirmed', 'cancelled']);

function mapRow(row) {
  return row || null;
}

async function create({
  opportunityId,
  groupName,
  contactName,
  contactEmail,
  size,
  notes = null,
}) {
  const sql = `
    INSERT INTO ${TABLE}
      (opportunity_id, group_name, contact_name, contact_email, size, status, notes)
    VALUES (?, ?, ?, ?, ?, 'pending', ?)
  `;
  const [result] = await pool.execute(sql, [
    opportunityId,
    groupName,
    contactName,
    contactEmail,
    size,
    notes,
  ]);
  return findById(result.insertId);
}

async function findById(id) {
  const sql = `
    SELECT
      gb.*,
      o.title AS opportunity_title,
      o.start_date AS opportunity_start_date,
      o.location AS opportunity_location,
      o.max_volunteers
    FROM ${TABLE} gb
    LEFT JOIN opportunities o ON o.opportunity_id = gb.opportunity_id
    WHERE gb.id = ?
    LIMIT 1
  `;
  const [rows] = await pool.execute(sql, [id]);
  return mapRow(rows[0] || null);
}

async function findAll({ status = null } = {}) {
  const clauses = [];
  const params = [];
  if (status) {
    clauses.push('gb.status = ?');
    params.push(status);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const sql = `
    SELECT
      gb.*,
      o.title AS opportunity_title,
      o.start_date AS opportunity_start_date,
      o.location AS opportunity_location,
      o.max_volunteers
    FROM ${TABLE} gb
    LEFT JOIN opportunities o ON o.opportunity_id = gb.opportunity_id
    ${where}
    ORDER BY
      CASE gb.status
        WHEN 'pending' THEN 0
        WHEN 'confirmed' THEN 1
        WHEN 'cancelled' THEN 2
        ELSE 3
      END,
      gb.created_at DESC
  `;
  const [rows] = await pool.execute(sql, params);
  return rows.map(mapRow);
}

async function updateStatus(id, status) {
  if (!ALLOWED_STATUSES.has(status)) {
    throw new Error('Invalid group booking status');
  }
  const [result] = await pool.execute(
    `UPDATE ${TABLE} SET status = ? WHERE id = ?`,
    [status, id]
  );
  if (!result.affectedRows) return null;
  return findById(id);
}

/**
 * Confirm a pending booking if the whole group still fits. Returns the
 * booking, { full: true } when it does not fit, or null when it is no longer
 * pending or the shift is gone.
 */
async function confirmWithSeats(id, opportunityId, size) {
  const outcome = await withShiftLock(opportunityId, async (connection, { hasRoom }) => {
    if (!(await hasRoom(size))) return 'full';
    const [result] = await connection.execute(
      `UPDATE ${TABLE} SET status = ? WHERE id = ? AND status = 'pending'`,
      ['confirmed', id]
    );
    return result.affectedRows ? 'confirmed' : null;
  });
  if (outcome === 'full') return { full: true };
  return outcome ? findById(id) : null;
}

async function sumConfirmedSize(opportunityId) {
  const [rows] = await pool.execute(
    `
      SELECT COALESCE(SUM(size), 0) AS total
      FROM ${TABLE}
      WHERE opportunity_id = ?
        AND status = 'confirmed'
    `,
    [opportunityId]
  );
  return Number(rows[0]?.total || 0);
}

module.exports = {
  create,
  findById,
  findAll,
  updateStatus,
  confirmWithSeats,
  sumConfirmedSize,
  ALLOWED_STATUSES,
};
