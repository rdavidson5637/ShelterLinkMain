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
 * No names or contact details appear. Tenancy is enforced by row-level
 * security through the shelter-bound pool, so a staff member only ever sees
 * their own shelter's hours.
 */

const { pool } = require('../config/database');
const { convertToCSV } = require('../utils/csvExport');
const { todayIso } = require('../utils/shelterTime');

const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;
const NO_AREA = 'No area set';
const NO_SHIFT = 'Not linked to a shift';
const ALL_TEAMS = 'All teams';
const MAX_TEAM_LENGTH = 80;

const COLUMNS = ['Team', 'Hours', 'Volunteers', 'Shifts', 'Check-in hours'];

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
function buildReport(range, rows = [], pending = {}) {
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

  return {
    month: range.month,
    startDate: range.startDate,
    endDate: range.endDate,
    teams: teamRows,
    totals,
    pending: {
      hours: fromCents(toCents(pending.hours)),
      records: Number(pending.records) || 0,
    },
    table: reportTable(teamRows, totals),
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

  return buildReport(range, rows, pendingRows[0] || {});
}

function reportToCsv(report) {
  const { columns, rows, total } = report.table;
  const records = [...rows, total].map((values) =>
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

module.exports = {
  COLUMNS,
  NO_AREA,
  NO_SHIFT,
  ALL_TEAMS,
  parseMonth,
  teamOf,
  buildReport,
  fetchHoursReport,
  reportToCsv,
  getHoursReport,
  getHoursReportCsv,
};
