/**
 * Pure view-model and plain-copy helpers for the volunteer "My shifts" home
 * screen (SL-NEXT-12). Zero DOM dependency so every rule can be unit-tested
 * directly.
 *
 * Reuses existing shift/application data from:
 * - GET /api/applications/my-applications
 * - GET /api/opportunities
 * - GET /api/qualifications/mine
 * - GET /api/public/config (demoMode flag)
 */

import { parseShiftDate, upcomingFirst } from './dateFormat.js';
import { getMissingSkills } from './shiftSkills.js';

export const UNDO_CANCEL_WINDOW_MS = 6000;
export const DEFAULT_OPEN_LIMIT = 6;

const CONFIRMED_STATUSES = new Set(['accepted', 'approved']);
const ACTIVE_APPLICATION_STATUSES = new Set([
  'accepted',
  'approved',
  'pending',
  'waitlisted',
]);

export function isConfirmedStatus(status) {
  return CONFIRMED_STATUSES.has(String(status || '').toLowerCase());
}

/**
 * Natural 12-hour time for phone confirmations, e.g. "9am", "1:30pm", "12pm".
 */
export function formatShortTime12h(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return '';
  const hours24 = date.getHours();
  const minutes = date.getMinutes();
  const suffix = hours24 >= 12 ? 'pm' : 'am';
  const hours12 = hours24 % 12 === 0 ? 12 : hours24 % 12;
  if (minutes === 0) return `${hours12}${suffix}`;
  return `${hours12}:${String(minutes).padStart(2, '0')}${suffix}`;
}

/**
 * Plain day label for short confirmations: "Today", "Tomorrow", "Saturday"
 * (within the next 6 days), or "Sat 12 Dec" further ahead.
 */
export function formatPlainDay(date, now = new Date()) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return '';
  const startOfDate = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const startOfNow = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const dayDiff = Math.round((startOfDate - startOfNow) / 86400000);
  if (dayDiff === 0) return 'Today';
  if (dayDiff === 1) return 'Tomorrow';
  if (dayDiff === -1) return 'Yesterday';
  if (dayDiff >= 2 && dayDiff <= 6) {
    return date.toLocaleDateString('en-GB', { weekday: 'long' });
  }
  const opts = { weekday: 'short', day: 'numeric', month: 'short' };
  if (date.getFullYear() !== now.getFullYear()) opts.year = 'numeric';
  return date.toLocaleDateString('en-GB', opts);
}

/**
 * Short readable place label for phone confirmations:
 * "Main Kennels, Crosskennan Demo Shelter" -> "Main Kennels".
 * Falls back to shift title when location is blank or TBA.
 */
export function shortPlaceLabel(location, title) {
  const rawLoc = String(location || '').trim();
  if (rawLoc && rawLoc.toLowerCase() !== 'location tba') {
    const firstPart = rawLoc.split(',')[0].trim();
    if (firstPart) return firstPart;
  }
  const rawTitle = String(title || '').trim();
  return rawTitle || 'your shift';
}

/**
 * Plain shift summary for confirmation banners, e.g.
 * "Saturday 9am, Main Kennels" or "Today 9am, Main Kennels".
 */
export function formatPlainShiftSummary(shift, now = new Date()) {
  if (!shift) return 'this shift';
  const startRaw =
    shift.opportunity_start_date || shift.start_date || shift.start || null;
  const location = shift.opportunity_location || shift.location || '';
  const title = shift.opportunity_title || shift.title || '';
  const place = shortPlaceLabel(location, title);
  const start = parseShiftDate(startRaw);
  if (!start) return place;
  const day = formatPlainDay(start, now);
  const time = formatShortTime12h(start);
  const when = [day, time].filter(Boolean).join(' ');
  return when ? `${when}, ${place}` : place;
}

/**
 * Plain, readable confirmation message for every one-tap phone action.
 */
export function buildConfirmationCopy(
  action,
  shift,
  { status = 'accepted', now = new Date() } = {}
) {
  const summary = formatPlainShiftSummary(shift, now);
  switch (action) {
    case 'claim': {
      const s = String(status || '').toLowerCase();
      if (s === 'accepted' || s === 'approved') {
        return `You are booked for ${summary}`;
      }
      if (s === 'waitlisted') {
        return `Added to the waitlist for ${summary}`;
      }
      return `Request sent for ${summary}. Staff will confirm.`;
    }
    case 'check-in':
      return `Checked in for ${summary}`;
    case 'check-out':
      return `Checked out of ${summary}. Hours recorded.`;
    case 'cancel':
      return `Cancelled ${summary}.`;
    case 'undo-cancel':
      return `Kept ${summary}.`;
    case 'swap':
      return `Swap offered for ${summary}.`;
    case 'undo-swap':
      return `Swap withdrawn for ${summary}.`;
    default:
      return summary;
  }
}

/**
 * Matches backend applicationController.isWithinCheckInWindow:
 * - Normal mode: from 1 hour before shift start until 23:59:59.999 of shift day.
 * - Demo mode: all day on the shift's calendar day (00:00:00 to 23:59:59.999).
 */
