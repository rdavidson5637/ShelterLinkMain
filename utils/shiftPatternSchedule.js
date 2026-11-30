'use strict';

/**
 * Pure scheduling and validation helpers for recurring weekly shift patterns
 * (SL-DAY-24). All dates are shelter-local 'YYYY-MM-DD' strings and times are
 * 24-hour 'HH:MM' wall-clock strings.
 */

const { isIsoDate, closureOn } = require('./closureDates');

const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const WEEKDAY_SET = new Set(WEEKDAYS);
const WEEKDAY_LABELS = {
  mon: 'Monday',
  tue: 'Tuesday',
  wed: 'Wednesday',
  thu: 'Thursday',
  fri: 'Friday',
  sat: 'Saturday',
  sun: 'Sunday',
};
const JS_DAY_TO_WEEKDAY = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

const TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const HORIZON_WEEKS = 8;
const HORIZON_DAYS = HORIZON_WEEKS * 7;
const MAX_PLACES = 500;
const DEFAULT_CUTOFF_HOURS = 24;
const MAX_CUTOFF_HOURS = 168;

function pad2(n) {
  return String(n).padStart(2, '0');
}

function isTimeHHMM(value) {
  return TIME_RE.test(String(value || '').trim());
}

function addDays(isoDate, days) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate || ''));
  if (!m) throw new Error('Invalid ISO date');
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  d.setUTCDate(d.getUTCDate() + Number(days || 0));
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

function weekdayOf(isoDate) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate || ''));
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return JS_DAY_TO_WEEKDAY[d.getUTCDay()];
}

function buildShiftTimestamps(isoDate, startTime, endTime) {
  return {
    start_date: `${isoDate} ${startTime}:00`,
    end_date: `${isoDate} ${endTime}:00`,
  };
}

function trimNullable(value, maxLen) {
  if (value == null) return null;
  const s = String(value).trim();
  if (!s) return null;
  if (s.length > maxLen) return { tooLong: true };
  return s;
}

function parseBoolFlag(value, fallback) {
  if (value === undefined) return fallback;
  if (value === true || value === 1 || value === '1' || value === 'true') return 1;
  if (value === false || value === 0 || value === '0' || value === 'false') return 0;
  return null;
}

/**
 * Validate and normalise create or update input for a recurring shift pattern.
 * When `existing` is supplied, omitted fields inherit their stored values so
 * edits can send either a full form or a partial update.
 */
function parsePatternInput(body = {}, { existing = null } = {}) {
  const src = body && typeof body === 'object' ? body : {};

  const rawTitle = src.title !== undefined ? src.title : (src.role !== undefined ? src.role : existing?.title);
  const title = String(rawTitle || '').trim();
  if (!title) return { error: 'Enter a role or shift title' };
  if (title.length > 255) return { error: 'Keep the role title under 255 characters' };

  const rawWeekday = src.weekday !== undefined ? src.weekday : existing?.weekday;
  const weekday = String(rawWeekday || '').trim().toLowerCase();
  if (!WEEKDAY_SET.has(weekday)) {
    return { error: 'Choose a day of the week (Monday to Sunday)' };
  }

  const rawStartTime = src.start_time !== undefined ? src.start_time : existing?.start_time;
  const rawEndTime = src.end_time !== undefined ? src.end_time : existing?.end_time;
  const startTime = String(rawStartTime || '').trim();
  const endTime = String(rawEndTime || '').trim();
  if (!isTimeHHMM(startTime)) return { error: 'Enter a start time in HH:MM format' };
  if (!isTimeHHMM(endTime)) return { error: 'Enter an end time in HH:MM format' };
  if (endTime <= startTime) return { error: 'End time must be after start time' };

  const rawPlaces = src.places !== undefined
    ? src.places
    : (src.max_volunteers !== undefined ? src.max_volunteers : existing?.max_volunteers);
  const places = Number(rawPlaces);
  if (!Number.isInteger(places) || places < 1 || places > MAX_PLACES) {
    return { error: `Places must be a whole number between 1 and ${MAX_PLACES}` };
  }

  const rawStartDate = src.start_date !== undefined ? src.start_date : existing?.start_date;
  const startDate = String(rawStartDate || '').trim().slice(0, 10);
  if (!isIsoDate(startDate)) return { error: 'Enter a valid start date' };

  let endDate = existing?.end_date ? String(existing.end_date).slice(0, 10) : null;
  if (Object.prototype.hasOwnProperty.call(src, 'end_date')) {
    const rawEnd = src.end_date == null ? '' : String(src.end_date).trim();
    if (!rawEnd) {
      endDate = null;
    } else {
      const candidate = rawEnd.slice(0, 10);
      if (!isIsoDate(candidate)) return { error: 'Enter a valid end date, or leave it blank' };
      endDate = candidate;
    }
  }
  if (endDate && endDate < startDate) {
    return { error: 'End date must be on or after the start date' };
  }

  const location = src.location !== undefined
    ? trimNullable(src.location, 255)
    : (existing?.location ?? null);
  if (location && location.tooLong) return { error: 'Keep the location under 255 characters' };

  const description = src.description !== undefined
    ? trimNullable(src.description, 4000)
    : (existing?.description ?? null);
  if (description && description.tooLong) return { error: 'Keep the description under 4000 characters' };

  const requirements = src.requirements !== undefined
    ? trimNullable(src.requirements, 2000)
    : (existing?.requirements ?? null);
  if (requirements && requirements.tooLong) return { error: 'Keep requirements under 2000 characters' };

  const rawCutoff = src.cancellation_cutoff_hours !== undefined
    ? src.cancellation_cutoff_hours
    : (existing?.cancellation_cutoff_hours ?? DEFAULT_CUTOFF_HOURS);
  const cutoff = rawCutoff === '' || rawCutoff == null ? DEFAULT_CUTOFF_HOURS : Number(rawCutoff);
  if (!Number.isInteger(cutoff) || cutoff < 0 || cutoff > MAX_CUTOFF_HOURS) {
    return { error: `Cancellation cutoff must be between 0 and ${MAX_CUTOFF_HOURS} hours` };
  }

  const active = parseBoolFlag(
    src.active,
    existing ? (Number(existing.active) ? 1 : 0) : 1
  );
  if (active === null) return { error: 'Active must be true or false' };

  return {
    value: {
      title,
      description,
      requirements,
      location,
      weekday,
      start_time: startTime,
      end_time: endTime,
      max_volunteers: places,
      start_date: startDate,
      end_date: endDate,
      cancellation_cutoff_hours: cutoff,
      active,
    },
  };
}

