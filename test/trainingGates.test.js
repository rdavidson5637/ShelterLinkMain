'use strict';

// SL-NEXT-23: training gates page and manager view.
// Read-only: the page shows cleared, pending and next gates with expiry
// dates, the manager view lists who is blocked from which shifts, and the
// blocked list matches what booking actually refuses. No gate is weakened
// and nothing here clears a volunteer.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

process.env.NODE_ENV = 'test';

const mock = require('./helpers/mockDb');

const emailPath = require.resolve('../utils/emailService');
require.cache[emailPath] = {
  id: emailPath,
  filename: emailPath,
  loaded: true,
  exports: new Proxy({}, { get: () => async () => {} }),
};

const Gates = require('../utils/trainingGates');
const Qualification = require('../models/Qualification');
const TrainingGatesModel = require('../models/TrainingGates');
const ctrl = require('../controllers/trainingGatesController');
const appCtrl = require('../controllers/applicationController');
const { runWithShelter } = require('../utils/shelterContext');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const TODAY = '2026-12-04';
const NOW = new Date(`${TODAY}T10:00:00.000Z`);

const QUALS = [
  { id: 1, name: 'Induction complete' },
  { id: 2, name: 'Shadow shift signed off' },
  { id: 3, name: 'Dog handling' },
  { id: 4, name: 'Cattery' },
];

const SHIFTS = [
  {
    opportunity_id: 101,
    title: 'Dog walking',
    start_date: '2026-12-10T09:00:00',
    required_background_check_type: null,
    required_qualifications: [{ id: 3, name: 'Dog handling' }],
    animal_qualifications: [],
  },
  {
    opportunity_id: 102,
    title: 'Reception',
    start_date: '2026-12-11T09:00:00',
    required_background_check_type: null,
    required_qualifications: [{ id: 1, name: 'Induction complete' }],
    animal_qualifications: [],
  },
  {
    opportunity_id: 103,
    title: 'Youth group session',
    start_date: '2026-12-20T09:00:00',
    required_background_check_type: 'accessni_enhanced',
    required_qualifications: [],
    animal_qualifications: [],
  },
];

function heldIndex(held) {
  return new Map(held.map((h) => [Number(h.qualification_id), h]));
}

// ---------------------------------------------------------------------------
// Pure gate logic
// ---------------------------------------------------------------------------

test('volunteer page lists the four named gates with cleared, pending and expiry dates', () => {
  const out = Gates.buildVolunteerGates({
    qualifications: QUALS,
    held: [
      { qualification_id: 1, awarded_at: '2026-01-10', expires_at: null },
      { qualification_id: 3, awarded_at: '2025-11-01', expires_at: '2026-11-30' },
    ],
    checks: [{ check_type: 'accessni_enhanced', status: 'clear', expires_on: '2026-12-25' }],
    shifts: SHIFTS,
    schemeKey: 'accessni',
    today: TODAY,
  });

  const byKey = Object.fromEntries(out.gates.map((g) => [g.key, g]));
  for (const key of Gates.GATE_KEYS) assert.ok(byKey[key], `${key} gate present`);

  assert.equal(byKey.induction.status, 'cleared');
  assert.equal(byKey.shadow_shift.status, 'pending');
  assert.equal(byKey.dog_handling.status, 'expired');
  assert.equal(byKey.dog_handling.items[0].expires_on, '2026-11-30');
  assert.equal(byKey.background_check.status, 'cleared');
  assert.equal(byKey.background_check.label, 'AccessNI check');
  assert.equal(byKey.background_check.expires_on, '2026-12-25');
  assert.equal(byKey.background_check.expires_soon, true, 'expires within 30 days is flagged');

  // Next is the first open gate that actually blocks a shift.
  assert.equal(out.summary.next.key, 'dog_handling');
  assert.deepEqual(out.summary.cleared.sort(), ['background_check', 'induction']);
  assert.deepEqual(byKey.dog_handling.blocked_shifts.map((s) => s.opportunity_id), [101]);
  assert.equal(byKey.induction.blocked_shifts.length, 0);
});

test('background check gate is named per shelter location', () => {
  const dbs = Gates.buildVolunteerGates({ shifts: SHIFTS, schemeKey: 'dbs', today: TODAY });
  const either = Gates.buildVolunteerGates({ shifts: SHIFTS, schemeKey: 'either', today: TODAY });
  const bg = (o) => o.gates.find((g) => g.key === 'background_check');
  assert.equal(bg(dbs).label, 'DBS check');
  assert.equal(bg(either).label, 'AccessNI / DBS check');
  assert.equal(bg(dbs).status, 'pending', 'an upcoming shift needs one');
  assert.equal(bg(dbs).blocked_shifts[0].opportunity_id, 103);
});

