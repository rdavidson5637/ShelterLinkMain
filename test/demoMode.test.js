'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { Client } = require('pg');

process.env.NODE_ENV = 'test';

const ROOT = path.join(__dirname, '..');
const mock = require('./helpers/mockDb');

const {
  DEMO_SHELTER_NAME,
  DEMO_SHELTER_SLUG,
  isProductionOrigin,
  isDemoMode,
  isFictionalDemoEmail,
  demoLoginOptions,
  resolveSetupMode,
  assertOnlyFictionalData,
} = require('../utils/demoMode');
const { getPublicConfig, getDemoInfo } = require('../controllers/publicConfigController');
const { getRobots } = require('../controllers/seoController');
const authController = require('../controllers/authController');
const appCtrl = require('../controllers/applicationController');
const { bodies } = require('../validation/bodies');
const { runDemoReset, RESET_HOUR } = require('../jobs/demoReset');
const { resetDemoData } = require('../utils/demoReset');
const { buildDayCoverage } = require('../utils/weekCoverage');

function withEnv(patch, fn) {
  const saved = {};
  for (const key of Object.keys(patch)) {
    saved[key] = process.env[key];
    if (patch[key] === undefined) delete process.env[key];
    else process.env[key] = patch[key];
  }
  const restore = () => {
    for (const [key, val] of Object.entries(saved)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
  };
  try {
    const out = fn();
    if (out && typeof out.then === 'function') {
      return out.finally(restore);
    }
    restore();
    return out;
  } catch (err) {
    restore();
    throw err;
  }
}

function makeRes() {
  const res = { statusCode: 200, body: undefined, headers: {} };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  res.send = (b) => { res.body = b; return res; };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  return res;
}

function makeReq(body = {}) {
  const session = {
    cookie: {},
    regenerate(cb) { cb(null); },
    save(cb) { cb(null); },
  };
  return {
    body,
    ip: '127.0.0.1',
    headers: { 'user-agent': 'NodeTest/1.0' },
    session,
  };
}

test('isDemoMode stays off by default and is hard-blocked on shelterlink.online', () => {
  assert.equal(isDemoMode({}), false);
  assert.equal(isDemoMode({ DEMO_MODE: 'false' }), false);
  assert.equal(isDemoMode({ DEMO_MODE: 'true', APP_URL: 'http://localhost:3000' }), true);
  assert.equal(isDemoMode({ DEMO_MODE: 'true', APP_URL: 'https://demo.shelterlink.example' }), true);
  assert.equal(isProductionOrigin({ APP_URL: 'https://shelterlink.online' }), true);
  assert.equal(isProductionOrigin({ APP_URL: 'https://www.shelterlink.online/' }), true);
  assert.equal(isDemoMode({ DEMO_MODE: 'true', APP_URL: 'https://shelterlink.online' }), false);
  assert.equal(isDemoMode({ DEMO_MODE: 'true', APP_URL: 'https://www.shelterlink.online' }), false);
});

test('DEMO_MODE requires a valid non-production HTTP origin', () => {
  for (const APP_URL of [undefined, '', 'not a url', 'ftp://localhost', 'https://shelterlink.online?x=1', 'https://www.shelterlink.online./']) {
    assert.equal(isDemoMode({ DEMO_MODE: 'true', APP_URL }), false, `must reject ${APP_URL}`);
  }
  assert.equal(isDemoMode({ DEMO_MODE: 'true', APP_URL: 'http://localhost:3000' }), true);
});

test('resolveSetupMode guards --demo against missing DEMO_MODE and live production origin', () => {
  const denied = resolveSetupMode({ args: ['--demo'], env: { NODE_ENV: 'development' } });
  assert.equal(denied.ok, false);

  const deniedProdOrigin = resolveSetupMode({
    args: ['--demo'],
    env: { NODE_ENV: 'production', DEMO_MODE: 'true', APP_URL: 'https://shelterlink.online' },
  });
  assert.equal(deniedProdOrigin.ok, false);

  const deniedProdSeed = resolveSetupMode({
    args: ['--seed'],
    env: { NODE_ENV: 'production' },
  });
  assert.equal(deniedProdSeed.ok, false);

  const okStaging = resolveSetupMode({
    args: ['--demo'],
    env: { NODE_ENV: 'staging', DEMO_MODE: 'true', APP_URL: 'https://staging.example.com' },
  });
  assert.deepEqual(okStaging, { ok: true, withSeed: false, demo: true });
  assert.equal(resolveSetupMode({ args: ['--demo', '--force'], env: {
    NODE_ENV: 'production', DEMO_MODE: 'true', APP_URL: 'https://staging.example.com',
  } }).ok, false);
});

test('demo reset never seeds when NODE_ENV is production', async () => {
  let queried = false;
  await assert.rejects(() => resetDemoData({ query() { queried = true; } }, {
    env: { NODE_ENV: 'production', DEMO_MODE: 'true', APP_URL: 'https://staging.example.com' },
  }), /Refusing to reset/);
  assert.equal(queried, false);
});

test('production public config hides configured accounts and one-click logins', () => {
  for (const DEMO_MODE of [undefined, 'true']) {
    withEnv({ NODE_ENV: 'production', DEMO_MODE, APP_URL: 'https://staging.example.com',
      DEMO_ADMIN_EMAIL: 'demo.manager@example.com', DEMO_ADMIN_PASSWORD: 'test-only-password',
      DEMO_VOLUNTEER_EMAIL: 'demo.volunteer@example.com', DEMO_VOLUNTEER_PASSWORD: 'test-only-password' }, () => {
      const res = makeRes();
      getPublicConfig({}, res);
      assert.equal(res.body.oneClickDemo, false);
      assert.deepEqual(res.body.demoLogins, []);
      assert.deepEqual(res.body.accounts, []);
    });
  }
});

test('assertOnlyFictionalData allows fictional accounts and refuses real emails', async () => {
  assert.equal(isFictionalDemoEmail('demo.manager@example.com'), true);
  assert.equal(isFictionalDemoEmail('admin@shelterlink.org'), true);
  assert.equal(isFictionalDemoEmail('real.person@charity.org.uk'), false);

  // Missing table (first build) -> ok
  await assertOnlyFictionalData({
    async query() {
      const err = new Error('no users');
      err.code = '42P01';
      throw err;
    },
  });

  // Zero real accounts -> ok
  await assertOnlyFictionalData({
    async query() {
      return { rows: [{ real_accounts: 0 }] };
    },
  });

  // Any real account -> throws
  await assert.rejects(
    () =>
      assertOnlyFictionalData({
        async query() {
          return { rows: [{ real_accounts: 1 }] };
        },
      }),
    /Refusing to rebuild/
  );
});

test('public config exposes one-click demo logins (without passwords) only in DEMO_MODE', () => {
  withEnv({ NODE_ENV: 'production', DEMO_MODE: undefined, APP_URL: 'https://shelterlink.online' }, () => {
    const res = makeRes();
    getPublicConfig({}, res);
    assert.equal(res.body.demoMode, false);
    assert.equal(res.body.oneClickDemo, false);
    assert.equal(res.body.showDemoHints, false);
    assert.deepEqual(res.body.demoLogins, []);
    assert.deepEqual(res.body.accounts, []);
  });

  withEnv({ NODE_ENV: 'development', DEMO_MODE: 'true', APP_URL: 'http://localhost:3000' }, () => {
    const res = makeRes();
    getDemoInfo({}, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.demoMode, true);
    assert.equal(res.body.oneClickDemo, true);
    assert.equal(res.body.demoShelterName, DEMO_SHELTER_NAME);
    assert.equal(res.body.demoLogins.length, 2);
    assert.deepEqual(
      res.body.demoLogins.map((d) => d.buttonLabel),
      ['Log in as demo manager', 'Log in as demo volunteer']
    );
    for (const entry of res.body.demoLogins) {
      assert.equal('password' in entry, false, 'demo logins must not expose passwords');
    }
    assert.deepEqual(res.body.accounts, []);
  });
});

test('demoLogin returns 404 outside demo mode and on shelterlink.online', async () => {
  await withEnv({ DEMO_MODE: undefined, APP_URL: 'http://localhost:3000' }, async () => {
    const res = makeRes();
    await authController.demoLogin(makeReq({ role: 'manager' }), res);
    assert.equal(res.statusCode, 404);
  });

  await withEnv({ DEMO_MODE: 'true', APP_URL: 'https://shelterlink.online' }, async () => {
    const res = makeRes();
    await authController.demoLogin(makeReq({ role: 'volunteer' }), res);
    assert.equal(res.statusCode, 404);
  });
});

test('demoLogin signs in fictional manager and volunteer accounts and rejects role mismatch', async () => {
  const managerRow = {
    user_id: 1,
    first_name: 'Jordan',
    last_name: 'Vance',
    name: 'Jordan Vance',
    email: 'demo.manager@example.com',
    password: '$2b$12$examplehash',
    role: 'admin',
    shelter_id: 1,
    privacy_notice_version: '2026-10-25',
  };
  const volunteerRow = {
    user_id: 2,
    first_name: 'Sam',
    last_name: 'Brooks',
    name: 'Sam Brooks',
    email: 'demo.volunteer@example.com',
    password: '$2b$12$examplehash',
    role: 'volunteer',
    shelter_id: 1,
    privacy_notice_version: '2026-10-25',
  };

  mock.setHandler(async (sql, params) => {
    if (/COUNT\(\*\)::int AS real_accounts/.test(sql)) return [[{ real_accounts: 0 }]];
    if (/FROM users/.test(sql)) {
      const email = String(params[0] || '').toLowerCase();
      if (email === managerRow.email) return [[managerRow]];
      if (email === volunteerRow.email) return [[volunteerRow]];
      return [[]];
    }
    if (/SELECT status FROM shelters/.test(sql)) return [[{ status: 'active' }]];
    if (/UPDATE users SET last_login/.test(sql)) return [{ affectedRows: 1 }];
    return [[]];
  });

  await withEnv({ DEMO_MODE: 'true', APP_URL: 'http://localhost:3000' }, async () => {
    const reqM = makeReq({ role: 'manager' });
    const resM = makeRes();
    await authController.demoLogin(reqM, resM);
    assert.equal(resM.statusCode, 200);
    assert.equal(resM.body.email, 'demo.manager@example.com');
    assert.equal(resM.body.role, 'admin');
    assert.equal(reqM.session.userId, 1);

    const reqV = makeReq({ role: 'volunteer' });
    const resV = makeRes();
    await authController.demoLogin(reqV, resV);
    assert.equal(resV.statusCode, 200);
    assert.equal(resV.body.email, 'demo.volunteer@example.com');
    assert.equal(resV.body.role, 'volunteer');
    assert.equal(reqV.session.userId, 2);
  });

  // Role mismatch: if demo.volunteer@example.com were somehow admin, refuse
  mock.setHandler(async (sql) => {
    if (/COUNT\(\*\)::int AS real_accounts/.test(sql)) return [[{ real_accounts: 0 }]];
    if (/FROM users/.test(sql)) return [[{ ...volunteerRow, role: 'admin' }]];
    return [[]];
  });
  await withEnv({ DEMO_MODE: 'true', APP_URL: 'http://localhost:3000' }, async () => {
    const res = makeRes();
    await authController.demoLogin(makeReq({ role: 'volunteer' }), res);
    assert.equal(res.statusCode, 403);
  });
});

test('demoLogin validation accepts manager/volunteer only and rejects extra fields', () => {
  assert.equal(bodies.demoLogin.safeParse({ role: 'manager' }).success, true);
  assert.equal(bodies.demoLogin.safeParse({ role: 'volunteer' }).success, true);
  assert.equal(bodies.demoLogin.safeParse({ role: 'admin' }).success, false);
  assert.equal(bodies.demoLogin.safeParse({ role: 'manager', extra: true }).success, false);
});

test('robots.txt disallows indexing in DEMO_MODE and stays open outside demo mode', () => {
  withEnv({ DEMO_MODE: 'true', APP_URL: 'http://localhost:3000' }, () => {
    const res = makeRes();
    getRobots({}, res);
    assert.equal(res.body, 'User-agent: *\nDisallow: /\n');
  });

  withEnv({ DEMO_MODE: undefined, APP_URL: 'https://shelterlink.online' }, () => {
    const res = makeRes();
    getRobots({}, res);
    assert.match(res.body, /Allow: \//);
  });
});

test('isWithinCheckInWindow allows same-day check-in in DEMO_MODE while keeping strict 1h window otherwise', () => {
  const shiftStart = new Date(2026, 11, 4, 9, 0, 0);
  const earlySameDay = new Date(2026, 11, 4, 0, 30, 0);
  const nextDay = new Date(2026, 11, 5, 0, 5, 0);

  withEnv({ DEMO_MODE: undefined }, () => {
    assert.equal(appCtrl.isWithinCheckInWindow(shiftStart, earlySameDay), false);
  });
  withEnv({ DEMO_MODE: 'true', APP_URL: 'http://localhost:3000' }, () => {
    assert.equal(appCtrl.isWithinCheckInWindow(shiftStart, earlySameDay), true);
    assert.equal(appCtrl.isWithinCheckInWindow(shiftStart, nextDay), false);
  });
});

test('demoReset job skips outside demo mode and outside reset hour', async () => {
  const skippedMode = await runDemoReset(new Date('2026-12-04T03:15:00Z'), {
    env: { DEMO_MODE: 'false' },
    pool: { query() { throw new Error('should not query'); } },
  });
  assert.equal(skippedMode, 'skipped:not_demo_mode');

  const skippedHour = await runDemoReset(new Date('2026-12-04T12:15:00Z'), {
    env: { DEMO_MODE: 'true', APP_URL: 'http://localhost:3000' },
    pool: { query() { throw new Error('should not query'); } },
  });
  assert.equal(skippedHour, 'skipped:not_reset_hour');
  assert.equal(RESET_HOUR, 3);
});

test('demo UI markup, photo placeholder, and login buttons follow DESIGN-BRIEF (no stock photos or emoji)', () => {
  const loginJs = fs.readFileSync(path.join(ROOT, 'frontend/js/login.js'), 'utf8');
  const brandJs = fs.readFileSync(path.join(ROOT, 'frontend/js/brand.js'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'frontend/public/css/custom.css'), 'utf8');

  assert.match(loginJs, /\/auth\/demo-login/);
  assert.match(loginJs, /data-demo-login-role/);
  assert.match(brandJs, /demoModeBanner/);
  assert.match(brandJs, /hero-photo-note/);
  assert.match(brandJs, /tryInFive/);
  assert.match(css, /\.demo-banner\b/);
  assert.match(css, /\.demo-login-button\b/);
  assert.equal(demoLoginOptions({ DEMO_MODE: 'true', APP_URL: 'http://localhost:3000' }).length, 2);
});

// ---------------------------------------------------------------------------
// Live Postgres check: seeds Crosskennan Demo Shelter in a throwaway local DB
// and verifies the exact counts required by SL-NEXT-10 (skips if no local PG).
// ---------------------------------------------------------------------------
const DEMO_DB_NAME = 'shelterlink_demo_seed_check';

function maintenanceUrl() {
  const raw =
    process.env.DB_ROLES_CHECK_DATABASE_URL ||
    process.env.TENANT_DATABASE_URL ||
    'postgresql://postgres@127.0.0.1:5432/postgres';
  const url = new URL(raw);
  if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') {
    throw new Error('Refusing to run demo seed check against a non-local database.');
  }
  url.pathname = '/postgres';
  return url.toString();
}

function demoTargetUrl() {
  const url = new URL(maintenanceUrl());
  url.pathname = `/${DEMO_DB_NAME}`;
  return url.toString();
}

async function withPgClient(url, fn) {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

function runSetupDemo(targetUrl) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'scripts/setup-db.js'), '--demo'], {
      cwd: ROOT,
      env: {
        ...process.env,
        NODE_ENV: 'development',
        DEMO_MODE: 'true',
        APP_URL: 'http://localhost:3000',
        DATABASE_URL: targetUrl,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (c) => { output += c.toString('utf8'); });
    child.stderr.on('data', (c) => { output += c.toString('utf8'); });
    child.on('error', reject);
    child.on('exit', (code) => resolve({ code, output }));
  });
}

