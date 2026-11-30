'use strict';

// SL-DAY-28: optional volunteer feedback check-ins after the 3rd and every
// 10th completed shift. Staff see answers for their shelter with names hidden
// by default. No scores or rankings. In-app only: no email, no SMS.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

process.env.NODE_ENV = 'test';

const mock = require('./helpers/mockDb');

for (const mod of [
  '../models/Milestone',
  '../models/VolunteerCheckin',
  '../models/AuditLog',
  '../controllers/volunteerCheckinController',
]) {
  delete require.cache[require.resolve(mod)];
}

const VolunteerCheckin = require('../models/VolunteerCheckin');
const {
  getMyCheckin,
  submitMyCheckin,
  dismissMyCheckin,
  listCheckins,
} = require('../controllers/volunteerCheckinController');
const { TENANT_TABLES, runWithShelter } = require('../utils/shelterContext');
const { bodies, queries } = require('../validation/bodies');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const MIGRATION = read('database/078_volunteer_feedback_checkins.pg.sql');
const SCHEMA = read('database/schema.pg.sql');
const SETUP_DB = read('scripts/setup-db.js');
const SERVER = read('server.js');
const ROUTES = read('routes/volunteerCheckins.js');
const MODEL = read('models/VolunteerCheckin.js');
const CONTROLLER = read('controllers/volunteerCheckinController.js');
const GDPR = read('models/Gdpr.js');
const ADMIN_HTML = read('frontend/pages/admin/volunteer-checkins.html');
const ADMIN_JS = read('frontend/js/admin/volunteer-checkins.js');
const DASH_HTML = read('frontend/pages/volunteer/dashboard.html');
const PROMPT_JS = read('frontend/js/volunteer/checkin-prompt.js');
const NAV = read('frontend/js/components/navConfig.js');
const CSS = read('frontend/public/css/custom.css');

function makeRes() {
  const res = { statusCode: 200, body: undefined };
  res.status = (c) => {
    res.statusCode = c;
    return res;
  };
  res.json = (b) => {
    res.body = b;
    return res;
  };
  return res;
}

function makeReq(overrides = {}) {
  return {
    session: { userId: 7, role: 'volunteer' },
    body: {},
    params: {},
    query: {},
    method: 'GET',
    ...overrides,
  };
}

/** In-memory handler: attended count, users, and checkin rows. */
function installStore({ attended = 0, role = 'volunteer', rows = [] } = {}) {
  const store = { attended, role, rows: rows.slice(), audits: [], nextId: rows.length + 1 };
  mock.setHandler(async (sql, params) => {
    if (/COUNT\(\*\)::int AS attended/i.test(sql)) {
      return [[{ attended: store.attended }]];
    }
    if (/FROM users WHERE user_id = \?/i.test(sql)) {
      return [[{ user_id: params[0], role: store.role, anonymised_at: null }]];
    }
    if (/FROM volunteer_feedback_checkins\s+WHERE user_id = \? AND checkpoint_shift_count = \?/i.test(sql)) {
      return [
        store.rows.filter(
          (r) => r.user_id === Number(params[0]) && r.checkpoint_shift_count === Number(params[1])
        ),
      ];
    }
    if (/INSERT INTO volunteer_feedback_checkins/i.test(sql)) {
      const [userId, checkpoint, completed, status, how, help, free] = params;
      if (store.rows.some((r) => r.user_id === userId && r.checkpoint_shift_count === checkpoint)) {
        return [Object.assign([], { affectedRows: 0, insertId: undefined })];
      }
      const row = {
        id: store.nextId++,
        user_id: userId,
        checkpoint_shift_count: checkpoint,
        completed_shifts_at_submission: completed,
        status,
        how_it_went: how,
        what_would_help: help,
        free_text: free,
        created_at: '2026-11-29T12:00:00.000Z',
        first_name: 'Robin',
        last_name: 'Hart',
      };
      store.rows.push(row);
      return [Object.assign([{ id: row.id }], { affectedRows: 1, insertId: row.id })];
    }
    if (/FROM volunteer_feedback_checkins c/i.test(sql)) {
      store.lastListSql = sql;
      return [store.rows.filter((r) => r.status === 'submitted').slice().reverse()];
    }
    if (/INSERT INTO audit_log/i.test(sql)) {
      store.audits.push(params);
      return [{ insertId: 1, affectedRows: 1 }];
    }
    throw new Error(`Unexpected SQL: ${sql.slice(0, 120)}`);
  });
  return store;
}