/**
 * Compute every future occurrence date for a weekly pattern within the next
 * `horizonWeeks` weeks (default 8 weeks = 56 days), skipping shelter closure
 * dates.
 *
 * Returns { dates, skippedClosures, windowStart, windowEnd }.
 */
function computeOccurrenceDates(
  pattern,
  { today, nowTime = null, closures = [], horizonWeeks = HORIZON_WEEKS } = {}
) {
  const safeHorizonWeeks = Number.isInteger(horizonWeeks) && horizonWeeks > 0 ? horizonWeeks : HORIZON_WEEKS;
  const horizonEnd = addDays(today, safeHorizonWeeks * 7);

  if (!pattern || !Number(pattern.active) || pattern.archived_at) {
    return {
      dates: [],
      skippedClosures: [],
      windowStart: today,
      windowEnd: horizonEnd,
    };
  }

  const startDate = String(pattern.start_date || '').slice(0, 10);
  const endDate = pattern.end_date ? String(pattern.end_date).slice(0, 10) : null;
  if (!isIsoDate(startDate) || !WEEKDAY_SET.has(pattern.weekday)) {
    return {
      dates: [],
      skippedClosures: [],
      windowStart: today,
      windowEnd: horizonEnd,
    };
  }

  const windowStart = startDate > today ? startDate : today;
  const windowEnd = endDate && endDate < horizonEnd ? endDate : horizonEnd;

  if (windowStart > windowEnd) {
    return {
      dates: [],
      skippedClosures: [],
      windowStart,
      windowEnd,
    };
  }

  const targetIdx = JS_DAY_TO_WEEKDAY.indexOf(pattern.weekday);
  const startIdx = JS_DAY_TO_WEEKDAY.indexOf(weekdayOf(windowStart));
  const delta = (targetIdx - startIdx + 7) % 7;
  let cursor = addDays(windowStart, delta);

  const dates = [];
  const skippedClosures = [];

  while (cursor <= windowEnd) {
    // Do not create a shift whose start time has already passed today.
    if (cursor === today && nowTime && String(pattern.start_time || '') <= String(nowTime)) {
      cursor = addDays(cursor, 7);
      continue;
    }

    const hit = closureOn(closures, cursor);
    if (hit) {
      skippedClosures.push({
        date: cursor,
        reason: hit.reason,
      });
    } else {
      dates.push(cursor);
    }

    cursor = addDays(cursor, 7);
  }

  return {
    dates,
    skippedClosures,
    windowStart,
    windowEnd,
  };
}

module.exports = {
  WEEKDAYS,
  WEEKDAY_LABELS,
  HORIZON_WEEKS,
  HORIZON_DAYS,
  MAX_PLACES,
  DEFAULT_CUTOFF_HOURS,
  MAX_CUTOFF_HOURS,
  isTimeHHMM,
  addDays,
  weekdayOf,
  buildShiftTimestamps,
  parsePatternInput,
  computeOccurrenceDates,
};
