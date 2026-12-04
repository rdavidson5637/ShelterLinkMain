/**
 * Pure cover-state view model for the manager week rota (SL-NEXT-13).
 * Reuses shift and coverage data returned by GET /api/admin/week-sheet.
 *
 * Colour / state priority (cover state first; shift type is a neutral label):
 *   - red   ('urgent' | 'uncovered'): urgent shift still needing cover, or 0 booked
 *   - amber ('short'):                some volunteers booked, but places still needed
 *   - green ('covered'):              0 places needed (full, or uncapped with >=1 booked)
 *   - neutral ('none'):               day with no scheduled shifts
 */

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function parseFilled(opp) {
  if (Array.isArray(opp?.volunteers)) return opp.volunteers.length;
  if (opp?.spots_filled != null && opp.spots_filled !== '') {
    return Math.max(0, Number(opp.spots_filled) || 0);
  }
  return 0;
}

function parseMax(opp) {
  const raw = opp?.max_volunteers;
  if (raw == null || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function parseTimePart(value) {
  if (!value) return '';
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const h = String(value.getHours()).padStart(2, '0');
    const m = String(value.getMinutes()).padStart(2, '0');
    return `${h}:${m}`;
  }
  const s = String(value).trim();
  const match = s.match(/[T ](\d{2}:\d{2})/);
  return match ? match[1] : '';
}

/**
 * Compact 24h time range for a rota cell (e.g. "09:00-12:00" with en dash).
 * Returns "All day" for date-only shifts without a time component.
 */
export function formatShiftTimeRange(startDate, endDate) {
  const startTime = parseTimePart(startDate);
  const endTime = parseTimePart(endDate);
  if (!startTime) return 'All day';
  if (endTime && endTime !== startTime) {
    return `${startTime}\u2013${endTime}`;
  }
  return startTime;
}

/**
 * Neutral shift-type label derived from the shift's existing title.
 * Never used to choose cell colour.
 */
export function formatShiftTypeLabel(opp) {
  const title = String(opp?.title || '').trim();
  return title || 'Shift';
}

/**
 * Short venue/area line (first comma-separated part of location).
 */
export function formatShortLocation(location) {
  const raw = String(location || '').trim();
  if (!raw || /^location tba$/i.test(raw)) return '';
  return raw.split(',')[0].trim();
}

/**
 * Classify a single shift's cover state for a rota cell.
 * Every capped shift exposes an explicit integer `needed` and `neededText`
 * ("0 needed", "1 needed", "3 needed") alongside `label` and `tone`.
 */
export function classifyShiftCover(opp) {
  const filled = parseFilled(opp);
  const max = parseMax(opp);
  const needed = max == null ? null : Math.max(0, max - filled);
  const isUrgent = Boolean(opp?.is_urgent);

  let state = 'covered';
  let tone = 'green';
  let label = 'Covered';

  const stillNeedsPeople = needed == null ? filled === 0 : needed > 0;

  if (isUrgent && (needed == null || needed > 0)) {
    state = 'urgent';
    tone = 'red';
    label = 'Urgent';
  } else if (filled === 0) {
    state = 'uncovered';
    tone = 'red';
    label = 'Uncovered';
  } else if (stillNeedsPeople) {
    state = 'short';
    tone = 'amber';
    label = 'Short';
  } else {
    state = 'covered';
    tone = 'green';
    label = 'Covered';
  }

  const neededText =
    needed != null
      ? `${needed} needed`
      : state === 'covered'
        ? '0 needed'
        : 'Needs cover';

  const countText = max != null ? `${filled}/${max}` : `${filled} booked`;

  return {
    filled,
    max,
    needed,
    isUrgent,
    state,
    tone,
    label,
    neededText,
    countText,
    isGreen: tone === 'green',
    isAmber: tone === 'amber',
    isRed: tone === 'red',
  };
}

/**
 * Classify a day's aggregate cover state from its shifts (and optional
 * weekCoverage day summary as fallback when shifts are omitted).
 */
export function classifyDayCover(day, dayCoverage = null) {
  const opportunities = Array.isArray(day?.opportunities) ? day.opportunities : null;

  if (opportunities) {
    if (opportunities.length === 0) {
      return {
        state: 'none',
        tone: 'neutral',
        label: 'No shifts',
        needed: 0,
        neededText: 'No shifts',
        countText: '0 shifts',
        filled: 0,
        capacity: 0,
        cappedShifts: 0,
        shiftCount: 0,
        urgentCount: 0,
        uncoveredCount: 0,
        shortCount: 0,
        coveredCount: 0,
      };
    }

    let filled = 0;
    let capacity = 0;
    let needed = 0;
    let cappedShifts = 0;
    let urgentCount = 0;
    let uncoveredCount = 0;
    let shortCount = 0;
    let coveredCount = 0;

    for (const opp of opportunities) {
      const c = classifyShiftCover(opp);
      filled += c.filled;
      if (c.max != null) {
        cappedShifts += 1;
        capacity += c.max;
        needed += c.needed || 0;
      }
      if (c.state === 'urgent') urgentCount += 1;
      else if (c.state === 'uncovered') uncoveredCount += 1;
      else if (c.state === 'short') shortCount += 1;
      else coveredCount += 1;
    }

    let state = 'covered';
    let tone = 'green';
    let label = 'Covered';
    if (urgentCount > 0) {
      state = 'urgent';
      tone = 'red';
      label = 'Urgent';
    } else if (uncoveredCount > 0) {
      state = 'uncovered';
      tone = 'red';
      label = 'Uncovered';
    } else if (shortCount > 0 || needed > 0) {
      state = 'short';
      tone = 'amber';
      label = 'Short';
    }

    const neededText =
      cappedShifts > 0
        ? `${needed} needed`
        : tone === 'red'
          ? 'Needs cover'
          : '0 needed';
    const countText =
      cappedShifts > 0 ? `${filled}/${capacity}` : `${filled} booked`;

    return {
      state,
      tone,
      label,
      needed,
      neededText,
      countText,
      filled,
      capacity,
      cappedShifts,
      shiftCount: opportunities.length,
      urgentCount,
      uncoveredCount,
      shortCount,
      coveredCount,
    };
  }

  // Fallback when only summary totals from utils/weekCoverage.js are supplied.
  const cov = dayCoverage || {};
  const shiftCount = Number(cov.shift_count) || 0;
  if (!shiftCount || cov.level === 'none') {
    return {
      state: 'none',
      tone: 'neutral',
      label: 'No shifts',
      needed: 0,
      neededText: 'No shifts',
      countText: '0 shifts',
      filled: 0,
      capacity: 0,
      cappedShifts: 0,
      shiftCount: 0,
      urgentCount: 0,
      uncoveredCount: 0,
      shortCount: 0,
      coveredCount: 0,
    };
  }

  const filled = Number(cov.filled) || 0;
  const capacity = Number(cov.capacity) || 0;
  const needed = Number(cov.open) || 0;
  const cappedShifts = Number(cov.capped_shifts) || 0;

  let state = 'covered';
  let tone = 'green';
  let label = 'Covered';
  if (cov.level === 'empty' || cov.level === 'uncapped_empty') {
    state = 'uncovered';
    tone = 'red';
    label = 'Uncovered';
  } else if (cov.level === 'short' || cov.level === 'partial' || needed > 0) {
    state = 'short';
    tone = 'amber';
    label = 'Short';
  }

  const neededText =
    cappedShifts > 0
      ? `${needed} needed`
      : tone === 'red'
        ? 'Needs cover'
        : '0 needed';
  const countText =
    cappedShifts > 0 ? `${filled}/${capacity}` : `${filled} booked`;

  return {
    state,
    tone,
    label,
    needed,
    neededText,
    countText,
    filled,
    capacity,
    cappedShifts,
    shiftCount,
    urgentCount: 0,
    uncoveredCount: state === 'uncovered' ? shiftCount : 0,
    shortCount: state === 'short' ? shiftCount : 0,
    coveredCount: state === 'covered' ? shiftCount : 0,
  };
}

function plural(n, singular, pluralWord = `${singular}s`) {
  return `${n} ${n === 1 ? singular : pluralWord}`;
}

function formatDayShortLabel(dateIso) {
  if (!dateIso || !DATE_RE.test(String(dateIso))) return String(dateIso || '');
  const d = new Date(`${dateIso}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return String(dateIso);
  return d.toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
}

function formatWeekdayOnly(dateIso) {
  if (!dateIso || !DATE_RE.test(String(dateIso))) return String(dateIso || '');
  const d = new Date(`${dateIso}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return String(dateIso);
  return d.toLocaleDateString('en-GB', {
    weekday: 'short',
    timeZone: 'UTC',
  });
}

function formatDayMonth(dateIso) {
  if (!dateIso || !DATE_RE.test(String(dateIso))) return '';
  const d = new Date(`${dateIso}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
}

/**
 * Assemble the cover-coloured week rota view model from a /api/admin/week-sheet response.
 */
export function buildWeekRotaModel(sheet, { todayIso = '' } = {}) {
  const today = DATE_RE.test(String(todayIso)) ? String(todayIso) : '';
  const coverageByDate = new Map(
    (sheet?.coverage?.days || []).map((d) => [d.date, d])
  );

  let totalShifts = 0;
  let urgentCount = 0;
  let uncoveredCount = 0;
  let amberCount = 0;
  let greenCount = 0;
  let totalNeeded = 0;
  let totalFilled = 0;
  let totalCapacity = 0;
  let cappedShifts = 0;

  const days = (sheet?.days || []).map((day) => {
    const dayCov = coverageByDate.get(day.date) || null;
    const cover = classifyDayCover(day, dayCov);
    const dayShort = formatDayShortLabel(day.date);

    const cells = (day.opportunities || []).map((opp, idx) => {
      const id = opp.opportunity_id ?? opp.id ?? `${day.date}-${idx}`;
      const cellCover = classifyShiftCover(opp);
      const shiftType = formatShiftTypeLabel(opp);
      const locationShort = formatShortLocation(opp.location);
      const timeLabel = formatShiftTimeRange(opp.start_date, opp.end_date);

      totalShifts += 1;
      totalFilled += cellCover.filled;
      if (cellCover.max != null) {
        cappedShifts += 1;
        totalCapacity += cellCover.max;
        totalNeeded += cellCover.needed || 0;
      }
      if (cellCover.state === 'urgent') urgentCount += 1;
      else if (cellCover.state === 'uncovered') uncoveredCount += 1;
      else if (cellCover.state === 'short') amberCount += 1;
      else greenCount += 1;

      const fillDetail =
        cellCover.max != null
          ? `${cellCover.filled} of ${cellCover.max} filled`
          : `${cellCover.filled} booked`;
      const ariaParts = [
        dayShort,
        timeLabel,
        shiftType,
        `${cellCover.label}, ${cellCover.neededText}`,
        fillDetail,
      ];
      if (locationShort) ariaParts.push(locationShort);

      return {
        id,
        anchorId: `shift-${id}`,
        date: day.date,
        shiftType,
        locationShort,
        timeLabel,
        waitlistCount: Number(opp.waitlist_count) || 0,
        cover: cellCover,
        ariaLabel: ariaParts.join('. '),
      };
    });

    return {
      date: day.date,
      anchorId: `day-${day.date}`,
      isToday: Boolean(today && day.date === today),
      weekdayLabel: formatWeekdayOnly(day.date),
      dateLabel: formatDayMonth(day.date),
      shortLabel: dayShort,
      daySheetHref: `/pages/admin/day-sheet.html?date=${encodeURIComponent(day.date)}`,
      cover,
      legacyCoverage: dayCov,
      cells,
    };
  });

  const redCount = urgentCount + uncoveredCount;

  const summaryParts = [];
  if (totalShifts === 0) {
    summaryParts.push('No shifts scheduled this week');
  } else {
    if (redCount > 0) summaryParts.push(`${redCount} urgent or uncovered`);
    if (amberCount > 0) summaryParts.push(`${amberCount} short`);
    if (greenCount > 0) summaryParts.push(`${greenCount} covered`);
    if (cappedShifts > 0) {
      summaryParts.push(`${plural(totalNeeded, 'person', 'people')} still needed`);
    }
  }

  return {
    weekStart: sheet?.week_start || '',
    weekEnd: sheet?.week_end || '',
    days,
    summary: {
      totalShifts,
      redCount,
      urgentCount,
      uncoveredCount,
      amberCount,
      greenCount,
      totalNeeded,
      totalFilled,
      totalCapacity,
      cappedShifts,
      headline: summaryParts.join(' \u00b7 '),
    },
  };
}