test('checkpoints: 3rd shift, then every 10th', () => {
  assert.equal(VolunteerCheckin.latestCheckpoint(0), null);
  assert.equal(VolunteerCheckin.latestCheckpoint(2), null);
  assert.equal(VolunteerCheckin.latestCheckpoint(3), 3);
  assert.equal(VolunteerCheckin.latestCheckpoint(9), 3);
  assert.equal(VolunteerCheckin.latestCheckpoint(10), 10);
  assert.equal(VolunteerCheckin.latestCheckpoint(19), 10);
  assert.equal(VolunteerCheckin.latestCheckpoint(20), 20);
  assert.equal(VolunteerCheckin.latestCheckpoint(57), 50);
  assert.ok(VolunteerCheckin.isCheckpoint(3));
  assert.ok(VolunteerCheckin.isCheckpoint(30));
  assert.ok(!VolunteerCheckin.isCheckpoint(4));
  assert.ok(!VolunteerCheckin.isCheckpoint(15));
});

test('migration 078 is additive, tenant isolated, and has no score column', () => {
  assert.match(MIGRATION, /CREATE TABLE IF NOT EXISTS volunteer_feedback_checkins/);
  assert.match(MIGRATION, /ENABLE ROW LEVEL SECURITY/);
  assert.match(MIGRATION, /tenant_isolation/);
  assert.match(MIGRATION, /assert_same_shelter/);
  assert.match(MIGRATION, /UNIQUE \(shelter_id, user_id, checkpoint_shift_count\)/);
  assert.doesNotMatch(MIGRATION, /\bDROP TABLE (?!IF EXISTS volunteer_feedback_checkins;)/);
  assert.doesNotMatch(MIGRATION, /\b(score|rating|rank)\w*\s+(INTEGER|NUMERIC|SMALLINT)/i);
  assert.match(SCHEMA, /CREATE TABLE volunteer_feedback_checkins/);
  assert.match(SCHEMA, /DROP TABLE IF EXISTS[\s\S]*volunteer_feedback_checkins/);
  assert.match(SETUP_DB, /078_volunteer_feedback_checkins\.pg\.sql/);
  assert.ok(TENANT_TABLES.includes('volunteer_feedback_checkins'));
});

test('wiring: routes, staff guard, validation, GDPR; no email or SMS', () => {
  assert.match(SERVER, /\/api\/volunteer-checkins/);
  assert.match(ROUTES, /requireStaff/);
  assert.match(ROUTES, /\/me\/dismiss/);
  assert.ok(bodies.volunteerCheckinSubmit);
  assert.ok(queries.volunteerCheckins);
  assert.ok(bodies.volunteerCheckinSubmit.safeParse({ how_it_went: 'mixed' }).success);
  assert.ok(!bodies.volunteerCheckinSubmit.safeParse({ how_it_went: 'excellent' }).success);
  assert.ok(!bodies.volunteerCheckinSubmit.safeParse({ score: 5 }).success);
  assert.ok(!bodies.volunteerCheckinSubmit.safeParse({ free_text: 'x'.repeat(2001) }).success);
  assert.match(GDPR, /FROM volunteer_feedback_checkins WHERE user_id = \?/);
  assert.match(GDPR, /DELETE FROM volunteer_feedback_checkins WHERE user_id = \?/);
  for (const src of [ROUTES, MODEL, CONTROLLER, PROMPT_JS, ADMIN_JS]) {
    assert.doesNotMatch(src, /twilio|sendSms|emailService/i);
  }
});

test('UI: inline dashboard form and staff ruled list; no emoji, gradients or card grids', () => {
  assert.match(DASH_HTML, /id="checkinSection"[^>]*hidden/);
  assert.match(DASH_HTML, /checkin-prompt\.js/);
  assert.match(DASH_HTML, /Not now/);
  assert.match(PROMPT_JS, /\/volunteer-checkins\/me\/dismiss/);
  assert.match(ADMIN_HTML, /Volunteer check-ins/);
  assert.match(ADMIN_HTML, /Show volunteer names/);
  assert.match(ADMIN_HTML, /id="showNames"(?![^>]*checked)/);
  assert.match(ADMIN_JS, /show_names=1/);
  assert.match(ADMIN_JS, /escapeHtml/);
  assert.match(NAV, /admin\/volunteer-checkins\.html/);
  const dayCss = CSS.slice(CSS.indexOf('/* SL-DAY-28:'));
  assert.ok(dayCss.length > 20);
  assert.doesNotMatch(dayCss, /gradient|rounded-2xl|card-grid|box-shadow/i);
  for (const src of [ADMIN_HTML, ADMIN_JS, PROMPT_JS, DASH_HTML]) {
    assert.doesNotMatch(src, /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u);
    assert.doesNotMatch(src, /\b(score|stars?|rank(ing)?|leaderboard)\b/i);
  }
});

test('not due before the 3rd completed shift', async () => {
  installStore({ attended: 2 });
  const res = makeRes();
  await runWithShelter(1, () => getMyCheckin(makeReq(), res));
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.due, false);
  assert.equal(res.body.checkpoint, null);
});

