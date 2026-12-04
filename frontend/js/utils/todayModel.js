/**
 * Pure view-model helpers for the manager "Today" screen (SL-NEXT-11).
 * Reuses data returned by existing staff endpoints (/admin/week-sheet,
 * /admin/this-week, /admin/stats, /hours/pending) with zero DOM dependency.
 */

import { classifyDayCover } from './rotaCoverModel.js';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Monday (YYYY-MM-DD) of the ISO week containing dateIso. */
export function mondayOfIso(dateIso) {
  if (!dateIso || !DATE_RE.test(String(dateIso))) return '';
  const d = new Date(`${dateIso}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return '';
  const day = d.getUTCDay();
  const diff = day === 0 ? -6 : 1 - day;
  d.setUTCDate(d.getUTCDate() + diff);
  return d.toISOString().slice(0, 10);
}

/** Shift a YYYY-MM-DD date string by whole calendar days. */
export function addDaysIso(dateIso, days) {
  if (!dateIso || !DATE_RE.test(String(dateIso))) return '';
  const d = new Date(`${dateIso}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return '';
  d.setUTCDate(d.getUTCDate() + Number(days || 0));
  return d.toISOString().slice(0, 10);
}

/** Human-readable check-in status for a volunteer on a shift. */
export function checkInStatusLabel(status) {
  switch (status) {
    case 'checked_in':
      return 'Checked in';
    case 'checked_out':
      return 'Checked out';
    case 'no_show':
      return 'No-show';
    default:
      return 'Expected';
  }
}

/**
 * Per-shift cover numbers and status level.
 * Matches utils/weekCoverage.js thresholds so Today and Week sheet always agree.
 */
export function shiftCover(opp) {
  const filled = Array.isArray(opp?.volunteers)
    ? opp.volunteers.length
    : Math.max(0, Number(opp?.spots_filled) || 0);
  const rawMax = opp?.max_volunteers;
  const parsedMax =
    rawMax == null || rawMax === '' ? null : Number(rawMax);
  const max =
    parsedMax != null && Number.isFinite(parsedMax) && parsedMax > 0
      ? parsedMax
      : null;
  const open = max == null ? null : Math.max(0, max - filled);

  let level = 'uncapped_empty';
  if (max == null) {
    level = filled > 0 ? 'uncapped' : 'uncapped_empty';
  } else if (open === 0) {
    level = 'full';
  } else if (filled === 0) {
    level = 'empty';
  } else if (filled / max < 0.5) {
    level = 'short';
  } else {
    level = 'partial';
  }

  const levelLabels = {
    full: 'Full',
    empty: 'Unfilled',
    short: 'Short',
    partial: 'Partly filled',
    uncapped: 'Booked',
    uncapped_empty: 'No bookings',
  };

  const coverNumber = max == null ? `${filled} booked` : `${filled} / ${max}`;

  return {
    filled,
    max,
    open,
    level,
    levelLabel: levelLabels[level] || 'Cover',
    coverNumber,
    isShort: level === 'empty' || level === 'short',
    needsCover: open != null && open > 0,
  };
}

/** Day-level cover text for the compact 7-day coverage heat strip. */
export function dayCoverNumber(dayCoverage) {
  if (!dayCoverage || !dayCoverage.shift_count) return '0 shifts';
  if (!dayCoverage.capped_shifts) {
    return `${Number(dayCoverage.filled) || 0} booked`;
  }
  return `${Number(dayCoverage.filled) || 0} / ${Number(dayCoverage.capacity) || 0}`;
}

function daySheetHref(dateIso) {
  return dateIso
    ? `/pages/admin/day-sheet.html?date=${encodeURIComponent(dateIso)}`
    : '/pages/admin/day-sheet.html';
}

function weekSheetHref(weekStart) {
  return weekStart
    ? `/pages/admin/week-sheet.html?week_start=${encodeURIComponent(weekStart)}`
    : '/pages/admin/week-sheet.html';
}

function plural(n, singular, pluralWord = `${singular}s`) {
  return `${n} ${n === 1 ? singular : pluralWord}`;
}

function compareShortShifts(a, b) {
  if (a.isToday !== b.isToday) return a.isToday ? -1 : 1;
  if (a.is_urgent !== b.is_urgent) return a.is_urgent ? -1 : 1;
  const aEmpty = a.cover.level === 'empty' ? 1 : 0;
  const bEmpty = b.cover.level === 'empty' ? 1 : 0;
  if (aEmpty !== bEmpty) return bEmpty - aEmpty;
  const aStart = String(a.start_date || a.date || '');
  const bStart = String(b.start_date || b.date || '');
  return aStart.localeCompare(bStart);
}

/**
 * Assemble the complete manager "Today" screen model from existing API data.
 */
export function buildTodayViewModel({
  weekSheet = null,
  thisWeek = null,
  stats = null,
  pendingHours = [],
  todayIso = '',
} = {}) {
  const today = DATE_RE.test(String(todayIso)) ? String(todayIso) : '';
  const weekStart = weekSheet?.week_start || (today ? mondayOfIso(today) : '');
  const weekEnd = weekSheet?.week_end || (weekStart ? addDaysIso(weekStart, 6) : '');
  const nextWeekStart = weekStart ? addDaysIso(weekStart, 7) : '';

  const days = Array.isArray(weekSheet?.days) ? weekSheet.days : [];
  const todayDay =
    days.find((d) => d.date === today) || { date: today, opportunities: [] };

  const todayShifts = (todayDay.opportunities || []).map((opp) => {
    const cover = shiftCover(opp);
    const volunteers = (opp.volunteers || []).map((v) => ({
      user_id: v.user_id,
      name:
        v.name ||
        `${v.first_name || ''} ${v.last_name || ''}`.trim() ||
        'Volunteer',
      phone: v.phone || null,
      check_in_status: v.check_in_status || 'not_checked_in',
      statusLabel: checkInStatusLabel(v.check_in_status),
      href:
        v.user_id != null
          ? `/pages/admin/volunteers.html?user=${encodeURIComponent(v.user_id)}`
          : '/pages/admin/volunteers.html',
    }));

    return {
      opportunity_id: opp.opportunity_id || opp.id,
      title: opp.title || 'Shift',
      location: opp.location || '',
      start_date: opp.start_date || null,
      end_date: opp.end_date || null,
      check_in_code: opp.check_in_code || null,
      status: opp.status || 'open',
      is_urgent: Boolean(opp.is_urgent),
      waitlist_count: Number(opp.waitlist_count) || 0,
      animals: Array.isArray(opp.animals) ? opp.animals : [],
      cover,
      volunteers,
      href: daySheetHref(today),
    };
  });

  const uniqueVolunteerIds = new Set();
  let bookedSlots = 0;
  let checkedInCount = 0;
  let capacity = 0;
  let cappedShifts = 0;
  let openToday = 0;
  let shortTodayCount = 0;

  for (const shift of todayShifts) {
    bookedSlots += shift.cover.filled;
    if (shift.cover.max != null) {
      cappedShifts += 1;
      capacity += shift.cover.max;
      openToday += shift.cover.open || 0;
    }
    if (shift.cover.isShort) shortTodayCount += 1;
    for (const v of shift.volunteers) {
      if (v.user_id != null) uniqueVolunteerIds.add(v.user_id);
      if (v.check_in_status === 'checked_in' || v.check_in_status === 'checked_out') {
        checkedInCount += 1;
      }
    }
  }

  const todayTotals = {
    shiftCount: todayShifts.length,
    bookedSlots,
    volunteerCount: uniqueVolunteerIds.size || bookedSlots,
    checkedInCount,
    capacity,
    cappedShifts,
    open: openToday,
    shortCount: shortTodayCount,
    coverNumber:
      cappedShifts > 0
        ? `${bookedSlots} / ${capacity}`
        : todayShifts.length > 0
          ? `${bookedSlots} booked`
          : '0 shifts',
  };

  // Upcoming shifts in this week (today onwards, excluding completed/cancelled).
  const upcomingShifts = [];
  for (const day of days) {
    if (today && day.date < today) continue;
    for (const opp of day.opportunities || []) {
      if (opp.status === 'completed' || opp.status === 'cancelled') continue;
      upcomingShifts.push({
        opportunity_id: opp.opportunity_id || opp.id,
        date: day.date,
        isToday: day.date === today,
        title: opp.title || 'Shift',
        location: opp.location || '',
        start_date: opp.start_date || null,
        end_date: opp.end_date || null,
        is_urgent: Boolean(opp.is_urgent),
        cover: shiftCover(opp),
        href: daySheetHref(day.date),
      });
    }
  }

  const shortShifts = upcomingShifts
    .filter((s) => s.cover.isShort)
    .sort(compareShortShifts);

  const partialShiftsCount = upcomingShifts.filter(
    (s) => s.cover.level === 'partial'
  ).length;

  // Urgent queue: urgent shifts needing cover, unfilled shifts today, then
  // pending approvals, waitlist offers, and soon-expiring training.
  const urgentItems = [];
  const seenUrgentShiftIds = new Set();

  const urgentShifts = upcomingShifts
    .filter(
      (s) =>
        (s.is_urgent && (s.cover.needsCover || s.cover.max == null)) ||
        (s.isToday && s.cover.level === 'empty')
    )
    .sort(compareShortShifts);

  for (const shift of urgentShifts) {
    if (seenUrgentShiftIds.has(shift.opportunity_id)) continue;
    seenUrgentShiftIds.add(shift.opportunity_id);
    urgentItems.push({
      kind: 'shift',
      id: `urgent-shift-${shift.opportunity_id}`,
      opportunity_id: shift.opportunity_id,
      title: shift.title,
      date: shift.date,
      isToday: shift.isToday,
      start_date: shift.start_date,
      end_date: shift.end_date,
      location: shift.location,
      is_urgent: shift.is_urgent,
      cover: shift.cover,
      href: shift.href,
    });
  }

  const weekPendingBookings = Array.isArray(thisWeek?.pending_bookings)
    ? thisWeek.pending_bookings
    : [];
  const totalPendingApps = Math.max(
    weekPendingBookings.length,
    Number(stats?.pendingApplications) || 0
  );
  if (totalPendingApps > 0) {
    urgentItems.push({
      kind: 'pending_bookings',
      id: 'urgent-pending-bookings',
      title: `${plural(totalPendingApps, 'pending booking')}`,
      detail:
        weekPendingBookings.length > 0
          ? `${plural(weekPendingBookings.length, 'booking')} for this week waiting on approval`
          : 'Waiting on staff approval',
      href: '/pages/admin/review-applications.html',
    });
  }

  const pendingHoursList = Array.isArray(pendingHours) ? pendingHours : [];
  if (pendingHoursList.length > 0) {
    urgentItems.push({
      kind: 'pending_hours',
      id: 'urgent-pending-hours',
      title: `${plural(pendingHoursList.length, 'hour submission')} to approve`,
      detail: 'Logged volunteer time waiting on review',
      href: '/pages/admin/approve-hours.html',
    });
  }

  const waitlistOffers = Array.isArray(thisWeek?.waitlist_offers)
    ? thisWeek.waitlist_offers
    : [];
  if (waitlistOffers.length > 0) {
    urgentItems.push({
      kind: 'waitlist_offers',
      id: 'urgent-waitlist-offers',
      title: `${plural(waitlistOffers.length, 'waitlist offer')} open`,
      detail:
        waitlistOffers.length === 1
          ? `${waitlistOffers[0].title}: ${waitlistOffers[0].detail}`
          : 'Timed offers waiting on volunteer replies',
      href: weekSheetHref(weekStart),
    });
  }

  const expiringTraining = Array.isArray(thisWeek?.training_expiring)
    ? thisWeek.training_expiring
    : [];
  if (expiringTraining.length > 0) {
    urgentItems.push({
      kind: 'training_expiring',
      id: 'urgent-training-expiring',
      title:
        expiringTraining.length === 1
          ? `${expiringTraining[0].title}: training expiring soon`
          : `${plural(expiringTraining.length, 'training record')} expiring in 30 days`,
      detail:
        expiringTraining.length === 1
          ? expiringTraining[0].detail || 'Expires within 30 days'
          : 'Review expiring qualifications and send reminders',
      href:
        expiringTraining.length === 1 && expiringTraining[0].href
          ? expiringTraining[0].href
          : '/pages/admin/expiry-dashboard.html',
    });
  }

  const daysByDate = new Map(days.map((day) => [day.date, day]));
  const heatDays = (weekSheet?.coverage?.days || []).map((d) => ({
    ...d,
    isToday: d.date === today,
    coverNumber: dayCoverNumber(d),
    rotaCover: classifyDayCover(daysByDate.get(d.date) || null, d),
    href: daySheetHref(d.date),
  }));

  return {
    today,
    weekStart,
    weekEnd,
    nextWeekStart,
    todayShifts,
    todayTotals,
    shortShifts,
    partialShiftsCount,
    urgentItems,
    heatDays,
    weekCoverage: weekSheet?.coverage?.week || null,
    weekSheetHref: weekSheetHref(weekStart),
    nextWeekSheetHref: weekSheetHref(nextWeekStart),
  };
}
