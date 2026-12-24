'use strict';

// SL-DAY-26: Staff search — one search box on staff pages finding volunteers,
// shifts, animals and events within the staff member's own shelter only
// (RLS-safe), keyboard friendly, results grouped plainly.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

process.env.NODE_ENV = 'test';

const mock = require('./helpers/mockDb');

for (const mod of [
  '../models/StaffSearch',
  '../controllers/staffSearchController',
  '../middleware/auth',
]) {
  delete require.cache[require.resolve(mod)];
}

const StaffSearch = require('../models/StaffSearch');
const { searchStaff } = require('../controllers/staffSearchController');
const { queries } = require('../validation/bodies');
const { requestCarriesShelterId } = require('../middleware/shelter');
const { runWithShelter, runWithoutShelter, TENANT_TABLES } = require('../utils/shelterContext');

const ROOT = path.join(__dirname, '..');

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function walkHtml(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkHtml(full, out);
    else if (entry.name.endsWith('.html')) out.push(full);
  }
  return out;
}

function makeRes() {
  const res = { statusCode: 200, body: undefined };
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.json = (payload) => {
    res.body = payload;
    return res;
  };
  return res;
}

function makeReq(overrides = {}) {
  return {
    session: { userId: 42, role: 'staff', shelterId: 7 },
    user: { user_id: 42, role: 'staff', shelter_id: 7 },
    query: {},
    body: {},
    params: {},
    ...overrides,
  };
}

test('StaffSearch refuses to run without an active shelter context or in bypass mode', async () => {
  mock.resetCalls();
  mock.setHandler(async () => [[], []]);
  await assert.rejects(
    () => StaffSearch.search({ q: 'dog' }),
    (err) => err && err.status === 403
  );
  await assert.rejects(
    () => runWithoutShelter(() => StaffSearch.search({ q: 'dog' })),
    (err) => err && err.status === 403
  );
  assert.equal(mock.calls.length, 0, 'no SQL runs when shelter context is missing');
});

test('StaffSearch returns empty groups without querying when query is blank or under 2 chars', async () => {
  mock.resetCalls();
  mock.setHandler(async () => [[], []]);
  const empty = await runWithShelter(7, () => StaffSearch.search({ q: '   ' }));
  const oneChar = await runWithShelter(7, () => StaffSearch.search({ q: 'a' }));

  assert.equal(mock.calls.length, 0);
  assert.equal(empty.total, 0);
  assert.equal(oneChar.total, 0);
  assert.deepEqual(oneChar.groups, {
    volunteers: [],
    shifts: [],
    animals: [],
    events: [],
  });
});