test('due at 3; submit records answers and stops the prompt', async () => {
  const store = installStore({ attended: 3 });
  let res = makeRes();
  await runWithShelter(1, () => getMyCheckin(makeReq(), res));
  assert.equal(res.body.due, true);
  assert.equal(res.body.checkpoint, 3);
  assert.ok(res.body.options.some((o) => o.value === 'going_well'));

  res = makeRes();
  await runWithShelter(1, () =>
    submitMyCheckin(
      makeReq({
        method: 'POST',
        body: { how_it_went: 'finding_my_feet', what_would_help: '  A map of the kennels  ', free_text: '' },
      }),
      res
    )
  );
  assert.equal(res.statusCode, 201);
  assert.equal(store.rows.length, 1);
  assert.equal(store.rows[0].checkpoint_shift_count, 3);
  assert.equal(store.rows[0].what_would_help, 'A map of the kennels');
  assert.equal(store.rows[0].free_text, null);

  res = makeRes();
  await runWithShelter(1, () => getMyCheckin(makeReq(), res));
  assert.equal(res.body.due, false);

  res = makeRes();
  await runWithShelter(1, () =>
    submitMyCheckin(makeReq({ method: 'POST', body: { how_it_went: 'mixed' } }), res)
  );
  assert.equal(res.statusCode, 409);
});

test('empty submission is rejected; Not now dismisses until the next checkpoint', async () => {
  const store = installStore({ attended: 12 });
  let res = makeRes();
  await runWithShelter(1, () => submitMyCheckin(makeReq({ method: 'POST', body: {} }), res));
  assert.equal(res.statusCode, 400);

  res = makeRes();
  await runWithShelter(1, () => dismissMyCheckin(makeReq({ method: 'POST' }), res));
  assert.equal(res.statusCode, 200);
  assert.equal(store.rows[0].status, 'dismissed');
  assert.equal(store.rows[0].checkpoint_shift_count, 10);

  res = makeRes();
  await runWithShelter(1, () => getMyCheckin(makeReq(), res));
  assert.equal(res.body.due, false);

  store.attended = 20;
  res = makeRes();
  await runWithShelter(1, () => getMyCheckin(makeReq(), res));
  assert.equal(res.body.due, true);
  assert.equal(res.body.checkpoint, 20);
});

test('staff cannot use the volunteer endpoints', async () => {
  installStore({ attended: 3 });
  const res = makeRes();
  await runWithShelter(1, () =>
    submitMyCheckin(makeReq({ session: { userId: 5, role: 'staff' }, body: { how_it_went: 'mixed' } }), res)
  );
  assert.equal(res.statusCode, 403);
});

test('staff list hides names by default; showing names is audited', async () => {
  const store = installStore({
    rows: [
      {
        id: 1,
        user_id: 7,
        checkpoint_shift_count: 3,
        status: 'submitted',
        how_it_went: 'hard_going',
        what_would_help: 'Clearer rota',
        free_text: null,
        created_at: '2026-11-28T09:00:00.000Z',
        first_name: 'Robin',
        last_name: 'Hart',
      },
      {
        id: 2,
        user_id: 8,
        checkpoint_shift_count: 10,
        status: 'dismissed',
        how_it_went: null,
        what_would_help: null,
        free_text: null,
        created_at: '2026-11-28T10:00:00.000Z',
      },
    ],
  });
  const staff = { userId: 5, role: 'staff' };

  let res = makeRes();
  await runWithShelter(1, () => listCheckins(makeReq({ session: staff }), res));
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.names_shown, false);
  assert.equal(res.body.items.length, 1);
  const hidden = res.body.items[0];
  assert.equal(hidden.how_it_went_label, 'Hard going');
  assert.equal(hidden.volunteer_name, undefined);
  assert.equal(hidden.user_id, undefined);
  assert.doesNotMatch(store.lastListSql, /first_name|JOIN users/);
  assert.equal(store.audits.length, 0);

  res = makeRes();
  await runWithShelter(1, () =>
    listCheckins(makeReq({ session: staff, query: { show_names: '1' } }), res)
  );
  assert.equal(res.body.names_shown, true);
  assert.equal(res.body.items[0].volunteer_name, 'Robin Hart');
  assert.equal(res.body.items[0].user_id, 7);
  assert.equal(store.audits.length, 1);
  assert.equal(store.audits[0][1], 'volunteer_checkin.show_names');
});

test('without shelter context the model refuses', async () => {
  installStore({ attended: 3 });
  await assert.rejects(() => VolunteerCheckin.statusForUser(7), /Shelter context/);
  await assert.rejects(() => VolunteerCheckin.listForShelter(), /Shelter context/);
});