test('live DB: db:demo seeds Crosskennan Demo Shelter with 12 open shifts over 7 days, 6 qualified volunteers, and 2 short shifts', { timeout: 120000 }, async (t) => {
  const maint = maintenanceUrl();
  const target = demoTargetUrl();
  try {
    await withPgClient(maint, async (c) => { await c.query('SELECT 1'); });
  } catch (err) {
    t.skip(`No local Postgres reachable (${err.code || err.message})`);
    return;
  }

  try {
    await withPgClient(maint, async (c) => {
      await c.query(`DROP DATABASE IF EXISTS ${DEMO_DB_NAME}`);
      await c.query(`CREATE DATABASE ${DEMO_DB_NAME}`);
    });

    const res = await runSetupDemo(target);
    assert.equal(res.code, 0, `setup-db --demo failed:\n${res.output}`);

    await withPgClient(target, async (c) => {
      // 1. Shelter identity and instant booking policy
      const { rows: shelters } = await c.query('SELECT id, name, slug, status FROM shelters WHERE id = 1');
      assert.equal(shelters.length, 1);
      assert.equal(shelters[0].name, DEMO_SHELTER_NAME);
      assert.equal(shelters[0].slug, DEMO_SHELTER_SLUG);
      assert.equal(shelters[0].status, 'active');

      const { rows: policy } = await c.query('SELECT booking_mode FROM shelter_booking_policy WHERE shelter_id = 1');
      assert.equal(policy[0]?.booking_mode, 'instant');

      // 2. 6 demo volunteers, all fictional @example.com, all approved, all qualified
      const { rows: volunteers } = await c.query(`
        SELECT u.user_id, u.email, vp.approved,
               COUNT(vq.qualification_id)::int AS qual_count
          FROM users u
          JOIN volunteer_profiles vp ON vp.user_id = u.user_id
          LEFT JOIN volunteer_qualifications vq ON vq.user_id = u.user_id
         WHERE u.role = 'volunteer'
         GROUP BY u.user_id, u.email, vp.approved
         ORDER BY u.user_id
      `);
      assert.equal(volunteers.length, 6, 'expected exactly 6 demo volunteers');
      for (const v of volunteers) {
        assert.ok(isFictionalDemoEmail(v.email), `expected fictional email: ${v.email}`);
        assert.equal(Number(v.approved), 1, `expected approved volunteer: ${v.email}`);
        assert.ok(v.qual_count >= 1, `expected at least 1 qualification for ${v.email}`);
      }

      // 3. 12 open shifts across the next 7 days (kennels, cattery, dog walking)
      const { rows: shifts } = await c.query(`
        SELECT o.opportunity_id, o.title, o.start_date::date AS shift_day,
               o.max_volunteers, o.is_urgent, o.check_in_code,
               COUNT(a.application_id) FILTER (WHERE a.status IN ('accepted', 'approved'))::int AS spots_filled
          FROM opportunities o
          LEFT JOIN applications a ON a.opportunity_id = o.opportunity_id
         WHERE o.status = 'open'
           AND o.start_date::date >= CURRENT_DATE
           AND o.start_date::date <= CURRENT_DATE + INTERVAL '6 days'
         GROUP BY o.opportunity_id
         ORDER BY o.start_date ASC, o.opportunity_id ASC
      `);
      assert.equal(shifts.length, 12, 'expected exactly 12 open shifts over the next 7 days');

      const titles = shifts.map((s) => s.title.toLowerCase());
      assert.ok(titles.some((x) => x.includes('kennel')), 'expected kennel shifts');
      assert.ok(titles.some((x) => x.includes('cattery')), 'expected cattery shifts');
      assert.ok(titles.some((x) => x.includes('dog walking')), 'expected dog walking shifts');

      // Every open shift has open places and a check-in code
      for (const s of shifts) {
        assert.ok(s.spots_filled < s.max_volunteers, `shift ${s.opportunity_id} should have open places`);
        assert.ok(s.check_in_code && s.check_in_code.length === 6, `shift ${s.opportunity_id} needs check-in code`);
      }

      // 4. Exactly 2 shifts already short (filled / max < 0.5 and marked urgent)
      const shortShifts = shifts.filter(
        (s) => s.spots_filled > 0 && s.spots_filled / s.max_volunteers < 0.5
      );
      assert.equal(shortShifts.length, 2, 'expected exactly 2 short shifts');
      assert.ok(shortShifts.every((s) => Number(s.is_urgent) === 1), 'both short shifts should be marked urgent');

      // Day 0 coverage shows up as 'short' in weekCoverage
      const todayShifts = shifts.filter(
        (s) => new Date(s.shift_day).toISOString().slice(0, 10) === new Date(shifts[0].shift_day).toISOString().slice(0, 10)
      );
      const day0Cov = buildDayCoverage({ date: 'today', opportunities: todayShifts });
      assert.equal(day0Cov.level, 'short', 'today coverage should light up as short');

      // 5. assertOnlyFictionalData passes on demo DB and refuses once a real email exists
      await assertOnlyFictionalData(c);
      await c.query(
        `INSERT INTO users (shelter_id, first_name, last_name, name, email, password, role)
         VALUES (1, 'Real', 'Person', 'Real Person', 'real@charity.org.uk', 'x', 'volunteer')`
      );
      await assert.rejects(() => assertOnlyFictionalData(c), /Refusing to rebuild/);
      let accountLookups = 0;
      mock.setHandler(async (sql) => {
        if (!/COUNT\(\*\)::int AS real_accounts/.test(sql)) accountLookups += 1;
        const result = await c.query(sql);
        return [result.rows];
      });
      await withEnv({ NODE_ENV: 'development', DEMO_MODE: 'true', APP_URL: 'http://localhost:3000' }, async () => {
        const login = makeRes();
        await authController.demoLogin(makeReq({ role: 'manager' }), login);
        assert.equal(login.statusCode, 403);
        assert.equal(accountLookups, 0, 'the account lookup must not run on a mixed database');
      });
    });
  } finally {
    await withPgClient(maint, async (c) => {
      await c.query(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
        [DEMO_DB_NAME]
      );
      await c.query(`DROP DATABASE IF EXISTS ${DEMO_DB_NAME}`);
    }).catch(() => {});
  }
});