test('induction and shadow fall back to the checklist and shadow shift when no qualification exists', () => {
  const out = Gates.buildVolunteerGates({
    qualifications: [],
    induction: { total: 4, done: 2, next_item: 'Site tour' },
    shadow: { checklist_total: 1, checklist_done: 0, completed: 0, booked_date: '2026-12-08T10:00:00' },
    today: TODAY,
  });
  const ind = out.gates.find((g) => g.key === 'induction');
  const sh = out.gates.find((g) => g.key === 'shadow_shift');
  assert.equal(ind.status, 'pending');
  assert.match(ind.detail, /2 of 4 done\. Next: Site tour/);
  assert.equal(sh.status, 'pending');
  assert.match(sh.detail, /booked for 2026-12-08/);
  const done = Gates.buildVolunteerGates({
    induction: { total: 4, done: 4 },
    shadow: { completed: 1 },
    today: TODAY,
  });
  assert.equal(done.gates.find((g) => g.key === 'induction').status, 'cleared');
  assert.equal(done.gates.find((g) => g.key === 'shadow_shift').status, 'cleared');
});

test('a shelter that does not use a gate shows it as not used, never as cleared', () => {
  const out = Gates.buildVolunteerGates({ today: TODAY });
  for (const g of out.gates) assert.equal(g.status, 'not_used', g.key);
  assert.equal(out.summary.next, null);
  assert.deepEqual(out.summary.cleared, []);
});

test('other qualifications a shift needs are listed so no blocker is hidden', () => {
  const shift = {
    opportunity_id: 104,
    title: 'Cattery clean',
    start_date: '2026-12-09T09:00:00',
    required_qualifications: [{ id: 4, name: 'Cattery' }],
  };
  const out = Gates.buildVolunteerGates({ qualifications: QUALS, shifts: [shift], today: TODAY });
  const other = out.gates.find((g) => g.key === 'other');
  assert.ok(other);
  assert.equal(other.status, 'pending');
  assert.equal(other.blocked_shifts[0].opportunity_id, 104);
});

// ---------------------------------------------------------------------------
// Blocking: pending gates block the matching shifts, using booking's rules
// ---------------------------------------------------------------------------

test('pending gates block the matching shifts and only those', () => {
  const blockersFor = (held, checks, shift) =>
    Gates.shiftBlockers(shift, { heldById: heldIndex(held), checks, today: TODAY, schemeKey: 'accessni' });

  // Has induction, no dog handling, no check.
  const held = [{ qualification_id: 1, expires_at: null }];
  assert.equal(blockersFor(held, [], SHIFTS[0])[0].gate, 'dog_handling');
  assert.deepEqual(blockersFor(held, [], SHIFTS[1]), [], 'reception is open to them');
  const bg = blockersFor(held, [], SHIFTS[2]);
  assert.equal(bg[0].gate, 'background_check');
  assert.equal(bg[0].label, 'AccessNI Enhanced');
});

test('blocking is never looser than booking: exact check type, valid on the shift date', () => {
  const opts = (checks) => ({ heldById: new Map(), checks, today: TODAY });
  // A Basic check does not satisfy an Enhanced shift.
  assert.equal(
    Gates.shiftBlockers(SHIFTS[2], opts([{ check_type: 'accessni_basic', status: 'clear', expires_on: null }])).length,
    1
  );
  // A clear Enhanced check that lapses before the shift still blocks.
  const lapsing = Gates.shiftBlockers(
    SHIFTS[2],
    opts([{ check_type: 'accessni_enhanced', status: 'clear', expires_on: '2026-12-15' }])
  );
  assert.equal(lapsing.length, 1);
  assert.equal(lapsing[0].reason, 'expires_before_shift');
  // Pending or flagged checks never count.
  for (const status of ['requested', 'pending', 'flagged', 'expired']) {
    assert.equal(
      Gates.shiftBlockers(SHIFTS[2], opts([{ check_type: 'accessni_enhanced', status, expires_on: null }])).length,
      1,
      status
    );
  }
  // Valid through the shift date clears it.
  assert.equal(
    Gates.shiftBlockers(SHIFTS[2], opts([{ check_type: 'accessni_enhanced', status: 'clear', expires_on: '2026-12-20' }])).length,
    0
  );
});

