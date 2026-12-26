'use strict';

// SL-NEXT-17: check-out logs approved hours on its own, and the one-page
// "Hours by team" report with a CSV export that matches it.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const mock = require('./helpers/mockDb');
const ctrl = require('../controllers/hoursReportController');
const { checkoutDuration, recordCheckoutHours } = require('../utils/checkinHours');
const { runWithShelter, mentionsTenantTable } = require('../utils/shelterContext');
const { queries } = require('../validation/bodies');

const ROOT = path.join(__dirname, '..');

function makeRes() {
  const res = { statusCode: 200, body: undefined, headers: {} };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  res.send = (b) => { res.body = b; return res; };
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v; };
  return res;
}

const MONTH = { month: '2026-11', startDate: '2026-11-01', endDate: '2026-11-30' };

// Fictional rows only: ids and areas, no personal data.
const ROWS = [
  { user_id: 1, opportunity_id: 10, hours: '3.00', verified_by_checkin: 1, location: 'Main Kennels, Demo Shelter' },
  { user_id: 2, opportunity_id: 10, hours: '2.75', verified_by_checkin: 1, location: 'Main Kennels, Demo Shelter' },
  { user_id: 1, opportunity_id: 11, hours: '1.50', verified_by_checkin: 1, location: 'Cattery Block, Demo Shelter' },
  { user_id: 3, opportunity_id: 12, hours: '0.10', verified_by_checkin: 0, location: 'Cattery Block' },
  { user_id: 3, opportunity_id: 12, hours: '0.20', verified_by_checkin: 0, location: 'Cattery Block' },
  { user_id: 4, opportunity_id: null, hours: '2.00', verified_by_checkin: 0, location: null },
  { user_id: 5, opportunity_id: 13, hours: '1.00', verified_by_checkin: 1, location: '   ' },
];

function withRows(rows = ROWS, pending = { hours: '4.50', records: '2' }) {
  mock.resetCalls();
  mock.setHandler(async (sql) => {
    if (/approved = 1/.test(sql) && /FROM volunteer_hours vh/.test(sql)) return [rows];
    if (/approved = 0/.test(sql)) return [[pending]];
    if (/first_date/.test(sql)) return [[{ volunteers: '2' }]];
    if (/no_show/.test(sql)) return [[{ places: '9', no_shows: '1' }]];
    return [[]];
  });
}

// ---------------------------------------------------------------------------
// Automatic hours on check-out
// ---------------------------------------------------------------------------

test('checkoutDuration rounds check-in to check-out to the nearest quarter hour', () => {
  const d = checkoutDuration({
    checked_in_at: '2026-11-14 09:05:00',
    checked_out_at: '2026-11-14 11:15:00',
    opportunity_start_date: '2026-11-14 09:00:00',
  });
  assert.deepEqual(d, { hours: 2.25, date: '2026-11-14' });
});

test('checkoutDuration logs nothing for a zero-length or incomplete visit', () => {
  assert.equal(checkoutDuration({ checked_in_at: '2026-11-14 09:00:00', checked_out_at: '2026-11-14 09:05:00' }), null);
  assert.equal(checkoutDuration({ checked_in_at: '2026-11-14 09:00:00', checked_out_at: null }), null);
  assert.equal(checkoutDuration({ checked_in_at: 'nonsense', checked_out_at: '2026-11-14 10:00:00' }), null);
  assert.equal(checkoutDuration(null), null);
});

test('recordCheckoutHours saves approved, check-in-verified hours with no staff step', async () => {
  mock.resetCalls();
  mock.setHandler(async (sql, params) => {
    if (/INSERT INTO volunteer_hours/i.test(sql)) return [{ insertId: 55 }];
    if (/FROM volunteer_hours/i.test(sql)) {
      return [[{ record_id: 55, user_id: 9, opportunity_id: 7, hours: 3, approved: 1, verified_by_checkin: 1 }]];
    }
    return [[]];
  });

  const record = await recordCheckoutHours({
    user_id: 9,
    opportunity_id: 7,
    opportunity_start_date: '2026-11-20 10:00:00',
    checked_in_at: '2026-11-20 10:00:00',
    checked_out_at: '2026-11-20 13:00:00',
  });

  const insert = mock.calls.find((c) => /INSERT INTO volunteer_hours/i.test(c.sql));
  assert.ok(insert, 'hours row inserted');
  assert.match(insert.sql, /\(user_id, opportunity_id, date, hours, approved, verified_by_checkin\)/);
  assert.match(insert.sql, /VALUES \(\?, \?, \?, \?, 1, \?\)/);
  assert.deepEqual(insert.params, [9, 7, '2026-11-20', 3, 1]);
  assert.equal(record.approved, 1);
  assert.equal(record.verified_by_checkin, 1);
});