test('StaffSearch scopes all four queries to currentShelterId and returns grouped results', async () => {
  mock.resetCalls();
  mock.setHandler(async (sql) => {
    if (/FROM users u/i.test(sql)) {
      return [
        [
          {
            user_id: 11,
            first_name: 'Clara',
            last_name: 'Boyle',
            name: 'Clara Boyle',
            email: 'clara@example.org',
            phone: '028 9100 0001',
            approved: 1,
            away_until: null,
          },
        ],
      ];
    }
    if (/FROM opportunities o/i.test(sql)) {
      return [
        [
          {
            opportunity_id: 22,
            title: 'Morning kennel walk',
            location: 'Main yard',
            start_date: '2026-12-03 09:00:00',
            end_date: '2026-12-03 11:00:00',
            status: 'open',
            is_urgent: 1,
          },
        ],
      ];
    }
    if (/FROM animals a/i.test(sql)) {
      return [
        [
          {
            id: 33,
            name: 'Clover',
            species: 'dog',
            breed: 'Lurcher',
            kennel_ref: 'K4',
            status: 'available',
          },
        ],
      ];
    }
    if (/FROM shelter_events e/i.test(sql)) {
      return [
        [
          {
            id: 44,
            title: 'Winter clean-up day',
            // Always in the future, so this does not fail once a fixed date passes.
            event_date: new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10),
            location: 'Barn',
            capacity: 20,
            archived_at: null,
          },
        ],
      ];
    }
    return [[]];
  });

  const result = await runWithShelter(7, () => StaffSearch.search({ q: 'cl', limit: 8 }));

  assert.equal(mock.calls.length, 4);
  for (const call of mock.calls) {
    assert.match(call.sql, /shelter_id\s*=\s*\?/i, 'every query repeats explicit shelter_id = ?');
    assert.equal(call.params[0], 7, 'first parameter is the session shelter_id');
    assert.match(call.sql, /ESCAPE '\\'/i, 'ILIKE queries escape wildcards');
    assert.match(call.sql, /LIMIT \?/i, 'every query bounds result count');
    assert.equal(call.params[call.params.length - 1], 8, 'limit parameter is forwarded');
    const placeholderCount = (call.sql.match(/\?/g) || []).length;
    assert.equal(placeholderCount, call.params.length, 'SQL ? placeholder count matches params');
  }

  // Verify volunteer query filters out archived/anonymised/non-volunteers and never selects secrets.
  const volCall = mock.calls.find((c) => /FROM users u/i.test(c.sql));
  assert.ok(volCall);
  assert.match(volCall.sql, /u\.role\s*=\s*'volunteer'/i);
  assert.match(volCall.sql, /u\.archived_at IS NULL/i);
  assert.match(volCall.sql, /u\.anonymised_at IS NULL/i);
  assert.doesNotMatch(volCall.sql, /password|reset_token|totp_secret|ical_token/i);

  // Verify animal query does not expose staff-only notes.
  const animalCall = mock.calls.find((c) => /FROM animals a/i.test(c.sql));
  assert.ok(animalCall);
  assert.doesNotMatch(animalCall.sql, /\ba\.notes\b/i);

  assert.equal(result.total, 4);
  assert.equal(result.groups.volunteers[0].href, '/pages/admin/volunteers.html?user=11');
  assert.equal(result.groups.volunteers[0].name, 'Clara Boyle');
  assert.equal(result.groups.shifts[0].href, '/pages/admin/opportunities.html?opportunity=22');
  assert.equal(result.groups.shifts[0].is_urgent, true);
  assert.equal(result.groups.animals[0].href, '/pages/admin/animals.html?animal=33');
  assert.equal(result.groups.animals[0].kennel_ref, 'K4');
  assert.equal(result.groups.events[0].href, '/pages/admin/events.html?event=44');
  assert.equal(result.groups.events[0].status, 'upcoming');

  // All queried tables must stay registered as tenant tables for RLS enforcement.
  for (const table of ['users', 'volunteer_profiles', 'opportunities', 'animals', 'shelter_events']) {
    assert.ok(TENANT_TABLES.includes(table), `${table} must be in TENANT_TABLES`);
  }
});

test('StaffSearch escapes SQL LIKE wildcards and clamps limit', async () => {
  assert.equal(StaffSearch.escapeLike('100%_test\\x'), '100\\%\\_test\\\\x');
  assert.equal(StaffSearch.normaliseLimit(99), StaffSearch.MAX_LIMIT);
  assert.equal(StaffSearch.normaliseLimit(0), StaffSearch.DEFAULT_LIMIT);
  assert.equal(StaffSearch.normaliseLimit('bad'), StaffSearch.DEFAULT_LIMIT);
  assert.equal(StaffSearch.normaliseLimit('5'), 5);

  mock.resetCalls();
  mock.setHandler(async () => [[]]);

  await runWithShelter(3, () => StaffSearch.search({ q: '100%_walk', limit: 99 }));
  assert.equal(mock.calls.length, 4);
  assert.equal(mock.calls[0].params[1], '%100\\%\\_walk%');
  assert.equal(mock.calls[0].params[mock.calls[0].params.length - 1], StaffSearch.MAX_LIMIT);
});

