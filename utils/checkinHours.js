'use strict';

/**
 * Automatic hours from check-in and check-out (SL-NEXT-17).
 *
 * Every check-out path (in-app, poster QR and kiosk) calls recordCheckoutHours
 * with the application row returned by Application.setCheckOut. The time
 * between check-in and check-out is rounded to the nearest quarter hour and
 * saved as an approved, check-in-verified volunteer_hours record, so it shows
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

/** Save the hours for a checked-out application. Returns the record or null. */
async function recordCheckoutHours(application) {
  const duration = checkoutDuration(application);
  if (!duration) return null;
  return VolunteerHours.create(
    application.user_id,
    application.opportunity_id,
    duration.date,
    duration.hours,
    { verified_by_checkin: true, approved: true }
  );
}

module.exports = { checkoutDuration, recordCheckoutHours };