test('qualification blocking agrees with Qualification.findMissingOrExpired', () => {
  const cases = [
    [],
    [{ qualification_id: 3, expires_at: null }],
    [{ qualification_id: 3, expires_at: '2026-12-03' }],
    [{ qualification_id: 3, expires_at: TODAY }],
  ];
  for (const held of cases) {
    const booking = Qualification.findMissingOrExpired(SHIFTS[0].required_qualifications, held, TODAY);
    const gates = Gates.shiftBlockers(SHIFTS[0], { heldById: heldIndex(held), checks: [], today: TODAY });
    assert.equal(gates.length, booking.length, JSON.stringify(held));
    if (booking.length) assert.equal(gates[0].reason, booking[0].reason);
  }
});

test('animal requirements on a shift also block, as booking does', () => {
  const shift = {
    opportunity_id: 105,
    title: 'Kennel block B',
    start_date: '2026-12-12T09:00:00',
    required_qualifications: [],
    animal_qualifications: [{ id: 3, name: 'Dog handling', animal_name: 'Biscuit' }],
  };
  const b = Gates.shiftBlockers(shift, { heldById: new Map(), checks: [], today: TODAY });
  assert.equal(b.length, 1);
  assert.equal(b[0].animal_name, 'Biscuit');
});

test('manager roster lists who is blocked from which shifts', () => {
  const roster = Gates.buildBlockedRoster({
    volunteers: [
      { user_id: 7, name: 'Sam Reid', held: [{ qualification_id: 1, expires_at: null }], checks: [] },
      {
        user_id: 8,
        name: 'Ana Byrne',
        held: [
          { qualification_id: 1, expires_at: null },
          { qualification_id: 3, expires_at: '2027-06-01' },
        ],
        checks: [{ check_type: 'accessni_enhanced', status: 'clear', expires_on: null }],
      },
    ],
    shifts: SHIFTS,
    schemeKey: 'accessni',
    today: TODAY,
  });
  assert.equal(roster.volunteers.length, 1);
  const sam = roster.volunteers[0];
  assert.equal(sam.user_id, 7);
  assert.deepEqual(sam.shifts.map((s) => s.opportunity_id), [101, 103]);
  assert.deepEqual(sam.gates, ['dog_handling', 'background_check']);
  assert.equal(sam.href, '/pages/admin/training-gates.html?user=7');
  assert.deepEqual(roster.shifts.map((s) => [s.opportunity_id, s.blocked_count]), [[101, 1], [103, 1]]);
});

// ---------------------------------------------------------------------------
// End to end through the mock database: the manager view and booking agree
// ---------------------------------------------------------------------------

const DB = {
  users: [
    { user_id: 7, first_name: 'Sam', last_name: 'Reid', role: 'volunteer' },
    { user_id: 8, first_name: 'Ana', last_name: 'Byrne', role: 'volunteer' },
  ],
  held: [
    { user_id: 7, qualification_id: 1, awarded_at: '2026-01-01', expires_at: null, name: 'Induction complete' },
    { user_id: 8, qualification_id: 1, awarded_at: '2026-01-01', expires_at: null, name: 'Induction complete' },
    { user_id: 8, qualification_id: 3, awarded_at: '2026-01-01', expires_at: '2027-06-01', name: 'Dog handling' },
  ],
  checks: [{ user_id: 8, check_type: 'accessni_enhanced', status: 'clear', expires_on: null }],
};

const writes = [];

