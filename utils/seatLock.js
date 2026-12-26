'use strict';

const { pool } = require('../config/database');

/**
 * Run fn while holding one shift's row lock, so anything that takes a place on
 * that shift happens one at a time. Without it, two people pressing Accept
 * together both see the last place as free.
 *
 * fn(connection, { hasRoom }) returns the result; hasRoom(n) says whether n
 * more people fit. Returns null when the shift does not exist.
 */
async function withShiftLock(opportunityId, fn) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [oppRows] = await connection.execute(
      `SELECT opportunity_id, max_volunteers
         FROM opportunities
        WHERE opportunity_id = ?
        LIMIT 1
        FOR UPDATE`,
      [opportunityId]
    );
    const opportunity = oppRows[0];
    if (!opportunity) {
      await connection.rollback();
      return null;
    }

    const maxVolunteers = Number(opportunity.max_volunteers);
    const hasRoom = async (places = 1) => {
      if (!Number.isFinite(maxVolunteers) || maxVolunteers <= 0) return true;
      const [countRows] = await connection.execute(
        `SELECT (
            (SELECT COUNT(*) FROM applications
              WHERE opportunity_id = ? AND status IN ('accepted', 'approved'))
            +
            (SELECT COALESCE(SUM(size), 0) FROM group_bookings
              WHERE opportunity_id = ? AND status = 'confirmed')
          ) AS current_count`,
        [opportunityId, opportunityId]
      );
      return Number(countRows[0]?.current_count || 0) + Number(places) <= maxVolunteers;
    };

    const result = await fn(connection, { hasRoom });
    await connection.commit();
    return result;
  } catch (error) {
    try {
      await connection.rollback();
    } catch {
      /* already aborted */
    }
    throw error;
  } finally {
    connection.release();
  }
}

module.exports = { withShiftLock };
