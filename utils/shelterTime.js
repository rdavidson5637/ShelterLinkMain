'use strict';

/**
 * The shelter's own local timezone (IANA name). Hosts usually run in UTC.
 */
const TIMEZONE = process.env.SHELTER_TIMEZONE || 'Europe/London';

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

let dateFormatter = null;
function getDateFormatter() {
  if (!dateFormatter) {
    dateFormatter = new Intl.DateTimeFormat('en-CA', { timeZone: TIMEZONE });
  }
  return dateFormatter;
}

let partsFormatter = null;
function getPartsFormatter() {
  if (!partsFormatter) {
    partsFormatter = new Intl.DateTimeFormat('en-GB', {
      timeZone: TIMEZONE,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  }
  return partsFormatter;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function partsMap(now) {
  const parts = getPartsFormatter().formatToParts(now);
  const map = {};
  for (const part of parts) {
    if (part.type !== 'literal') map[part.type] = part.value;
  }
  return map;
}

/** 'YYYY-MM-DD' for "today" in the shelter's timezone, not the server's. */
function todayIso(now = new Date()) {
  return getDateFormatter().format(now);
}

/** 'YYYY-MM-DD HH:mm:ss' wall-clock time in TIMEZONE. */
function nowLocalSql(now = new Date()) {
  const p = partsMap(now);
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}

function splitNaive(value) {
  const raw = String(value).trim();
  const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/);
  if (!m) return null;
  return {
    year: Number(m[1]),
    month: Number(m[2]),
    day: Number(m[3]),
    hour: m[4] != null ? Number(m[4]) : null,
    minute: m[5] != null ? Number(m[5]) : null,
    second: m[6] != null ? Number(m[6]) : 0,
  };
}

/** 'YYYY-MM-DD' for a shift timestamp. Strings keep their wall-clock date. */
function calendarDay(value) {
  if (value == null || value === '') return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    const p = partsMap(value);
    return `${p.year}-${p.month}-${p.day}`;
  }
  const parts = splitNaive(value);
  if (!parts) return null;
  return `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}`;
}

function formatShelterDate(value) {
  if (value == null || value === '') return 'TBA';
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return 'TBA';
    const p = partsMap(value);
    const year = Number(p.year);
    const month = Number(p.month);
    const day = Number(p.day);
    const weekday = DAY_NAMES[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
    return `${weekday} ${day} ${MONTH_NAMES[month - 1]} ${year}`;
  }
  const parts = splitNaive(value);
  if (!parts) return 'TBA';
  const utc = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
  const weekday = DAY_NAMES[utc.getUTCDay()];
  return `${weekday} ${parts.day} ${MONTH_NAMES[parts.month - 1]} ${parts.year}`;
}

function formatShelterTime(value) {
  if (value == null || value === '') return '';
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return '';
    const p = partsMap(value);
    return `${p.hour}:${p.minute}`;
  }
  const parts = splitNaive(value);
  if (!parts || parts.hour == null) return '';
  return `${pad2(parts.hour)}:${pad2(parts.minute)}`;
}

/** How far TIMEZONE is ahead of UTC at one instant, in milliseconds. */
function offsetMs(instantMs) {
  const p = partsMap(new Date(instantMs));
  const wallAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return wallAsUtc - Math.floor(instantMs / 1000) * 1000;
}

/**
 * The real moment a stored shift time means.
 *
 * Shift times are saved as the shelter's wall clock with no zone
 * ('2027-07-10 09:00:00'). `new Date()` reads that in the server's zone, and
 * the server runs in UTC, so in British Summer Time it lands an hour late.
 * Compare shift times with "now" through this instead.
 *
 * Text that carries a zone, and Date objects, are already exact. Not for
 * columns the server stamps itself (checked_in_at and similar): those are UTC.
 */
function shiftInstant(value) {
  if (value == null || value === '') return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  const raw = String(value).trim();
  const parts = splitNaive(raw);
  if (!parts || /T.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw)) {
    const exact = new Date(raw);
    return Number.isNaN(exact.getTime()) ? null : exact;
  }
  const wallAsUtc = Date.UTC(
    parts.year, parts.month - 1, parts.day, parts.hour || 0, parts.minute || 0, parts.second
  );
  if (Number.isNaN(wallAsUtc)) return null;
  // The second pass settles times close to a clock change.
  const guess = wallAsUtc - offsetMs(wallAsUtc);
  return new Date(wallAsUtc - offsetMs(guess));
}

/**
 * Whether check-in is open: from one hour before the shift until the end of
 * that day at the shelter. wholeDay opens it from the start of the day.
 */
function isCheckInOpen(shiftStart, now = new Date(), { wholeDay = false } = {}) {
  const start = shiftInstant(shiftStart);
  if (!start) return false;
  if (todayIso(now) !== todayIso(start)) {
    // A shift just after midnight opens late the evening before.
    return !wholeDay && now < start && start.getTime() - now.getTime() <= 60 * 60 * 1000;
  }
  return wholeDay || now.getTime() >= start.getTime() - 60 * 60 * 1000;
}

if (!/^[A-Za-z0-9_+\-/]+$/.test(TIMEZONE)) {
  throw new Error('SHELTER_TIMEZONE is not a valid timezone name');
}
/** SQL for "now" on the shelter's clock, to compare with stored shift times. */
const SHELTER_NOW_SQL = `(CURRENT_TIMESTAMP AT TIME ZONE '${TIMEZONE}')`;

module.exports = {
  shiftInstant,
  isCheckInOpen,
  SHELTER_NOW_SQL,
  TIMEZONE,
  todayIso,
  calendarDay,
  nowLocalSql,
  formatShelterDate,
  formatShelterTime,
};
