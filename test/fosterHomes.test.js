'use strict';

// SL-DAY-25: per-shelter foster home offers (home type, other pets, animals
// they can take), staff review and approval per shelter, and direct placement
// recording against an animal with start and end dates. Tenant-scoped,
// audit-logged, volunteer sees only their own record. Email only; no SMS.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

process.env.NODE_ENV = 'test';

const mock = require('./helpers/mockDb');

for (const mod of [
  '../models/Foster',
  '../models/AuditLog',
  '../controllers/fosterController',
  '../middleware/auditLog',
  '../validation/bodies',
]) {
  const resolved = require.resolve(mod);
  delete require.cache[resolved];
}

const Foster = require('../models/Foster');
const fosterCtrl = require('../controllers/fosterController');
const { inferFromRequest } = require('../middleware/auditLog');
const { bodies } = require('../validation/bodies');
const { TENANT_TABLES, runWithShelter } = require('../utils/shelterContext');

const ROOT = path.join(__dirname, '..');
const MIGRATION = fs.readFileSync(
  path.join(ROOT, 'database/075_foster_homes.pg.sql'),
  'utf8'
);
const SCHEMA = fs.readFileSync(path.join(ROOT, 'database/schema.pg.sql'), 'utf8');
const SETUP_DB = fs.readFileSync(path.join(ROOT, 'scripts/setup-db.js'), 'utf8');
const ROUTES = fs.readFileSync(path.join(ROOT, 'routes/fosters.js'), 'utf8');
const CONTROLLER = fs.readFileSync(path.join(ROOT, 'controllers/fosterController.js'), 'utf8');
const VOL_HTML = fs.readFileSync(path.join(ROOT, 'frontend/pages/volunteer/foster.html'), 'utf8');
const VOL_JS = fs.readFileSync(path.join(ROOT, 'frontend/js/volunteer/foster.js'), 'utf8');
const ADMIN_HTML = fs.readFileSync(path.join(ROOT, 'frontend/pages/admin/fosters.html'), 'utf8');
const ADMIN_JS = fs.readFileSync(path.join(ROOT, 'frontend/js/admin/fosters.js'), 'utf8');
const CSS = fs.readFileSync(path.join(ROOT, 'frontend/public/css/custom.css'), 'utf8');

function makeRes() {
  const res = { statusCode: 200, body: undefined, locals: {} };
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
    session: { userId: 10, role: 'volunteer' },
    body: {},
    params: {},
    query: {},
    method: 'GET',
    originalUrl: '/api/fosters/my-home',
    ...overrides,
  };
}

test('migration 075 creates foster_homes with RLS, cross-shelter trigger, and backfill', () => {
  assert.match(MIGRATION, /CREATE TABLE IF NOT EXISTS foster_homes/);
  assert.match(MIGRATION, /UNIQUE \(shelter_id, user_id\)/);
  assert.match(MIGRATION, /animals_can_take_json/);
  assert.match(MIGRATION, /other_pets/);
  assert.match(MIGRATION, /ENABLE ROW LEVEL SECURITY/);
  assert.match(MIGRATION, /tenant_isolation/);
  assert.match(MIGRATION, /assert_same_shelter/);
  assert.match(MIGRATION, /GRANT SELECT, INSERT, UPDATE, DELETE ON foster_homes TO shelterlink_tenant/);
  assert.match(MIGRATION, /INSERT INTO foster_homes[\s\S]*FROM volunteer_profiles/);
  assert.match(SCHEMA, /CREATE TABLE foster_homes/);
  assert.match(SCHEMA, /DROP TABLE IF EXISTS[\s\S]*foster_homes/);
  assert.match(SETUP_DB, /075_foster_homes\.pg\.sql/);
  assert.ok(TENANT_TABLES.includes('foster_homes'));
});