test('demoLogin refuses when NODE_ENV=production even with DEMO_MODE on a non-live origin', async () => {
  mock.setHandler(async () => [[]]);
  await withEnv({ NODE_ENV: 'production', DEMO_MODE: 'true', APP_URL: 'https://staging.example.com' }, async () => {
    const res = makeRes();
    await authController.demoLogin(makeReq({ role: 'manager' }), res);
    assert.equal(res.statusCode, 404);
    assert.deepEqual(demoLoginOptions(), []);
  });
});

test('demoLogin refuses when the database holds any real account', async () => {
  let looked = false;
  mock.setHandler(async (sql) => {
    if (/COUNT\(\*\)::int AS real_accounts/.test(sql)) return [[{ real_accounts: 3 }]];
    if (/FROM users/.test(sql)) {
      looked = true;
      return [[{ user_id: 1, email: 'demo.manager@example.com', role: 'admin', shelter_id: 1 }]];
    }
    return [[]];
  });
  await withEnv({ NODE_ENV: 'development', DEMO_MODE: 'true', APP_URL: 'http://localhost:3000' }, async () => {
    const res = makeRes();
    await authController.demoLogin(makeReq({ role: 'manager' }), res);
    assert.equal(res.statusCode, 403);
    assert.equal(looked, false, 'no account is loaded once real accounts are seen');
  });
});

test('demoLogin fails closed when the real-account count cannot be read', async () => {
  mock.setHandler(async () => [[]]);
  await withEnv({ NODE_ENV: 'development', DEMO_MODE: 'true', APP_URL: 'http://localhost:3000' }, async () => {
    const res = makeRes();
    await authController.demoLogin(makeReq({ role: 'manager' }), res);
    assert.equal(res.statusCode, 403);
  });
});
