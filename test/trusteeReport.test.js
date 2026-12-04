'use strict';

// SL-NEXT-24: the hours report as a trustee page. New starters, no-shows, a
// plain-words summary built only from the data, and a figures CSV.
//
// The demo-shift test reads database/demo-seed.pg.sql itself (shifts,
// bookings and hours, with their day offsets), applies the report's
// definitions to those rows for a fixed "today", and checks the totals the
// report produces. If the seed changes, the test follows it.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const mock = require('./helpers/mockDb');
const ctrl = require('../controllers/hoursReportController');
const { runWithShelter } = require('../utils/shelterContext');

const ROOT = path.join(__dirname, '..');
const SEED = fs.readFileSync(path.join(ROOT, 'database/demo-seed.pg.sql'), 'utf8');

function makeRes() {
  const res = { statusCode: 200, body: undefined, headers: {} };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  res.send = (b) => { res.body = b; return res; };
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v; };
  return res;
}

function parseCsv(text) {
  // Quoted fields only ever hold commas and doubled quotes here; no newlines.
  return text.split('\n').map((line) => {
    const out = [];
    const re = /("(?:[^"]|"")*"|[^,]*)(,|$)/g;
    let m;
    while ((m = re.exec(line)) && m[0] !== '') {
      let v = m[1];
      if (v.startsWith('"')) v = v.slice(1, -1).replace(/""/g, '"');
      out.push(v);
      if (m[2] === '') break;
    }
    return out;
  });
}

// ---------------------------------------------------------------------------
// The demo seed, read from the SQL file
// ---------------------------------------------------------------------------

function block(startMarker, endMarker) {
  const start = SEED.indexOf(startMarker);
  const end = SEED.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `seed block ${startMarker}`);
  return SEED.slice(start, end);
}