test('controller enforces authentication and staff/admin role only', async () => {
  const unauthRes = makeRes();
  await searchStaff(makeReq({ session: {}, user: null }), unauthRes);
  assert.equal(unauthRes.statusCode, 401);

  const volRes = makeRes();
  await searchStaff(
    makeReq({
      session: { userId: 9, role: 'volunteer', shelterId: 1 },
      user: { user_id: 9, role: 'volunteer', shelter_id: 1 },
      query: { q: 'dog' },
    }),
    volRes
  );
  assert.equal(volRes.statusCode, 403);

  mock.resetCalls();
  mock.setHandler(async () => [[]]);

  const staffRes = makeRes();
  await runWithShelter(7, () => searchStaff(makeReq({ query: { q: 'walk' } }), staffRes));
  assert.equal(staffRes.statusCode, 200);
  assert.equal(staffRes.body.query, 'walk');
  assert.deepEqual(Object.keys(staffRes.body.groups), ['volunteers', 'shifts', 'animals', 'events']);
});

test('validation and route wiring reject shelter_id and gate /api/admin/search behind requireStaff', () => {
  assert.equal(queries.staffSearch.safeParse({ q: 'dog' }).success, true);
  assert.equal(queries.staffSearch.safeParse({ q: 'dog', limit: '5' }).success, true);
  assert.equal(queries.staffSearch.safeParse({ q: 'dog', shelter_id: '2' }).success, false);
  assert.equal(queries.staffSearch.safeParse({ q: 'x'.repeat(101) }).success, false);
  assert.equal(queries.staffSearch.safeParse({ q: 'dog', limit: 'abc' }).success, false);
  assert.equal(requestCarriesShelterId({ body: {}, query: { q: 'dog', shelter_id: '2' }, params: {} }), true);

  const adminRoutes = read('routes/admin.js');
  assert.match(
    adminRoutes,
    /router\.get\(\s*'\/search'\s*,\s*isAuthenticated\s*,\s*staffOrAdmin\s*,\s*validateQuery\(queries\.staffSearch\)\s*,\s*searchStaff\s*\)/
  );
  const serverSrc = read('server.js');
  assert.match(serverSrc, /app\.use\('\/api',\s*restrictKioskSession\)/);
  assert.match(serverSrc, /app\.use\('\/api',\s*bindShelter\)/);
});

test('frontend search helpers group plainly and handle keyboard navigation', async () => {
  const mod = await import('../frontend/js/utils/staffSearchModel.js');

  const { sections, items } = mod.flattenResultGroups({
    volunteers: [{ id: 1, name: 'Sam Reid', email: 'sam@example.org', approved: true }],
    shifts: [],
    animals: [{ id: 5, name: 'Bramble', species: 'dog', breed: 'Terrier', kennel_ref: 'K2', status: 'available' }],
    events: [{ id: 9, title: 'Open day', event_date: '2026-12-20', location: 'Main yard', status: 'upcoming' }],
  });

  assert.deepEqual(
    sections.map((s) => s.label),
    ['Volunteers', 'Animals', 'Events']
  );
  assert.equal(items.length, 3);
  assert.deepEqual(
    items.map((i) => i.optionId),
    ['staff-search-opt-0', 'staff-search-opt-1', 'staff-search-opt-2']
  );
  assert.equal(items[0].meta, 'sam@example.org');
  assert.equal(items[1].meta, 'Dog, Terrier · Kennel K2 · Available');
  assert.equal(items[2].meta, '2026-12-20 · Main yard');

  // Keyboard wrap-around transitions
  assert.equal(mod.nextActiveIndex(-1, 'ArrowDown', 3), 0);
  assert.equal(mod.nextActiveIndex(0, 'ArrowDown', 3), 1);
  assert.equal(mod.nextActiveIndex(2, 'ArrowDown', 3), 0);
  assert.equal(mod.nextActiveIndex(-1, 'ArrowUp', 3), 2);
  assert.equal(mod.nextActiveIndex(0, 'ArrowUp', 3), 2);
  assert.equal(mod.nextActiveIndex(2, 'ArrowUp', 3), 1);
  assert.equal(mod.nextActiveIndex(0, 'ArrowDown', 0), -1);

  // Typing guard protects form inputs from the / shortcut
  assert.equal(mod.isTypingTarget({ tagName: 'INPUT' }), true);
  assert.equal(mod.isTypingTarget({ tagName: 'TEXTAREA' }), true);
  assert.equal(mod.isTypingTarget({ tagName: 'SELECT' }), true);
  assert.equal(mod.isTypingTarget({ tagName: 'DIV', isContentEditable: true }), true);
  assert.equal(mod.isTypingTarget({ tagName: 'BODY' }), false);

  // Staff-only mount guard
  assert.equal(mod.isStaffRole('staff'), true);
  assert.equal(mod.isStaffRole('admin'), true);
  assert.equal(mod.isStaffRole('volunteer'), false);
  assert.equal(mod.isStaffRole(''), false);
});

