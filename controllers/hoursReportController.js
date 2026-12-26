'use strict';

/**
 * Hours this month by team (SL-NEXT-17).
 *
 * One page for trustees and funders: approved volunteer hours for one
 * calendar month, one row per team, plus an "All teams" total. The CSV export
 * is built from exactly the same table rows the page shows.
 *
 * ShelterLink has no separate team table. A shift's team is its area: the
 * part of the shift location before the first comma ("Main Kennels, Crosskennan
 * Demo Shelter" is the Main Kennels team). Hours logged by hand without a
 * shift sit under "Not linked to a shift".
 *
 * Only approved hours count. Check-out approves its own hours automatically
 * (utils/checkinHours.js); hand-logged hours still waiting for approval are
 * reported separately and left out of the totals.
 *
 * SL-NEXT-24 makes this the trustee page. Alongside the team table it shows:
 *   - new starters: volunteers whose first approved hours at this shelter are
 *     dated in the month;
 *   - no-shows: booked places marked no-show by staff on shifts that started
 *     in the month, out of the booked places on shifts that have started;
 *   - a plain-words summary built only from those figures, for pasting into a
 *     funder report. Where there is no data it says so rather than guessing.
 * A second CSV ("figures") holds the same measures as the page's figures list.
 *
 * No names or contact details appear. Tenancy is enforced by row-level
 * security through the shelter-bound pool, so a staff member only ever sees
 * their own shelter's hours.
 */

const { pool } = require('../config/database');
const { convertToCSV } = require('../utils/csvExport');
const { todayIso, SHELTER_NOW_SQL } = require('../utils/shelterTime');

const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;
const NO_AREA = 'No area set';
const NO_SHIFT = 'Not linked to a shift';
const ALL_TEAMS = 'All teams';
const MAX_TEAM_LENGTH = 80;

const COLUMNS = ['Team', 'Hours', 'Volunteers', 'Shifts', 'Check-in hours'];
const FIGURE_COLUMNS = ['Measure', 'Value'];

function pad(n) {
  return String(n).padStart(2, '0');
}

/**
 * Validate ?month=YYYY-MM. Missing means this month in shelter time.
 * Returns { month, startDate, endDate } or { error }.
 */
function parseMonth(value, today = todayIso()) {
  const month = value == null || value === '' ? String(today).slice(0, 7) : String(value);
  const match = MONTH_RE.exec(month);
  if (!match) return { error: 'Choose a month in YYYY-MM format.' };
  const year = Number(match[1]);
  const mon = Number(match[2]);
  if (year < 2000 || year > 2100) return { error: 'Choose a month between 2000 and 2100.' };
  const lastDay = new Date(Date.UTC(year, mon, 0)).getUTCDate();
  return {
    month,
    startDate: `${year}-${pad(mon)}-01`,
    endDate: `${year}-${pad(mon)}-${pad(lastDay)}`,
  };
}

/** The team a shift belongs to, from its location. */
function teamOf(opportunityId, location) {
  if (opportunityId == null) return NO_SHIFT;
  const area = String(location || '').split(',')[0].replace(/\s+/g, ' ').trim();
  if (!area) return NO_AREA;
  return area.length > MAX_TEAM_LENGTH ? `${area.slice(0, MAX_TEAM_LENGTH - 1)}…` : area;
}