function addDays(iso, days) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function seedShifts(today) {
  const sql = block('INSERT INTO opportunities', 'INSERT INTO opportunity_qualifications');
  const re = /\((\d+), 1, '[^']*',\s*'[^']*',\s*'[^']*',\s*'([^']*)',\s*\(\(?CURRENT_DATE(?: \+ INTERVAL '(-?\d+) days?'\))? \+ TIME '(\d\d:\d\d):00'\)/g;
  const shifts = new Map();
  let m;
  while ((m = re.exec(sql))) {
    shifts.set(Number(m[1]), {
      location: m[2],
      start: `${addDays(today, Number(m[3] || 0))} ${m[4]}`,
    });
  }
  return shifts;
}

function seedApplications() {
  const sql = block('INSERT INTO applications', 'INSERT INTO volunteer_hours');
  const re = /\((\d+),\s+1, (\d+), (\d+),\s+'(\w+)'/g;
  const apps = [];
  let m;
  while ((m = re.exec(sql))) {
    // The seed sets no no_show column, so every place defaults to 0.
    apps.push({ user_id: Number(m[2]), opportunity_id: Number(m[3]), status: m[4], no_show: 0 });
  }
  return apps;
}

function seedHours(today) {
  const sql = block('INSERT INTO volunteer_hours', 'INSERT INTO volunteer_tags');
  const re = /\(1, (\d+), (NULL|\d+), CURRENT_DATE \+ INTERVAL '(-?\d+) days?',\s+([\d.]+), (\d)/g;
  const rows = [];
  let m;
  while ((m = re.exec(sql))) {
    rows.push({
      user_id: Number(m[1]),
      opportunity_id: m[2] === 'NULL' ? null : Number(m[2]),
      date: addDays(today, Number(m[3])),
      hours: m[4],
      approved: Number(m[5]),
      // The seed sets no verified_by_checkin column, so it defaults to 0.
      verified_by_checkin: 0,
    });
  }
  return rows;
}

/**
 * The four report queries, applied in JS to the seed rows. Same definitions
 * as the SQL in controllers/hoursReportController.js.
 */
function demoQueryResults(range, today, nowTime) {
  const shifts = seedShifts(today);
  const hours = seedHours(today);
  const apps = seedApplications();
  const inMonth = (date) => date >= range.startDate && date <= range.endDate;
  const now = `${today} ${nowTime}`;

  const approved = hours
    .filter((h) => h.approved === 1 && inMonth(h.date))
    .map((h) => ({ ...h, location: h.opportunity_id == null ? null : shifts.get(h.opportunity_id).location }));

  const waiting = hours.filter((h) => h.approved === 0 && inMonth(h.date));
  const pending = {
    hours: waiting.reduce((sum, h) => sum + Number(h.hours), 0),
    records: waiting.length,
  };

  const firsts = new Map();
  for (const h of hours.filter((r) => r.approved === 1)) {
    if (!firsts.has(h.user_id) || h.date < firsts.get(h.user_id)) firsts.set(h.user_id, h.date);
  }
  const starters = { volunteers: [...firsts.values()].filter(inMonth).length };

  const held = apps.filter((a) => {
    const shift = shifts.get(a.opportunity_id);
    return ['accepted', 'approved'].includes(a.status)
      && inMonth(shift.start.slice(0, 10))
      && shift.start <= now;
  });
  const attendance = { places: held.length, no_shows: held.filter((a) => a.no_show === 1).length };

  return { approved, pending, starters, attendance, shifts, hours, apps };
}

// "Today" is 28 December 2026 at 08:00, before the day's first shift. Every
// seeded hours row (-8 to -25 days) and both past shifts (-8, -12 days) fall
// in December; the 12 upcoming shifts have not started.
const TODAY = '2026-12-28';
const NOW_TIME = '08:00';
const DEC = { month: '2026-12', startDate: '2026-12-01', endDate: '2026-12-31' };

test('the seed parser finds every demo shift, booking and hours row', () => {
  const { shifts, hours, apps } = demoQueryResults(DEC, TODAY, NOW_TIME);
  assert.equal(shifts.size, 14);
  assert.equal(apps.length, 27);
  assert.equal(hours.length, 7);
  assert.equal(shifts.get(13).location, 'Main Kennels, Crosskennan Demo Shelter');
  assert.equal(shifts.get(13).start, '2026-12-20 09:00');
  assert.equal(shifts.get(14).start, '2026-12-16 13:00');
});

test('the report totals correctly against the demo shifts', () => {
  const q = demoQueryResults(DEC, TODAY, NOW_TIME);
  const report = ctrl.buildReport(DEC, q.approved, q.pending, {
    starters: q.starters,
    attendance: q.attendance,
  });

  // Seed hours: 3 + 6 + 3 + 3 + 4 + 3 + 3 = 25, from volunteers 2..7.
  assert.deepEqual(report.totals, {
    team: ctrl.ALL_TEAMS,
    hours: 25,
    volunteers: 6,
    shifts: 2,
    checkinHours: 0,
  });
  // Shift 13 (Main Kennels): users 2 and 3, 3h each. Shift 14 (Cattery
  // Block): users 4 and 6, 3h each. Hand-logged: users 2 (6h), 5 (4h), 7 (3h).
  assert.deepEqual(report.teams, [
    { team: ctrl.NO_SHIFT, hours: 13, volunteers: 3, shifts: 0, checkinHours: 0 },
    { team: 'Cattery Block', hours: 6, volunteers: 2, shifts: 1, checkinHours: 0 },
    { team: 'Main Kennels', hours: 6, volunteers: 2, shifts: 1, checkinHours: 0 },
  ]);
  // Every demo volunteer's first approved hours are in December.
  assert.deepEqual(report.starters, { volunteers: 6 });
  // Four booked places on the two past shifts; nobody marked as a no-show.
  assert.deepEqual(report.noShows, { noShows: 0, places: 4 });
  assert.deepEqual(report.pending, { hours: 0, records: 0 });

  // The team rows add up to the All teams row.
  const teamSum = report.teams.reduce((sum, t) => sum + Math.round(t.hours * 100), 0) / 100;
  assert.equal(teamSum, report.totals.hours);

  assert.equal(
    report.summary,
    'In December 2026, 6 volunteers gave 25 hours of approved volunteer time across 2 shifts. ' +
    'By team: Not linked to a shift 13 hours; Cattery Block 6 hours; Main Kennels 6 hours. ' +
    '6 new volunteers gave their first approved hours in December 2026. ' +
    'Of 4 booked places on shifts held in December 2026, 0 were marked as a no-show.'
  );
});

test('a month with no demo activity reports zeros and says there is no data', () => {
  const NOV = { month: '2026-11', startDate: '2026-11-01', endDate: '2026-11-30' };
  const q = demoQueryResults(NOV, TODAY, NOW_TIME);
  const report = ctrl.buildReport(NOV, q.approved, q.pending, {
    starters: q.starters,
    attendance: q.attendance,
  });
  assert.equal(report.totals.hours, 0);
  assert.deepEqual(report.starters, { volunteers: 0 });
  assert.deepEqual(report.noShows, { noShows: 0, places: 0 });
  assert.equal(
    report.summary,
    'No approved volunteer hours were recorded for November 2026. ' +
    'No new volunteers gave their first approved hours in November 2026. ' +
    'No booked places were recorded on shifts held in November 2026.'
  );
});

// ---------------------------------------------------------------------------
// Summary: built from the figures, nothing invented
// ---------------------------------------------------------------------------

const MONTH = { month: '2026-11', startDate: '2026-11-01', endDate: '2026-11-30' };
const ROWS = [
  { user_id: 1, opportunity_id: 10, hours: '3.00', verified_by_checkin: 1, location: 'Main Kennels, Demo' },
  { user_id: 2, opportunity_id: 10, hours: '2.75', verified_by_checkin: 1, location: 'Main Kennels, Demo' },
  { user_id: 3, opportunity_id: 11, hours: '1.50', verified_by_checkin: 0, location: 'Cattery Block, Demo' },
];

function numbersIn(text) {
  return (text.match(/\d+(?:\.\d+)?/g) || []).map(Number);
}

test('every number in the summary is a figure on the page', () => {
  const report = ctrl.buildReport(MONTH, ROWS, { hours: '1.25', records: '1' }, {
    starters: { volunteers: '1' },
    attendance: { places: '7', no_shows: '2' },
  });
  const allowed = new Set([
    2026,
    ...report.figures.rows.map(([, v]) => Number(v)).filter(Number.isFinite),
    ...report.teams.map((t) => t.hours),
  ]);
  for (const n of numbersIn(report.summary)) {
    assert.ok(allowed.has(n), `summary number ${n} is not a report figure: ${report.summary}`);
  }
  assert.match(report.summary, /3 volunteers gave 7\.25 hours of approved volunteer time across 2 shifts\./);
  assert.match(report.summary, /By team: Main Kennels 5\.75 hours; Cattery Block 1\.5 hours\./);
  assert.match(report.summary, /1 new volunteer gave their first approved hours in November 2026\./);
  assert.match(report.summary, /Of 7 booked places on shifts held in November 2026, 2 were marked as a no-show\./);
  assert.match(report.summary, /A further 1\.25 hours from 1 hand-logged entry are waiting for staff approval/);
});

test('summary grammar holds for single figures', () => {
  const report = ctrl.buildReport(MONTH, [ROWS[0]], { hours: '1', records: '1' }, {
    starters: { volunteers: 0 },
    attendance: { places: 1, no_shows: 1 },
  });
  assert.match(report.summary, /1 volunteer gave 3 hours of approved volunteer time across 1 shift\./);
  assert.match(report.summary, /No new volunteers gave their first approved hours in November 2026\./);
  assert.match(report.summary, /Of 1 booked place on shifts held in November 2026, 1 was marked as a no-show\./);
  assert.match(report.summary, /A further 1 hour from 1 hand-logged entry is waiting/);
});

test('missing or junk counts from the database become 0, never a guess', () => {
  const report = ctrl.buildReport(MONTH, [], {}, {
    starters: { volunteers: null },
    attendance: { places: 'x', no_shows: -3 },
  });
  assert.deepEqual(report.starters, { volunteers: 0 });
  assert.deepEqual(report.noShows, { noShows: 0, places: 0 });
  const noExtra = ctrl.buildReport(MONTH, [], {});
  assert.deepEqual(noExtra.starters, { volunteers: 0 });
  assert.deepEqual(noExtra.noShows, { noShows: 0, places: 0 });
});

test('the figures table lists the trustee measures in page order', () => {
  const report = ctrl.buildReport(MONTH, ROWS, {}, {
    starters: { volunteers: 1 },
    attendance: { places: 7, no_shows: 2 },
  });
  assert.deepEqual(report.figures.columns, ctrl.FIGURE_COLUMNS);
  assert.deepEqual(report.figures.rows, [
    ['Month', '2026-11'],
    ['Approved hours', 7.25],
    ['Volunteers who gave time', 3],
    ['Shifts with hours', 2],
    ['Hours from check-in', 5.75],
    ['New starters', 1],
    ['Booked places on shifts held', 7],
    ['No-shows', 2],
    ['Hours waiting for approval', 0],
  ]);
  // The SL-NEXT-17 team table is unchanged.
  assert.deepEqual(report.table.columns, ctrl.COLUMNS);
  assert.deepEqual(report.table.total, [ctrl.ALL_TEAMS, 7.25, 3, 2, 5.75]);
});

// ---------------------------------------------------------------------------
// Figures CSV
// ---------------------------------------------------------------------------

function withDemoDb() {
  const q = demoQueryResults(DEC, TODAY, NOW_TIME);
  mock.resetCalls();
  mock.setHandler(async (sql) => {
    if (/approved = 1/.test(sql) && /FROM volunteer_hours vh/.test(sql)) return [q.approved];
    if (/approved = 0/.test(sql)) return [[{ hours: q.pending.hours, records: q.pending.records }]];
    if (/first_date/.test(sql)) return [[{ volunteers: String(q.starters.volunteers) }]];
    if (/no_show/.test(sql)) return [[{ places: String(q.attendance.places), no_shows: String(q.attendance.no_shows) }]];
    return [[]];
  });
}

test('figures CSV holds the page figures and the summary, and opens cleanly', async () => {
  withDemoDb();
  const jsonRes = makeRes();
  await runWithShelter(1, () => ctrl.getHoursReport({ query: { month: '2026-12' } }, jsonRes));
  const csvRes = makeRes();
  await runWithShelter(1, () => ctrl.getHoursFiguresCsv({ query: { month: '2026-12' } }, csvRes));

  assert.equal(csvRes.statusCode, 200);
  assert.match(csvRes.headers['content-type'], /text\/csv/);
  assert.equal(csvRes.headers['content-disposition'], 'attachment; filename="trustee-figures-2026-12.csv"');

  const { columns, rows } = jsonRes.body.figures;
  const expected = [columns, ...rows, ['Summary', jsonRes.body.summary]].map((r) => r.map(String));
  const parsed = parseCsv(csvRes.body);
  assert.deepEqual(parsed, expected);
  assert.deepEqual(parsed[2], ['Approved hours', '25']);
  // No cell starts with a character a spreadsheet would run as a formula.
  for (const cell of parsed.flat()) assert.doesNotMatch(cell, /^[=+\-@\t\r]/, cell);
});

test('figures CSV neutralises a team name that looks like a formula', () => {
  const report = ctrl.buildReport(
    MONTH,
    [{ user_id: 1, opportunity_id: 2, hours: 3, verified_by_checkin: 1, location: '=HYPERLINK("x"), Main' }],
    {}
  );
  // The formula-like team appears inside the summary sentence, never at the
  // start of a cell; the team CSV escapes it as before.
  const figures = ctrl.figuresToCsv(report);
  for (const cell of parseCsv(figures).flat()) assert.doesNotMatch(cell, /^[=+\-@\t\r]/, cell);
  assert.match(ctrl.reportToCsv(report), /'=HYPERLINK/);
});

test('figures CSV refuses a bad month', async () => {
  const res = makeRes();
  await ctrl.getHoursFiguresCsv({ query: { month: '2026-1' } }, res);
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error, /YYYY-MM/);
});

test('figures CSV route is staff-only and validates the month', () => {
  const src = fs.readFileSync(path.join(ROOT, 'routes/admin.js'), 'utf8');
  assert.match(
    src,
    /router\.get\('\/reports\/hours-figures\.csv', isAuthenticated, staffOrAdmin, validateQuery\(queries\.hoursReport\), getHoursFiguresCsv\)/
  );
});

test('the page shows figures and summary from the API without its own arithmetic', () => {
  const html = fs.readFileSync(path.join(ROOT, 'frontend/pages/admin/hours-report.html'), 'utf8');
  const js = fs.readFileSync(path.join(ROOT, 'frontend/js/admin/hours-report.js'), 'utf8');
  assert.match(html, /<dl class="hours-report-figures" id="hoursFigures"><\/dl>/);
  assert.match(html, /Summary for a funder report/);
  assert.match(html, /id="hoursFiguresCsvLink"/);
  assert.match(html, /<h3>Hours by team<\/h3>/);
  assert.match(js, /summaryEl\.textContent = report\.summary/);
  assert.match(js, /renderFigures\(report\.figures\)/);
  assert.match(js, /navigator\.clipboard\.writeText/);
  assert.doesNotMatch(js, /innerHTML/);
  // Figures are printed as given: no sums or averages in the page script.
  assert.doesNotMatch(js, /\.reduce\(|Math\.round|toFixed/);
});