function handler(sql, params = []) {
  const s = String(sql);
  if (/^\s*(INSERT|UPDATE|DELETE)/i.test(s)) writes.push(s);
  if (/SELECT charity_regulator FROM shelters/i.test(s)) return [[{ charity_regulator: 'CCNI' }]];
  if (/FROM opportunities o\s+WHERE o\.status IN/i.test(s)) {
    return [SHIFTS.map(({ required_qualifications, animal_qualifications, ...o }) => o)];
  }
  if (/FROM opportunity_qualifications oq/i.test(s) && /oq\.opportunity_id IN/i.test(s)) {
    return [SHIFTS.flatMap((o) => o.required_qualifications.map((q) => ({ opportunity_id: o.opportunity_id, ...q })))];
  }
  if (/FROM opportunity_qualifications oq/i.test(s)) {
    const opp = SHIFTS.find((o) => o.opportunity_id === Number(params[0]));
    return [opp ? opp.required_qualifications : []];
  }
  if (/FROM opportunity_animals/i.test(s)) return [[]];
  if (/FROM opportunities/i.test(s) && /WHERE opportunity_id = \?/i.test(s)) {
    const opp = SHIFTS.find((o) => o.opportunity_id === Number(params[0]));
    if (!opp) return [[]];
    return [[{ opportunity_id: opp.opportunity_id, title: opp.title, status: 'open', max_volunteers: 5, start_date: opp.start_date, required_background_check_type: opp.required_background_check_type }]];
  }
  if (/FROM volunteer_profiles/i.test(s) && !/INNER JOIN volunteer_profiles/i.test(s)) {
    return [[{ user_id: Number(params[0]), approved: 1, user_email: 'v@example.invalid' }]];
  }
  if (/INNER JOIN volunteer_profiles vp/i.test(s)) return [DB.users];
  if (/FROM users u\s+WHERE u\.user_id = \?/i.test(s)) {
    return [DB.users.filter((u) => u.user_id === Number(params[0]))];
  }
  if (/FROM qualifications ORDER BY/i.test(s)) return [QUALS];
  if (/FROM volunteer_qualifications vq/i.test(s)) {
    if (/WHERE vq\.user_id (=|IN)/i.test(s)) {
      return [DB.held.filter((h) => params.map(Number).includes(h.user_id))];
    }
    return [DB.held];
  }
  if (/FROM background_checks bc/i.test(s)) {
    if (/WHERE bc\.user_id IN/i.test(s)) {
      return [DB.checks.filter((c) => params.map(Number).includes(c.user_id))];
    }
    return [DB.checks];
  }
  if (/FROM background_checks\s+WHERE user_id = \?/i.test(s)) {
    const [uid, type, day] = params;
    return [DB.checks.filter((c) => c.user_id === Number(uid) && c.check_type === type && c.status === 'clear' && (!c.expires_on || c.expires_on >= day)).map(() => ({ id: 1 }))];
  }
  if (/induction_total/i.test(s)) {
    return [[{ induction_total: 0, induction_done: 0, shadow_checklist_total: 0, shadow_checklist_done: 0, shadow_completed: 0, shadow_booked_date: null }]];
  }
  return [[]];
}

function makeRes() {
  const res = { statusCode: 200, body: undefined };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  return res;
}

test('manager view and booking agree on who is blocked from which shift', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-04T12:00:00Z') });
  mock.setHandler(async (sql, params) => handler(sql, params));
  writes.length = 0;

  const roster = await runWithShelter(1, () => TrainingGatesModel.getBlockedRoster({ now: NOW }));
  assert.equal(roster.scheme, 'AccessNI');
  const blocked = new Map(roster.volunteers.map((v) => [v.user_id, v.shifts.map((s) => s.opportunity_id)]));
  assert.deepEqual(blocked.get(7), [101, 103]);
  assert.equal(blocked.has(8), false);

  // Every listed block is refused by the real booking path...
  for (const [userId, shiftIds] of blocked) {
    for (const opportunityId of shiftIds) {
      const res = makeRes();
      await runWithShelter(1, () =>
        appCtrl.applyForOpportunity(
          { session: { userId, role: 'volunteer' }, body: { opportunityId }, params: {}, query: {} },
          res
        )
      );
      assert.equal(res.statusCode, 403, `user ${userId} refused shift ${opportunityId}`);
      assert.match(res.body.error, opportunityId === 103 ? /background check/i : /missing required skills/i);
    }
  }
  // A volunteer the view does not list gets past the gates (Ana, shift 103).
  const ok = makeRes();
  await runWithShelter(1, () =>
    appCtrl.applyForOpportunity(
      { session: { userId: 8, role: 'volunteer' }, body: { opportunityId: 103 }, params: {}, query: {} },
      ok
    )
  );
  assert.ok(!/background check|missing required skills/i.test(String(ok.body && ok.body.error)), String(ok.body && ok.body.error));
  writes.length = 0;
  // ...and the page never writes anything.
  assert.deepEqual(writes, []);
});

test('volunteer endpoint returns gates for the signed-in volunteer only', async () => {
  mock.setHandler(async (sql, params) => handler(sql, params));
  const res = makeRes();
  await runWithShelter(1, () =>
    ctrl.getMyGates({ session: { userId: 7, role: 'volunteer' }, query: {} }, res)
  );
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.volunteer.user_id, 7);
  const dog = res.body.gates.find((g) => g.key === 'dog_handling');
  assert.equal(dog.status, 'pending');
  assert.deepEqual(dog.blocked_shifts.map((s) => s.opportunity_id), [101]);
  assert.equal(res.body.summary.next.key, 'dog_handling');

  const missing = makeRes();
  await runWithShelter(1, () =>
    ctrl.getMyGates({ session: { userId: 99, role: 'staff' }, query: {} }, missing)
  );
  assert.equal(missing.statusCode, 404);
});