test('recordCheckoutHours does not write a row when there is nothing to log', async () => {
  mock.resetCalls();
  mock.setHandler(async () => [[]]);
  const record = await recordCheckoutHours({
    user_id: 9,
    opportunity_id: 7,
    checked_in_at: '2026-11-20 10:00:00',
    checked_out_at: '2026-11-20 10:01:00',
  });
  assert.equal(record, null);
  assert.equal(mock.calls.filter((c) => /INSERT/i.test(c.sql)).length, 0);
});

test('hand-logged hours still wait for staff approval', async () => {
  const VolunteerHours = require('../models/VolunteerHours');
  mock.resetCalls();
  mock.setHandler(async (sql) => {
    if (/INSERT INTO volunteer_hours/i.test(sql)) return [{ insertId: 3 }];
    return [[{ record_id: 3 }]];
  });
  await VolunteerHours.create(9, 7, '2026-11-20', 2);
  const insert = mock.calls.find((c) => /INSERT INTO volunteer_hours/i.test(c.sql));
  assert.match(insert.sql, /VALUES \(\?, \?, \?, \?, 0, \?\)/);
  assert.deepEqual(insert.params.slice(4), [0]);
});

test('every check-out path uses the shared automatic-hours helper', () => {
  for (const file of ['controllers/applicationController.js', 'controllers/kioskController.js']) {
    const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
    assert.match(src, /recordCheckoutHours\(/, file);
    assert.doesNotMatch(src, /VolunteerHours\.create\(/, `${file} should not create hours directly`);
  }
  // The poster QR path delegates to applicationController.checkOutApplication.
  const qr = fs.readFileSync(path.join(ROOT, 'controllers/qrCheckinController.js'), 'utf8');
  assert.match(qr, /delegate\(appCtrl\.checkOutApplication/);
});

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

test('parseMonth defaults to this month in shelter time and validates input', () => {
  assert.deepEqual(ctrl.parseMonth(undefined, '2026-12-04'), {
    month: '2026-12',
    startDate: '2026-12-01',
    endDate: '2026-12-31',
  });
  assert.deepEqual(ctrl.parseMonth('2028-02'), { month: '2028-02', startDate: '2028-02-01', endDate: '2028-02-29' });
  assert.deepEqual(ctrl.parseMonth('2026-11'), MONTH);
  assert.match(ctrl.parseMonth('2026-13').error, /YYYY-MM/);
  assert.match(ctrl.parseMonth('Nov 2026').error, /YYYY-MM/);
  assert.match(ctrl.parseMonth('1999-12').error, /between 2000 and 2100/);
});

test('teamOf uses the area before the first comma in the shift location', () => {
  assert.equal(ctrl.teamOf(1, 'Main Kennels, Crosskennan Demo Shelter'), 'Main Kennels');
  assert.equal(ctrl.teamOf(1, '  Walking   Paddocks  '), 'Walking Paddocks');
  assert.equal(ctrl.teamOf(1, ''), ctrl.NO_AREA);
  assert.equal(ctrl.teamOf(1, null), ctrl.NO_AREA);
  assert.equal(ctrl.teamOf(null, 'Main Kennels'), ctrl.NO_SHIFT);
  assert.equal(ctrl.teamOf(1, 'x'.repeat(200)).length, 80);
});

test('buildReport groups hours by team and totals without double counting people', () => {
  const report = ctrl.buildReport(MONTH, ROWS, { hours: '4.5', records: '2' });

  assert.equal(report.month, '2026-11');
  assert.deepEqual(report.teams, [
    { team: 'Main Kennels', hours: 5.75, volunteers: 2, shifts: 1, checkinHours: 5.75 },
    { team: ctrl.NO_SHIFT, hours: 2, volunteers: 1, shifts: 0, checkinHours: 0 },
    { team: 'Cattery Block', hours: 1.8, volunteers: 2, shifts: 2, checkinHours: 1.5 },
    { team: ctrl.NO_AREA, hours: 1, volunteers: 1, shifts: 1, checkinHours: 1 },
  ]);
  // Volunteer 1 worked in two teams but counts once overall. 0.1 + 0.2 sums cleanly.
  assert.deepEqual(report.totals, {
    team: ctrl.ALL_TEAMS,
    hours: 10.55,
    volunteers: 5,
    shifts: 4,
    checkinHours: 8.25,
  });
  assert.deepEqual(report.pending, { hours: 4.5, records: 2 });
  assert.deepEqual(report.table.columns, ctrl.COLUMNS);
  assert.deepEqual(report.table.rows[0], ['Main Kennels', 5.75, 2, 1, 5.75]);
  assert.deepEqual(report.table.total, [ctrl.ALL_TEAMS, 10.55, 5, 4, 8.25]);
});

test('an empty month still has an All teams row of zeros', () => {
  const report = ctrl.buildReport(MONTH, [], {});
  assert.deepEqual(report.table.rows, []);
  assert.deepEqual(report.table.total, [ctrl.ALL_TEAMS, 0, 0, 0, 0]);
  assert.deepEqual(report.pending, { hours: 0, records: 0 });
});

test('fetchHoursReport counts approved hours only, dated within the month', async () => {
  withRows();
  await runWithShelter(1, () => ctrl.fetchHoursReport(MONTH));

  assert.equal(mock.calls.length, 4);
  const [approvedCall, pendingCall, starterCall, attendanceCall] = mock.calls;
  assert.match(approvedCall.sql, /vh\.approved = 1/);
  assert.match(approvedCall.sql, /LEFT JOIN opportunities o ON o\.opportunity_id = vh\.opportunity_id/);
  assert.match(approvedCall.sql, /vh\.date >= \?::date/);
  assert.match(approvedCall.sql, /vh\.date <= \?::date/);
  assert.deepEqual(approvedCall.params, [MONTH.startDate, MONTH.endDate]);
  assert.match(pendingCall.sql, /approved = 0/);
  assert.deepEqual(pendingCall.params, [MONTH.startDate, MONTH.endDate]);
  // New starters: first approved hours (ever, at this shelter) dated in the month.
  assert.match(starterCall.sql, /MIN\(date\) AS first_date/);
  assert.match(starterCall.sql, /WHERE approved = 1\s+GROUP BY user_id/);
  assert.deepEqual(starterCall.params, [MONTH.startDate, MONTH.endDate]);
  // No-shows: booked places on shifts in the month that have started.
  assert.match(attendanceCall.sql, /a\.status IN \('accepted', 'approved'\)/);
  assert.match(attendanceCall.sql, /o\.start_date <= \(CURRENT_TIMESTAMP AT TIME ZONE 'Europe\/London'\)/);
  assert.deepEqual(attendanceCall.params, [MONTH.startDate, MONTH.endDate]);
  // No names or contact details are read.
  for (const call of mock.calls) {
    assert.doesNotMatch(call.sql, /\bname\b|email|phone|FROM users/i);
  }
});

test('report queries touch tenant tables, so the shelter-bound pool scopes them to one shelter', () => {
  const src = fs.readFileSync(path.join(ROOT, 'controllers/hoursReportController.js'), 'utf8');
  const sqls = src.match(/`[\s\S]*?`/g).filter((s) => /SELECT/.test(s));
  assert.equal(sqls.length, 4);
  for (const sql of sqls) assert.ok(mentionsTenantTable(sql), sql);
  // Nothing in the report widens the scope.
  assert.doesNotMatch(src, /runAsPlatform|bypass|shelter_id/);
});

test('GET returns the report JSON and refuses a bad month', async () => {
  withRows();
  const res = makeRes();
  await runWithShelter(1, () => ctrl.getHoursReport({ query: { month: '2026-11' } }, res));
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.totals.hours, 10.55);
  assert.equal(res.body.table.rows.length, 4);

  const bad = makeRes();
  await ctrl.getHoursReport({ query: { month: '2026-1' } }, bad);
  assert.equal(bad.statusCode, 400);
  assert.match(bad.body.error, /YYYY-MM/);
});

function parseCsv(text) {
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

test('CSV export has exactly the rows shown on screen, in the same order', async () => {
  withRows();
  const jsonRes = makeRes();
  await runWithShelter(1, () => ctrl.getHoursReport({ query: { month: '2026-11' } }, jsonRes));
  const csvRes = makeRes();
  await runWithShelter(1, () => ctrl.getHoursReportCsv({ query: { month: '2026-11' } }, csvRes));

  assert.equal(csvRes.statusCode, 200);
  assert.match(csvRes.headers['content-type'], /text\/csv/);
  assert.equal(csvRes.headers['content-disposition'], 'attachment; filename="hours-by-team-2026-11.csv"');

  const { columns, rows, total } = jsonRes.body.table;
  const onScreen = [columns, ...rows, total].map((r) => r.map(String));
  assert.deepEqual(parseCsv(csvRes.body), onScreen);
});

test('CSV neutralises a shift location that looks like a spreadsheet formula', async () => {
  withRows([{ user_id: 1, opportunity_id: 1, hours: '1', verified_by_checkin: 1, location: '=HYPERLINK("x"), Yard' }]);
  const res = makeRes();
  await runWithShelter(1, () => ctrl.getHoursReportCsv({ query: { month: '2026-11' } }, res));
  assert.match(res.body, /'=HYPERLINK/);
  assert.doesNotMatch(res.body, /\n"?=HYPERLINK/);
});

test('report routes are staff-only and validate the month query', () => {
  const src = fs.readFileSync(path.join(ROOT, 'routes/admin.js'), 'utf8');
  assert.match(
    src,
    /router\.get\('\/reports\/hours', isAuthenticated, staffOrAdmin, validateQuery\(queries\.hoursReport\), getHoursReport\)/
  );
  assert.match(
    src,
    /router\.get\('\/reports\/hours\.csv', isAuthenticated, staffOrAdmin, validateQuery\(queries\.hoursReport\), getHoursReportCsv\)/
  );
  assert.equal(queries.hoursReport.safeParse({ month: '2026-11' }).success, true);
  assert.equal(queries.hoursReport.safeParse({}).success, true);
  assert.equal(queries.hoursReport.safeParse({ month: '2026-11', userId: '3' }).success, false);
});

test('the page renders the API table and links the matching CSV', () => {
  const html = fs.readFileSync(path.join(ROOT, 'frontend/pages/admin/hours-report.html'), 'utf8');
  const js = fs.readFileSync(path.join(ROOT, 'frontend/js/admin/hours-report.js'), 'utf8');
  assert.match(html, /<h1>Hours by team<\/h1>/);
  assert.match(html, /type="month"/);
  assert.match(html, /<tfoot id="hoursFoot">/);
  assert.match(html, /src="\/js\/admin\/hours-report\.js"/);
  assert.match(js, /report\.table/);
  assert.match(js, /report\.figures/);
  assert.match(js, /report\.summary/);
  assert.match(js, /\/admin\/reports\/hours-figures\.csv\?/);
  assert.match(html, /id="hoursSummary"/);
  assert.match(html, /id="hoursCopySummary"/);
  assert.match(js, /\/admin\/reports\/hours\.csv\?/);
  assert.match(js, /\/admin\/reports\/hours\?/);
  assert.doesNotMatch(js, /innerHTML/);
});

test('canAutoApprove: long or over-shift sessions go to coordinator review', () => {
  const { canAutoApprove, MAX_AUTO_APPROVE_HOURS } = require('../utils/checkinHours');
  const shift = { opportunity_start_date: '2026-11-20 10:00:00', opportunity_end_date: '2026-11-20 13:00:00' };
  assert.equal(MAX_AUTO_APPROVE_HOURS, 12);
  assert.equal(canAutoApprove(3, shift), true);
  assert.equal(canAutoApprove(4, shift), true, 'shift length plus a one-hour buffer');
  assert.equal(canAutoApprove(4.25, shift), false);
  assert.equal(canAutoApprove(11.75, {}), true, 'unknown shift length: up to 12h');
  assert.equal(canAutoApprove(12.25, {}), false, 'a forgotten check-out is never auto-approved');
  assert.equal(canAutoApprove(0, shift), false);
});

test('recordCheckoutHours leaves a forgotten check-out unapproved for staff', async () => {
  mock.resetCalls();
  mock.setHandler(async (sql) => {
    if (/INSERT INTO volunteer_hours/i.test(sql)) return [{ insertId: 56 }];
    if (/FROM volunteer_hours/i.test(sql)) {
      return [[{ record_id: 56, user_id: 9, opportunity_id: 7, hours: 14, approved: 0, verified_by_checkin: 1 }]];
    }
    return [[]];
  });
  await recordCheckoutHours({
    user_id: 9,
    opportunity_id: 7,
    opportunity_start_date: '2026-11-20 10:00:00',
    opportunity_end_date: '2026-11-20 13:00:00',
    checked_in_at: '2026-11-20 10:00:00',
    checked_out_at: '2026-11-21 00:00:00',
  });
  const insert = mock.calls.find((c) => /INSERT INTO volunteer_hours/i.test(c.sql));
  assert.match(insert.sql, /VALUES \(\?, \?, \?, \?, 0, \?\)/);
});

test('hours CSV neutralises spreadsheet formulas in team names', () => {
  const { buildReport, reportToCsv } = require('../controllers/hoursReportController');
  const report = buildReport(
    { month: '2026-11', startDate: '2026-11-01', endDate: '2026-11-30' },
    [{ user_id: 1, opportunity_id: 2, hours: 3, verified_by_checkin: 1, location: '=HYPERLINK("x"), Main' }],
    {}
  );
  const csv = reportToCsv(report);
  assert.doesNotMatch(csv, /(^|\n|,)"?=HYPERLINK/);
  assert.match(csv, /'=HYPERLINK/);
});