test('upsertHomeOffer requires shelter context, validates home type and animals, and syncs profile', async () => {
  await assert.rejects(
    () =>
      Foster.upsertHomeOffer(10, {
        home_type: 'house',
        animals_can_take: ['dog'],
      }),
    (err) => err.status === 403 && /Shelter context is missing/.test(err.message)
  );

  await runWithShelter(2, async () => {
    await assert.rejects(
      () => Foster.upsertHomeOffer(10, { home_type: 'boat', animals_can_take: ['dog'] }),
      (err) => err.status === 400
    );
    await assert.rejects(
      () => Foster.upsertHomeOffer(10, { home_type: 'house', animals_can_take: [] }),
      (err) => err.status === 400 && /at least one animal type/i.test(err.message)
    );
  });

  mock.resetCalls();
  mock.setHandler(async (sql) => {
    if (/SELECT id, status FROM foster_homes/i.test(sql)) return [[]];
    if (/INSERT INTO foster_homes/i.test(sql)) return [{ insertId: 12 }];
    if (/UPDATE volunteer_profiles/i.test(sql)) return [{ affectedRows: 1 }];
    if (/FROM foster_homes fh/i.test(sql)) {
      return [[
        {
          id: 12,
          shelter_id: 2,
          user_id: 10,
          home_type: 'house',
          has_garden: 1,
          garden_secure: 1,
          has_other_dogs: 1,
          has_other_cats: 0,
          other_pets: 'One calm lurcher',
          has_children_under_16: 0,
          can_medicate: 1,
          max_foster_size: 'large',
          animals_can_take_json: '["dog","small_animal"]',
          notes: 'Work from home',
          status: 'pending',
          review_notes: 'SECRET STAFF NOTE',
          reviewed_by: 99,
        },
      ]];
    }
    return [[]];
  });

  const home = await runWithShelter(2, () =>
    Foster.upsertHomeOffer(10, {
      home_type: 'house',
      has_garden: 1,
      garden_secure: 1,
      has_other_dogs: 1,
      has_other_cats: 0,
      other_pets: 'One calm lurcher',
      has_children_under_16: 0,
      can_medicate: 1,
      max_foster_size: 'large',
      animals_can_take: ['dog', 'small_animal', 'dog'],
      notes: 'Work from home',
    })
  );

  assert.equal(home.shelter_id, 2);
  assert.equal(home.user_id, 10);
  assert.equal(home.status, 'pending');
  assert.equal(home.foster_approved, false);
  assert.deepEqual(home.animals_can_take, ['dog', 'small_animal']);
  assert.equal(home.other_pets, 'One calm lurcher');
  // Volunteer view must never expose staff-only review_notes or reviewed_by.
  assert.equal(home.review_notes, undefined);
  assert.equal(home.reviewed_by, undefined);

  const insertCall = mock.calls.find((c) => /INSERT INTO foster_homes/i.test(c.sql));
  assert.equal(insertCall.params[0], 2);
  assert.equal(insertCall.params[1], 10);
  assert.ok(mock.calls.some((c) => /UPDATE volunteer_profiles/i.test(c.sql)));
});

test('fosterHomeOffer body schema rejects privilege escalation fields', () => {
  const ok = bodies.fosterHomeOffer.safeParse({
    home_type: 'flat',
    animals_can_take: ['cat'],
    has_other_cats: 1,
    other_pets: 'Two indoor cats',
  });
  assert.equal(ok.success, true);

  for (const extra of [
    { status: 'approved' },
    { foster_approved: 1 },
    { user_id: 99 },
    { shelter_id: 3 },
    { review_notes: 'self approved' },
  ]) {
    const res = bodies.fosterHomeOffer.safeParse({
      home_type: 'flat',
      animals_can_take: ['cat'],
      ...extra,
    });
    assert.equal(res.success, false, `must reject ${Object.keys(extra)[0]}`);
  }
});

test('volunteer sees only their own record and cannot access staff review or placement endpoints', async () => {
  mock.resetCalls();
  mock.setHandler(async (sql, params) => {
    if (/FROM foster_homes fh/i.test(sql)) {
      // Must query with the authenticated session userId (10), never another user.
      assert.equal(params[0], 1);
      assert.equal(params[1], 10);
      return [[
        {
          id: 5,
          shelter_id: 1,
          user_id: 10,
          home_type: 'flat',
          has_other_dogs: 0,
          has_other_cats: 1,
          other_pets: 'Senior cat',
          animals_can_take_json: '["cat"]',
          status: 'approved',
          review_notes: 'Private home check comment',
        },
      ]];
    }
    return [[]];
  });

  const ownRes = makeRes();
  await runWithShelter(1, () =>
    fosterCtrl.getMyFosterHome(
      makeReq({ session: { userId: 10, role: 'volunteer' }, params: { userId: '999' } }),
      ownRes
    )
  );
  assert.equal(ownRes.statusCode, 200);
  assert.equal(ownRes.body.home.user_id, 10);
  assert.equal(ownRes.body.home.review_notes, undefined);

  for (const fn of [
    fosterCtrl.listFosterHomes,
    fosterCtrl.getFosterHome,
    fosterCtrl.reviewFosterHome,
    fosterCtrl.createPlacement,
  ]) {
    const res = makeRes();
    await runWithShelter(1, () =>
      fn(
        makeReq({
          session: { userId: 10, role: 'volunteer' },
          params: { userId: '11' },
          body: { status: 'approved' },
        }),
        res
      )
    );
    assert.equal(res.statusCode, 403);
  }
});