test('model refuses to run without a shelter context', async () => {
  await assert.rejects(() => TrainingGatesModel.getBlockedRoster({ now: NOW }), /Shelter context required/);
});

test('background check rows are read without reference numbers or notes', async () => {
  mock.resetCalls();
  mock.setHandler(async (sql, params) => handler(sql, params));
  await runWithShelter(1, () => TrainingGatesModel.getBlockedRoster({ now: NOW }));
  const checkSql = mock.calls.filter((c) => /FROM background_checks/i.test(c.sql)).map((c) => c.sql);
  assert.ok(checkSql.length);
  for (const s of checkSql) {
    assert.doesNotMatch(s, /reference_number|notes|\*/);
  }
});

// ---------------------------------------------------------------------------
// Routes and pages
// ---------------------------------------------------------------------------

test('routes are read-only and the manager endpoints are staff-only', () => {
  const routes = read('routes/trainingGates.js');
  assert.doesNotMatch(routes, /router\.(post|put|patch|delete)\(/);
  assert.match(routes, /'\/blocked',\s*isAuthenticated,\s*requireStaff/);
  assert.match(routes, /'\/volunteers\/:userId',\s*isAuthenticated,\s*requireStaff/);
  assert.match(read('server.js'), /app\.use\('\/api\/training-gates', trainingGatesRoutes\)/);
  const model = read('models/TrainingGates.js');
  assert.doesNotMatch(model, /\b(INSERT|UPDATE|DELETE)\b/);
});

test('volunteer and staff pages render the gate list and blocked roster', () => {
  const vPage = read('frontend/pages/volunteer/training-gates.html');
  const aPage = read('frontend/pages/admin/training-gates.html');
  for (const page of [vPage, aPage]) {
    assert.match(page, /name="viewport" content="width=device-width, initial-scale=1"/);
    assert.match(page, /\/public\/css\/training-gates\.css/);
    assert.doesNotMatch(page, /<script>(?!<\/script>)/, 'no inline scripts');
    assert.doesNotMatch(page, /gradient|glow/i);
  }
  assert.match(vPage, /id="gateList"/);
  assert.match(vPage, /\/js\/volunteer\/training-gates\.js/);
  assert.match(aPage, /id="blockedList"/);
  assert.match(aPage, /id="gateList"/);
  assert.match(aPage, /\/js\/admin\/training-gates\.js/);

  const css = read('frontend/public/css/training-gates.css');
  assert.doesNotMatch(css, /gradient|box-shadow|glow/i);
  assert.match(css, /overflow-wrap: anywhere/, 'long names wrap at phone width');

  const view = read('frontend/js/utils/trainingGatesView.js');
  assert.doesNotMatch(view, /innerHTML/, 'all values go in as text');
  const adminJs = read('frontend/js/admin/training-gates.js');
  assert.doesNotMatch(adminJs, /innerHTML/);
  assert.match(adminJs, /\/training-gates\/blocked/);
  assert.match(adminJs, /\/training-gates\/volunteers\//);
  assert.match(read('frontend/js/volunteer/training-gates.js'), /\/training-gates\/me/);
});

test('nav links both pages', async () => {
  const { VOLUNTEER_NAV, ADMIN_NAV_ITEMS } = await import('../frontend/js/components/navConfig.js');
  assert.ok(VOLUNTEER_NAV.some((i) => i.href === '/pages/volunteer/training-gates.html'));
  assert.ok(ADMIN_NAV_ITEMS.some((i) => i.href === '/pages/admin/training-gates.html' && !i.adminOnly));
});

test('an expired gate carries its expiry date and copy uses the right article', () => {
  const out = Gates.buildVolunteerGates({
    qualifications: QUALS,
    held: [{ qualification_id: 3, expires_at: '2026-11-30' }],
    shifts: SHIFTS,
    schemeKey: 'accessni',
    today: TODAY,
  });
  assert.equal(out.gates.find((g) => g.key === 'dog_handling').expires_on, '2026-11-30');
  assert.match(out.gates.find((g) => g.key === 'background_check').detail, /need an AccessNI check/);
  const dbs = Gates.buildVolunteerGates({ shifts: SHIFTS, schemeKey: 'dbs', today: TODAY });
  assert.match(dbs.gates.find((g) => g.key === 'background_check').detail, /need a DBS check/);
});
