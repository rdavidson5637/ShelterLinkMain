'use strict';

const { pool } = require('../config/database');
const { formatShelterDate, formatShelterTime } = require('./shelterTime');

const OVERLAP_CODE = 'shift_overlap';

/**
 * Other shifts this person already has that share time with one shift.
 * Back-to-back shifts (one ends as the other starts) do not overlap. A shift
 * with no end time counts as its start moment only.
 */
async function findOverlappingShifts(userId, opportunityId, statuses) {
  const marks = statuses.map(() => '?').join(', ');
  const [rows] = await pool.execute(
    `SELECT a.application_id, a.status, o.opportunity_id, o.title, o.start_date, o.end_date
       FROM opportunities target
       JOIN opportunities o ON o.opportunity_id <> target.opportunity_id
       JOIN applications a ON a.opportunity_id = o.opportunity_id
      WHERE target.opportunity_id = ?
        AND a.user_id = ?
        AND a.status IN (${marks})
        AND o.status IN ('open', 'closed')
        AND (
          o.start_date = target.start_date
          OR (
            o.start_date < COALESCE(target.end_date, target.start_date)
            AND COALESCE(o.end_date, o.start_date) > target.start_date
          )
        )
      ORDER BY o.start_date ASC`,
    [opportunityId, userId, ...statuses]
  );
  return rows;
}

function describe(shift) {
  const start = formatShelterTime(shift.start_date);
  const end = formatShelterTime(shift.end_date);
  return `${shift.title}, ${formatShelterDate(shift.start_date)}, ${start}${end ? ` to ${end}` : ''}`;
}

/**
 * The 409 body that asks for a yes before going ahead, or null when there is
 * nothing to warn about. Sending the same request with confirm_overlap: true
 * goes through, so this is a warning and never a block.
 */
async function overlapWarning({ userId, opportunityId, confirmed, forStaff = false }) {
  if (confirmed === true) return null;
  // Staff care about shifts already agreed. A volunteer should also hear about
  // ones they have asked for and not had an answer on.
  const statuses = forStaff ? ['accepted', 'approved'] : ['accepted', 'approved', 'pending'];
  let shifts;
  try {
    shifts = await findOverlappingShifts(userId, opportunityId, statuses);
  } catch (error) {
    // A failed check must not stop someone signing up.
    console.error('[ShiftOverlap] check failed:', error.message);
    return null;
  }
  if (!shifts || !shifts.length) return null;
  const list = shifts.map(describe).join('; ');
  return {
    code: OVERLAP_CODE,
    error: forStaff
      ? `This volunteer is already booked at the same time: ${list}.`
      : `You already have a shift at the same time: ${list}.`,
    overlaps: shifts.map((shift) => ({
      opportunity_id: shift.opportunity_id,
      title: shift.title,
      start_date: shift.start_date,
      end_date: shift.end_date,
      status: shift.status,
    })),
  };
}

module.exports = { OVERLAP_CODE, findOverlappingShifts, overlapWarning };