test('volunteer offer and withdraw are audit-logged', async () => {
  const audits = [];
  mock.resetCalls();
  mock.setHandler(async (sql, params) => {
    if (/INSERT INTO audit_log/i.test(sql)) {
      audits.push({ sql, params });
      return [{ insertId: 1 }];
    }
    if (/SELECT id, status FROM foster_homes/i.test(sql)) return [[{ id: 8, status: 'withdrawn' }]];
    if (/UPDATE foster_homes/i.test(sql)) return [{ affectedRows: 1 }];
    if (/UPDATE volunteer_profiles/i.test(sql)) return [{ affectedRows: 1 }];
    if (/FROM foster_homes fh/i.test(sql)) {
      return [[
        {
          id: 8,
          shelter_id: 1,
          user_id: 10,
          home_type: 'house',
          has_other_dogs: 0,
          has_other_cats: 0,
          animals_can_take_json: '["dog"]',
          status: 'pending',
        },
      ]];
    }
    return [[]];
  });

  const saveRes = makeRes();
  await runWithShelter(1, () =>
    fosterCtrl.saveMyFosterHome(
      makeReq({
        method: 'PUT',
        originalUrl: '/api/fosters/my-home',
        body: { home_type: 'house', animals_can_take: ['dog'] },
      }),
      saveRes
    )
  );
  assert.equal(saveRes.statusCode, 200);
  assert.equal(saveRes.body.home.status, 'pending');
  assert.ok(audits.some((a) => a.params.includes('foster.home.offer')));

  const wdRes = makeRes();
  await runWithShelter(1, () =>
    fosterCtrl.withdrawMyFosterHome(
      makeReq({ method: 'POST', originalUrl: '/api/fosters/my-home/withdraw' }),
      wdRes
    )
  );
  assert.equal(wdRes.statusCode, 200);
  assert.ok(audits.some((a) => a.params.includes('foster.home.withdraw')));
});

test('staff review approves per shelter, syncs profile, audits, and returns staff notes', async () => {
  const audits = [];
  mock.resetCalls();
  mock.setHandler(async (sql, params) => {
    if (/INSERT INTO audit_log/i.test(sql)) {
      audits.push({ sql, params });
      return [{ insertId: 2 }];
    }
    if (/UPDATE foster_homes/i.test(sql)) {
      assert.equal(params[3], 4); // shelter_id = 4
      assert.equal(params[4], 15); // user_id = 15
      return [{ affectedRows: 1 }];
    }
    if (/UPDATE volunteer_profiles SET foster_approved/i.test(sql)) {
      assert.equal(params[0], 1);
      assert.equal(params[1], 15);
      return [{ affectedRows: 1 }];
    }
    if (/FROM foster_homes fh/i.test(sql)) {
      return [[
        {
          id: 31,
          shelter_id: 4,
          user_id: 15,
          first_name: 'Maya',
          last_name: 'Patel',
          email: null,
          home_type: 'house',
          has_other_dogs: 0,
          has_other_cats: 0,
          animals_can_take_json: '["dog","cat"]',
          status: 'approved',
          reviewed_by: 2,
          review_notes: 'Secure 6ft fence checked',
        },
      ]];
    }
    return [[]];
  });

  const res = makeRes();
  await runWithShelter(4, () =>
    fosterCtrl.reviewFosterHome(
      makeReq({
        session: { userId: 2, role: 'staff' },
        params: { userId: '15' },
        body: { status: 'approved', review_notes: 'Secure 6ft fence checked' },
      }),
      res
    )
  );

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.home.status, 'approved');
  assert.equal(res.body.home.foster_approved, true);
  assert.equal(res.body.home.review_notes, 'Secure 6ft fence checked');
  assert.ok(audits.some((a) => a.params.includes('foster.home.review')));
});