/** Hours to hundredths, summed as integers so totals do not drift. */
function toCents(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

function fromCents(cents) {
  return cents / 100;
}

function emptyBucket(team) {
  return { team, cents: 0, checkinCents: 0, volunteers: new Set(), shifts: new Set() };
}

function addRow(bucket, row) {
  const cents = toCents(row.hours);
  bucket.cents += cents;
  if (Number(row.verified_by_checkin) === 1) bucket.checkinCents += cents;
  if (row.user_id != null) bucket.volunteers.add(Number(row.user_id));
  if (row.opportunity_id != null) bucket.shifts.add(Number(row.opportunity_id));
}

function bucketOut(bucket) {
  return {
    team: bucket.team,
    hours: fromCents(bucket.cents),
    volunteers: bucket.volunteers.size,
    shifts: bucket.shifts.size,
    checkinHours: fromCents(bucket.checkinCents),
  };
}

/**
 * Group approved hour rows into teams. Teams are ordered by hours, most
 * first, then by name. The total counts each volunteer and shift once even
 * when they appear in more than one team.
 */
function buildReport(range, rows = [], pending = {}, extra = {}) {
  const teams = new Map();
  const total = emptyBucket(ALL_TEAMS);
  for (const row of rows) {
    const team = teamOf(row.opportunity_id, row.location);
    if (!teams.has(team)) teams.set(team, emptyBucket(team));
    addRow(teams.get(team), row);
    addRow(total, row);
  }

  const teamRows = [...teams.values()]
    .map(bucketOut)
    .sort((a, b) => b.hours - a.hours || a.team.localeCompare(b.team, 'en-GB'));
  const totals = bucketOut(total);
  const pendingOut = {
    hours: fromCents(toCents(pending.hours)),
    records: Number(pending.records) || 0,
  };
  const starters = { volunteers: count(extra.starters?.volunteers) };
  const noShows = {
    noShows: count(extra.attendance?.no_shows),
    places: count(extra.attendance?.places),
  };

  const report = {
    month: range.month,
    startDate: range.startDate,
    endDate: range.endDate,
    teams: teamRows,
    totals,
    pending: pendingOut,
    starters,
    noShows,
    table: reportTable(teamRows, totals),
  };
  report.summary = buildSummary(report);
  report.figures = figuresTable(report);
  return report;
}

function count(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
}

/** "November 2026" from "2026-11". */
function monthLabel(month) {
  const [y, m] = String(month).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('en-GB', {
    month: 'long', year: 'numeric', timeZone: 'UTC',
  });
}

function plural(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}

/** Hours as written in a sentence: 10.55, 2, 1.8 (never rounded further). */
function hoursText(hours) {
  return plural(Number(hours), 'hour', 'hours');
}

/**
 * Plain-words summary for a funder report. Every number in it is a field of
 * the report; nothing is estimated, averaged or projected.
 */
function buildSummary(report) {
  const label = monthLabel(report.month);
  const { totals, teams, starters, noShows, pending } = report;
  const lines = [];

  if (totals.hours > 0) {
    lines.push(
      `In ${label}, ${plural(totals.volunteers, 'volunteer', 'volunteers')} gave ${hoursText(totals.hours)} ` +
      `of approved volunteer time across ${plural(totals.shifts, 'shift', 'shifts')}.`
    );
    lines.push(`By team: ${teams.map((t) => `${t.team} ${hoursText(t.hours)}`).join('; ')}.`);
  } else {
    lines.push(`No approved volunteer hours were recorded for ${label}.`);
  }

  lines.push(
    starters.volunteers > 0
      ? `${plural(starters.volunteers, 'new volunteer', 'new volunteers')} gave their first approved hours in ${label}.`
      : `No new volunteers gave their first approved hours in ${label}.`
  );

  if (noShows.places > 0) {
    lines.push(
      `Of ${plural(noShows.places, 'booked place', 'booked places')} on shifts held in ${label}, ` +
      `${noShows.noShows} ${noShows.noShows === 1 ? 'was' : 'were'} marked as a no-show.`
    );
  } else {
    lines.push(`No booked places were recorded on shifts held in ${label}.`);
  }

  if (pending.records > 0) {
    lines.push(
      `A further ${hoursText(pending.hours)} from ${plural(pending.records, 'hand-logged entry', 'hand-logged entries')} ` +
      `${pending.hours === 1 ? 'is' : 'are'} waiting for staff approval and not counted above.`
    );
  }

  return lines.join(' ');
}

/** The trustee figures, in page order. Written to the figures CSV as-is. */
function figuresTable(report) {
  const { totals, starters, noShows, pending } = report;
  return {
    columns: FIGURE_COLUMNS.slice(),
    rows: [
      ['Month', report.month],
      ['Approved hours', totals.hours],
      ['Volunteers who gave time', totals.volunteers],
      ['Shifts with hours', totals.shifts],
      ['Hours from check-in', totals.checkinHours],
      ['New starters', starters.volunteers],
      ['Booked places on shifts held', noShows.places],
      ['No-shows', noShows.noShows],
      ['Hours waiting for approval', pending.hours],
    ],
  };
}

/** The rows shown on screen and written to the CSV, in order. */
function reportTable(teamRows, totals) {
  const line = (r) => [r.team, r.hours, r.volunteers, r.shifts, r.checkinHours];
  return {
    columns: COLUMNS.slice(),
    rows: teamRows.map(line),
    total: line(totals),
  };
}

async function fetchHoursReport(range) {
  const [rows] = await pool.execute(
    `
      SELECT
        vh.user_id,
        vh.opportunity_id,
        vh.hours,
        vh.verified_by_checkin,
        o.location
      FROM volunteer_hours vh
      LEFT JOIN opportunities o ON o.opportunity_id = vh.opportunity_id
      WHERE vh.approved = 1
        AND vh.date >= ?::date
        AND vh.date <= ?::date
    `,
    [range.startDate, range.endDate]
  );

  const [pendingRows] = await pool.execute(
    `
      SELECT COALESCE(SUM(hours), 0) AS hours, COUNT(*) AS records
      FROM volunteer_hours
      WHERE approved = 0
        AND date >= ?::date
        AND date <= ?::date
    `,
    [range.startDate, range.endDate]
  );

  // New starters: first approved hours at this shelter dated in the month.
  const [starterRows] = await pool.execute(
    `
      SELECT COUNT(*) AS volunteers
      FROM (
        SELECT user_id, MIN(date) AS first_date
        FROM volunteer_hours
        WHERE approved = 1
        GROUP BY user_id
      ) firsts
      WHERE firsts.first_date >= ?::date
        AND firsts.first_date <= ?::date
    `,
    [range.startDate, range.endDate]
  );

  // Booked places on shifts in the month that have already started, and how
  // many of those staff marked as a no-show.
  const [attendanceRows] = await pool.execute(
    `
      SELECT
        COUNT(*) AS places,
        COALESCE(SUM(CASE WHEN COALESCE(a.no_show, 0) = 1 THEN 1 ELSE 0 END), 0) AS no_shows
      FROM applications a
      JOIN opportunities o ON o.opportunity_id = a.opportunity_id
      WHERE a.status IN ('accepted', 'approved')
        AND o.start_date >= ?::date
        AND o.start_date < ?::date + INTERVAL '1 day'
        AND o.start_date <= ${SHELTER_NOW_SQL}
    `,
    [range.startDate, range.endDate]
  );

  return buildReport(range, rows, pendingRows[0] || {}, {
    starters: starterRows[0] || {},
    attendance: attendanceRows[0] || {},
  });
}

function reportToCsv(report) {
  const { columns, rows, total } = report.table;
  const records = [...rows, total].map((values) =>
    Object.fromEntries(columns.map((col, i) => [col, values[i]]))
  );
  return convertToCSV(records, columns);
}

function figuresToCsv(report) {
  const { columns, rows } = report.figures;
  const records = [...rows, ['Summary', report.summary]].map((values) =>
    Object.fromEntries(columns.map((col, i) => [col, values[i]]))
  );
  return convertToCSV(records, columns);
}

async function loadReport(req, res) {
  const range = parseMonth(req.query?.month);
  if (range.error) {
    res.status(400).json({ error: range.error });
    return null;
  }
  return fetchHoursReport(range);
}

async function getHoursReport(req, res) {
  try {
    const report = await loadReport(req, res);
    if (!report) return undefined;
    return res.status(200).json(report);
  } catch (error) {
    console.error('[HoursReport] getHoursReport error:', error.message);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function getHoursReportCsv(req, res) {
  try {
    const report = await loadReport(req, res);
    if (!report) return undefined;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="hours-by-team-${report.month}.csv"`);
    return res.status(200).send(reportToCsv(report));
  } catch (error) {
    console.error('[HoursReport] getHoursReportCsv error:', error.message);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function getHoursFiguresCsv(req, res) {
  try {
    const report = await loadReport(req, res);
    if (!report) return undefined;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="trustee-figures-${report.month}.csv"`);
    return res.status(200).send(figuresToCsv(report));
  } catch (error) {
    console.error('[HoursReport] getHoursFiguresCsv error:', error.message);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

module.exports = {
  COLUMNS,
  FIGURE_COLUMNS,
  NO_AREA,
  NO_SHIFT,
  ALL_TEAMS,
  parseMonth,
  teamOf,
  buildReport,
  fetchHoursReport,
  reportToCsv,
  figuresToCsv,
  buildSummary,
  getHoursReport,
  getHoursReportCsv,
  getHoursFiguresCsv,
};