export function isWithinCheckInWindow(
  startValue,
  { now = new Date(), demoMode = false } = {}
) {
  const start = parseShiftDate(startValue);
  if (!start) return false;
  const endOfDay = new Date(
    start.getFullYear(),
    start.getMonth(),
    start.getDate(),
    23,
    59,
    59,
    999
  );
  if (demoMode) {
    const startOfDay = new Date(
      start.getFullYear(),
      start.getMonth(),
      start.getDate(),
      0,
      0,
      0,
      0
    );
    return now.getTime() >= startOfDay.getTime() && now.getTime() <= endOfDay.getTime();
  }
  const windowStart = start.getTime() - 60 * 60 * 1000;
  return now.getTime() >= windowStart && now.getTime() <= endOfDay.getTime();
}

/**
 * True when an accepted shift is inside its cancellation cutoff window
 * (default 24 hours before start). Pending and waitlisted shifts can always
 * be cancelled directly.
 */
export function isWithinCancelCutoff(app, now = new Date()) {
  if (!app || !isConfirmedStatus(app.status)) return false;
  const start = parseShiftDate(app.opportunity_start_date || app.start_date);
  if (!start) return false;
  const raw = Number(app.cancellation_cutoff_hours ?? 24);
  const safeCutoff = Number.isFinite(raw) && raw >= 0 ? raw : 24;
  return start.getTime() - now.getTime() <= safeCutoff * 60 * 60 * 1000;
}

/**
 * True when a shift's start date is on the same local calendar day as `now`.
 */
export function isSameLocalDay(value, now = new Date()) {
  const d = parseShiftDate(value);
  if (!d) return false;
  return (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  );
}

/**
 * Determine which one-tap actions are available for a volunteer's application.
 */
export function getShiftActions(app, { now = new Date(), demoMode = false } = {}) {
  const status = String(app?.status || '').toLowerCase();
  const confirmed = isConfirmedStatus(status);
  const checkedIn = Boolean(app?.checked_in_at && !app?.checked_out_at);
  const checkedOut = Boolean(app?.checked_out_at);
  const hasOpenSwap = Boolean(app?.open_swap_id);
  const withinWindow =
    confirmed &&
    isWithinCheckInWindow(app?.opportunity_start_date || app?.start_date, {
      now,
      demoMode,
    });
  const withinCutoff = isWithinCancelCutoff(app, now);
  const cutoffHours = Number(app?.cancellation_cutoff_hours ?? 24);
  const safeCutoffHours = Number.isFinite(cutoffHours) && cutoffHours >= 0 ? cutoffHours : 24;

  const canCheckIn = confirmed && !app?.checked_in_at && !checkedOut && withinWindow;
  const canCheckOut = confirmed && checkedIn && withinWindow;
  const canCancel = !app?.checked_in_at && !checkedOut && (!confirmed || !withinCutoff);
  const canRequestSwap =
    confirmed && !app?.checked_in_at && !checkedOut && withinCutoff && !hasOpenSwap;

  let statusLabel = 'Booked';
  let statusTone = 'confirmed';
  if (checkedOut) {
    statusLabel = 'Checked out';
    statusTone = 'done';
  } else if (checkedIn) {
    statusLabel = 'Checked in';
    statusTone = 'checked_in';
  } else if (hasOpenSwap) {
    statusLabel = 'Swap offered';
    statusTone = 'pending';
  } else if (status === 'pending') {
    statusLabel = 'Awaiting approval';
    statusTone = 'pending';
  } else if (status === 'waitlisted') {
    statusLabel = app?.waitlist_position
      ? `Waitlist #${app.waitlist_position}`
      : 'Waitlisted';
    statusTone = 'pending';
  } else if (isSameLocalDay(app?.opportunity_start_date || app?.start_date, now)) {
    statusLabel = 'Today';
    statusTone = 'today';
  }

  return {
    confirmed,
    checkedIn,
    checkedOut,
    hasOpenSwap,
    withinWindow,
    withinCutoff,
    cutoffHours: safeCutoffHours,
    canCheckIn,
    canCheckOut,
    canCancel,
    canRequestSwap,
    statusLabel,
    statusTone,
  };
}

function isUpcomingApplication(app, now) {
  const status = String(app?.status || '').toLowerCase();
  if (!ACTIVE_APPLICATION_STATUSES.has(status)) return false;
  const start = parseShiftDate(app.opportunity_start_date || app.opportunity_end_date);
  if (!start) return true;
  const end = parseShiftDate(app.opportunity_end_date);
  const endOfStartDay = new Date(
    start.getFullYear(),
    start.getMonth(),
    start.getDate(),
    23,
    59,
    59,
    999
  );
  const horizon = end && end.getTime() > endOfStartDay.getTime() ? end : endOfStartDay;
  return horizon.getTime() >= now.getTime();
}