test('createPlacement records active and historical placements with date validation and approval check', async () => {
  // Reject end date before start date
  await runWithShelter(1, async () => {
    await assert.rejects(
      () =>
        Foster.createPlacement({
          animalId: 3,
          userId: 15,
          startedOn: '2026-12-10',
          endedOn: '2026-12-05',
        }),
      (err) => err.status === 400 && /ended_on cannot be before started_on/.test(err.message)
    );
    await assert.rejects(
      () =>
        Foster.createPlacement({
          animalId: 3,
          userId: 15,
          startedOn: '2026-12-10',
          expectedEndOn: '2026-12-01',
        }),
      (err) => err.status === 400 && /expected_end_on cannot be before started_on/.test(err.message)
    );
  });

  // Reject unapproved volunteer in this shelter
  mock.resetCalls();
  mock.setHandler(async (sql) => {
    if (/FROM animals WHERE id/i.test(sql)) return [[{ id: 3, status: 'available' }]];
    if (/SELECT status FROM foster_homes/i.test(sql)) return [[{ status: 'pending' }]];
    return [[]];
  });
  await runWithShelter(1, async () => {
    await assert.rejects(
      () =>
        Foster.createPlacement({
          animalId: 3,
          userId: 15,
          startedOn: '2026-12-01',
        }),
      (err) => err.status === 400 && /not approved to foster at this shelter/i.test(err.message)
    );
  });

  // Active placement sets animal to foster and audits via controller
  const audits = [];
  mock.resetCalls();
  mock.setHandler(async (sql, params) => {
    if (/INSERT INTO audit_log/i.test(sql)) {
      audits.push({ params });
      return [{ insertId: 5 }];
    }
    if (/FROM animals WHERE id/i.test(sql)) return [[{ id: 3, status: 'available' }]];
    if (/SELECT status FROM foster_homes/i.test(sql)) return [[{ status: 'approved' }]];
    if (/FROM foster_placements WHERE animal_id/i.test(sql)) return [[]];
    if (/INSERT INTO foster_placements/i.test(sql)) return [{ insertId: 77 }];
    if (/UPDATE animals SET status = 'foster'/i.test(sql)) return [{ affectedRows: 1 }];
    if (/FROM foster_placements fp/i.test(sql)) {
      return [[
        {
          id: 77,
          animal_id: 3,
          user_id: 15,
          started_on: '2026-12-01',
          expected_end_on: '2026-12-21',
          ended_on: null,
          status: 'active',
          animal_name: 'Pip',
          email: null,
        },
      ]];
    }
    return [[]];
  });

  const activeRes = makeRes();
  await runWithShelter(1, () =>
    fosterCtrl.createPlacement(
      makeReq({
        session: { userId: 2, role: 'staff' },
        body: {
          animal_id: 3,
          user_id: 15,
          started_on: '2026-12-01',
          expected_end_on: '2026-12-21',
          notes: 'Quiet recovery stay',
        },
      }),
      activeRes
    )
  );
  assert.equal(activeRes.statusCode, 201);
  assert.equal(activeRes.body.placement.id, 77);
  assert.equal(activeRes.body.placement.status, 'active');
  assert.ok(mock.calls.some((c) => /UPDATE animals SET status = 'foster'/i.test(c.sql)));
  assert.ok(audits.some((a) => a.params.includes('foster.placement.create')));

  // Historical placement with ended_on does NOT change animal status to foster
  mock.resetCalls();
  mock.setHandler(async (sql) => {
    if (/FROM animals WHERE id/i.test(sql)) return [[{ id: 3, status: 'available' }]];
    if (/SELECT status FROM foster_homes/i.test(sql)) return [[{ status: 'approved' }]];
    if (/INSERT INTO foster_placements/i.test(sql)) return [{ insertId: 78 }];
    if (/FROM foster_placements fp/i.test(sql)) {
      return [[
        {
          id: 78,
          animal_id: 3,
          user_id: 15,
          started_on: '2026-11-01',
          ended_on: '2026-11-14',
          status: 'ended',
          animal_name: 'Pip',
        },
      ]];
    }
    return [[]];
  });

  const past = await runWithShelter(1, () =>
    Foster.createPlacement({
      animalId: 3,
      userId: 15,
      startedOn: '2026-11-01',
      endedOn: '2026-11-14',
    })
  );
  assert.equal(past.status, 'ended');
  assert.equal(past.ended_on, '2026-11-14');
  assert.ok(!mock.calls.some((c) => /UPDATE animals SET status = 'foster'/i.test(c.sql)));
});