test('every staff page loads adminNav + staffSearch, with accessible human-designed UI and deep links', () => {
  const adminHtmlFiles = walkHtml(path.join(ROOT, 'frontend/pages/admin'));
  assert.ok(adminHtmlFiles.length > 20, 'expected staff pages under frontend/pages/admin');
  for (const file of adminHtmlFiles) {
    const html = fs.readFileSync(file, 'utf8');
    const rel = path.relative(ROOT, file);
    assert.match(html, /\/js\/components\/adminNav\.js/, `${rel} must load adminNav.js`);
  }

  const adminNavSrc = read('frontend/js/components/adminNav.js');
  assert.match(adminNavSrc, /mountStaffSearch/);

  const staffSearchSrc = read('frontend/js/components/staffSearch.js');
  const staffSearchModelSrc = read('frontend/js/utils/staffSearchModel.js');
  assert.match(staffSearchSrc, /role', 'search'/);
  assert.match(staffSearchSrc, /role', 'combobox'/);
  assert.match(staffSearchSrc, /role', 'listbox'/);
  assert.match(staffSearchSrc, /role', 'option'/);
  assert.match(staffSearchSrc, /aria-activedescendant/);
  assert.match(staffSearchSrc, /aria-live', 'polite'/);
  assert.match(staffSearchSrc, /ArrowDown/);
  assert.match(staffSearchSrc, /ArrowUp/);
  assert.match(staffSearchSrc, /Escape/);
  assert.doesNotMatch(staffSearchSrc, /innerHTML/, 'staffSearch must not inject DB text via innerHTML');
  assert.doesNotMatch(staffSearchSrc, /createElement\('h[1-6]'\)/, 'group labels must not insert headings before h1');
  assert.doesNotMatch(staffSearchSrc, /\u2014/, 'DESIGN-BRIEF bans em dashes in UI copy');
  assert.doesNotMatch(staffSearchModelSrc, /\u2014/, 'DESIGN-BRIEF bans em dashes in UI copy');
  assert.doesNotMatch(staffSearchSrc, /twilio|sms/i, 'no SMS or paid services');

  const css = read('frontend/public/css/custom.css');
  const searchCss = css.slice(css.indexOf('/* Staff search (SL-DAY-26)'));
  assert.ok(searchCss.length > 200, 'staff search CSS block exists');
  assert.match(searchCss, /\.staff-search-panel/);
  assert.match(searchCss, /@media print/);
  assert.match(searchCss, /min-height:\s*44px/);
  assert.match(searchCss, /font-size:\s*16px/);
  assert.doesNotMatch(searchCss, /linear-gradient|radial-gradient|blur\(/i, 'no gradient blobs or glass effects');

  // All 4 destination admin pages handle deep links from staff search
  assert.match(read('frontend/js/admin/volunteers.js'), /params\.get\('user'\)/);
  assert.match(read('frontend/js/admin/opportunities.js'), /get\('opportunity'\)/);
  assert.match(read('frontend/js/admin/animals.js'), /get\('animal'\)/);
  assert.match(read('frontend/js/admin/events.js'), /get\('event'\)/);
});