function compareApplicationsSoonest(a, b) {
  const aDate = parseShiftDate(a.opportunity_start_date || a.opportunity_end_date);
  const bDate = parseShiftDate(b.opportunity_start_date || b.opportunity_end_date);
  if (!aDate && !bDate) return 0;
  if (!aDate) return 1;
  if (!bDate) return -1;
  return aDate.getTime() - bDate.getTime();
}

function placesLeftFor(opp) {
  const rawMax = opp?.max_volunteers ?? opp?.maxVolunteers;
  const max = rawMax == null || rawMax === '' ? null : Number(rawMax);
  if (!Number.isFinite(max) || max <= 0) return null;
  const filled = Math.max(0, Number(opp?.spots_filled ?? opp?.spotsFilled ?? 0));
  return Math.max(0, max - filled);
}

/**
 * Assemble the complete volunteer "My shifts" view model from existing API
 * payloads.
 */
export function buildMyShiftsViewModel({
  applications = [],
  opportunities = [],
  qualifications = [],
  pendingCancelIds = [],
  urgentCoverIds = [],
  profileApproved = true,
  demoMode = false,
  now = new Date(),
  openLimit = DEFAULT_OPEN_LIMIT,
} = {}) {
  const appsList = Array.isArray(applications) ? applications : [];
  const oppsList = Array.isArray(opportunities) ? opportunities : [];
  const qualsList = Array.isArray(qualifications) ? qualifications : [];
  const cancelledSet = new Set(Array.from(pendingCancelIds || [], (id) => String(id)));
  const urgentCoverSet = new Set(Array.from(urgentCoverIds || [], (id) => String(id)));

  // Keep track of every opportunity the volunteer currently has an active
  // application for (including ones currently inside the Undo grace window so
  // they do not appear twice before the cancel commits).
  const heldOpportunityIds = new Set();
  appsList.forEach((app) => {
    const status = String(app?.status || '').toLowerCase();
    if (ACTIVE_APPLICATION_STATUSES.has(status) && app.opportunity_id != null) {
      heldOpportunityIds.add(String(app.opportunity_id));
    }
  });

  const visibleUpcoming = appsList
    .filter((app) => app && !cancelledSet.has(String(app.id ?? app.application_id)))
    .filter((app) => isUpcomingApplication(app, now))
    .sort(compareApplicationsSoonest)
    .map((app) => ({
      ...app,
      id: app.id ?? app.application_id,
      actions: getShiftActions(app, { now, demoMode }),
    }));

  const confirmedActive = visibleUpcoming.filter(
    (app) => app.actions.confirmed && !app.actions.checkedOut
  );
  const confirmedCompletedToday = visibleUpcoming.filter(
    (app) => app.actions.confirmed && app.actions.checkedOut
  );

  // Next shift is the soonest active confirmed shift, or today's just-completed
  // shift if no other confirmed shift follows it.
  const nextShift = confirmedActive[0] || confirmedCompletedToday[0] || null;
  const nextId = nextShift ? String(nextShift.id) : null;

  const otherShifts = visibleUpcoming.filter((app) => String(app.id) !== nextId);

  // Claimable open shifts: upcoming, open, not closed day, spots left,
  // not already held, and volunteer meets skill requirements.
  const claimableAll = upcomingFirst(oppsList, now)
    .filter((opp) => {
      const oppId = opp.id ?? opp.opportunity_id;
      if (oppId == null) return false;
      if (heldOpportunityIds.has(String(oppId))) return false;
      if (urgentCoverSet.has(String(oppId))) return false;
      if (opp.closed_reason) return false;
      if (opp.status && String(opp.status).toLowerCase() !== 'open') return false;
      const left = placesLeftFor(opp);
      if (left !== null && left <= 0) return false;
      const missing = getMissingSkills(opp.required_qualifications || [], qualsList);
      if (missing.length > 0) return false;
      return true;
    })
    .map((opp) => {
      const oppId = opp.id ?? opp.opportunity_id;
      const left = placesLeftFor(opp);
      const max = Number(opp.max_volunteers ?? opp.maxVolunteers) || null;
      const filled = Math.max(0, Number(opp.spots_filled ?? opp.spotsFilled ?? 0));
      const isShort = Boolean(
        Number(opp.is_urgent) || (max && filled / max < 0.5)
      );
      return {
        ...opp,
        id: oppId,
        opportunity_id: oppId,
        placesLeft: left,
        spotsFilled: filled,
        maxVolunteers: max,
        isUrgent: Boolean(Number(opp.is_urgent)),
        needsCover: isShort,
        canClaim: Boolean(profileApproved),
      };
    });

  const limit = Number.isInteger(openLimit) && openLimit > 0 ? openLimit : DEFAULT_OPEN_LIMIT;

  return {
    nextShift,
    otherShifts,
    openShifts: claimableAll.slice(0, limit),
    totalOpenCount: claimableAll.length,
    confirmedCount: visibleUpcoming.filter((a) => a.actions.confirmed).length,
    pendingCount: visibleUpcoming.filter((a) => !a.actions.confirmed).length,
  };
}
