'use strict';

/**
 * Automatic hours from check-in and check-out (SL-NEXT-17).
 *
 * Every check-out path (in-app, poster QR and kiosk) calls recordCheckoutHours
 * with the application row returned by Application.setCheckOut. The time
 * between check-in and check-out is rounded to the nearest quarter hour and
 * saved as a check-in-verified volunteer_hours record. It is approved on the
 * spot when it fits the shift (see canAutoApprove), so it shows
 * on the volunteer's profile and in the hours report without a coordinator
 * approving it by hand.
 *
 * Application.setCheckOut only updates a row whose checked_out_at is still
 * empty, so a second check-out cannot reach here and cannot double-count.
 */

const VolunteerHours = require('../models/VolunteerHours');
const Application = require('../models/Application');

/** Hours and date for a checked-out application, or null when nothing to log. */
function checkoutDuration(application) {
  if (!application?.checked_in_at || !application?.checked_out_at) return null;
  const inAt = new Date(application.checked_in_at);
  const outAt = new Date(application.checked_out_at);
  if (Number.isNaN(inAt.getTime()) || Number.isNaN(outAt.getTime())) return null;
  const rawHours = (outAt.getTime() - inAt.getTime()) / (1000 * 60 * 60);
  const hours = Application.roundHoursToQuarter(Math.max(rawHours, 0));
  if (!(hours > 0)) return null;
  const date = String(application.opportunity_start_date || application.checked_in_at).slice(0, 10);
  return { hours, date };
}

/** Never auto-approve a single check-in session longer than this. */
const MAX_AUTO_APPROVE_HOURS = 12;
/** Slack allowed over the scheduled shift length before staff must look. */
const AUTO_APPROVE_BUFFER_HOURS = 1;

/** Scheduled shift length in hours, or null when the shift times are unknown. */
function scheduledShiftHours(application) {
  const start = new Date(application?.opportunity_start_date);
  const end = new Date(application?.opportunity_end_date);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null;
  const hours = (end.getTime() - start.getTime()) / (1000 * 60 * 60);
  return hours > 0 ? hours : null;
}

/**
 * Whether measured hours can be approved without a coordinator. A session
 * longer than the scheduled shift plus a one-hour buffer, or longer than 12
 * hours in any case (a forgotten check-out), waits for staff approval
 * instead, like hand-logged hours.
 */
function canAutoApprove(hours, application) {
  if (!(hours > 0) || hours > MAX_AUTO_APPROVE_HOURS) return false;
  const scheduled = scheduledShiftHours(application);
  if (scheduled == null) return true;
  return hours <= scheduled + AUTO_APPROVE_BUFFER_HOURS;
}

/** Save the hours for a checked-out application. Returns the record or null. */
async function recordCheckoutHours(application) {
  const duration = checkoutDuration(application);
  if (!duration) return null;
  try {
    return await VolunteerHours.create(
      application.user_id,
      application.opportunity_id,
      duration.date,
      duration.hours,
      { verified_by_checkin: true, approved: canAutoApprove(duration.hours, application) }
    );
  } catch (error) {
    // Otherwise the volunteer is checked out with no hours and cannot retry.
    await Application.undoCheckOut(application.application_id);
    throw error;
  }
}

module.exports = {
  MAX_AUTO_APPROVE_HOURS,
  AUTO_APPROVE_BUFFER_HOURS,
  checkoutDuration,
  scheduledShiftHours,
  canAutoApprove,
  recordCheckoutHours,
};