test('endPlacement rejects ended_on before started_on and route validates end payload', async () => {
  mock.resetCalls();
  mock.setHandler(async (sql) => {
    if (/FROM foster_placements WHERE id/i.test(sql) && /FOR UPDATE/i.test(sql)) {
      return [[{ id: 9, animal_id: 2, user_id: 5, started_on: '2026-12-10', status: 'active' }]];
    }
    return [[]];
  });

  await assert.rejects(
    () => Foster.endPlacement(9, { endedOn: '2026-12-01', status: 'ended' }),
    (err) => err.status === 400 && /ended_on cannot be before started_on/.test(err.message)
  );

  assert.match(ROUTES, /validateBody\(bodies\.fosterPlacementEnd\)/);
  assert.match(ROUTES, /validateBody\(bodies\.fosterOfferConfirm\)/);
  assert.equal(
    bodies.fosterPlacementEnd.safeParse({
      ended_on: '2026-12-20',
      status: 'ended',
      animal_status: 'available',
      notes: 'Settled well',
    }).success,
    true
  );
});

test('auditLog infers foster actions and foster code is email-only with no SMS', () => {
  assert.equal(
    inferFromRequest({ method: 'PUT', originalUrl: '/api/fosters/my-home' }).action,
    'foster.home.offer'
  );
  assert.equal(
    inferFromRequest({ method: 'POST', originalUrl: '/api/fosters/my-home/withdraw' }).action,
    'foster.home.withdraw'
  );
  assert.equal(
    inferFromRequest({ method: 'PUT', originalUrl: '/api/fosters/homes/12/review' }).action,
    'foster.home.review'
  );
  assert.equal(
    inferFromRequest({ method: 'POST', originalUrl: '/api/fosters/placements' }).action,
    'foster.placement.create'
  );
  assert.equal(
    inferFromRequest({ method: 'POST', originalUrl: '/api/fosters/placements/7/end' }).action,
    'foster.placement.end'
  );
  assert.equal(
    inferFromRequest({ method: 'PUT', originalUrl: '/api/admin/volunteers/4/foster-approval' })
      .action,
    'volunteer.foster_approval'
  );

  assert.doesNotMatch(CONTROLLER, /twilio|smsProvider|sendSms/i);
  assert.doesNotMatch(ROUTES, /twilio|sms/i);
});

test('foster UI follows design brief: no card grids, gradients, filler copy, or unescaped HTML', () => {
  for (const [name, content] of [
    ['volunteer foster.html', VOL_HTML],
    ['admin fosters.html', ADMIN_HTML],
    ['volunteer foster.js', VOL_JS],
    ['admin fosters.js', ADMIN_JS],
  ]) {
    assert.doesNotMatch(content, /linear-gradient|radial-gradient|rounded-2xl/i, name);
    assert.doesNotMatch(content, /seamless|elevate|unlock|journey|synergy|look no further/i, name);
    assert.doesNotMatch(content, /—/, `${name} must not use em dashes`);
  }
  assert.match(VOL_HTML, /animals_can_take/);
  assert.match(VOL_HTML, /other_pets/);
  assert.match(VOL_HTML, /home_type/);
  assert.match(ADMIN_HTML, /placement_started_on/);
  assert.match(ADMIN_HTML, /placement_ended_on/);
  assert.match(ADMIN_HTML, /homesList/);
  assert.match(ADMIN_JS, /escapeHtml\(p\.animal_name/);
  assert.match(ADMIN_JS, /escapeHtml\(carerName\(p\)\)/);
  assert.match(VOL_JS, /escapeHtml\(p\.animal_handling_notes\)/);
  assert.match(CSS, /\.foster-panel/);
  assert.match(CSS, /\.foster-table/);
});
