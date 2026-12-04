'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { validateBody } = require('../middleware/validate');
const { bodies } = require('../validation/bodies');
const { getSessionStatus } = require('../controllers/authController');
const { pool } = require('../config/database');

const ROOT = path.join(__dirname, '..');
const FRONTEND = path.join(ROOT, 'frontend');

function walkFiles(dir, extRe) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full, extRe));
    else if (extRe.test(entry.name)) out.push(full);
  }
  return out;
}

function runMiddleware(middleware, req) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 0,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(payload) {
        resolve({ status: this.statusCode, body: payload });
      },
    };
    middleware(req, res, () => resolve({ status: 0, next: true }));
  });
}

function mockRes() {
  const headers = {};
  return {
    statusCode: 0,
    body: null,
    headers,
    set(name, value) {
      headers[String(name).toLowerCase()] = value;
      return this;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

test('SL-QA-01: profile validation accepts marketing_consent from complete-profile form', async () => {
  for (const marketing_consent of [0, 1, false, true]) {
    const req = {
      body: {
        date_of_birth: '1995-05-10',
        address: '10 Test Lane',
        emergency_contact_name: 'Pat Tester',
        emergency_contact_relationship: 'Partner',
        emergency_contact_phone: '07700 900456',
        skills: 'Dog walking',
        availability: 'Weekends',
        marketing_consent,
        custom_fields: {},
        tag_ids: [],
        home_type: null,
        max_foster_size: null,
        foster_notes: null,
        has_garden: 0,
        garden_secure: 0,
        has_other_dogs: 0,
        has_other_cats: 0,
        has_children_under_16: 0,
        can_medicate: 0,
      },
    };
    const result = await runMiddleware(validateBody(bodies.profile), req);
    assert.equal(result.next, true, `expected profile body with marketing_consent=${marketing_consent} to pass`);
  }
});

test('SL-QA-01: GET /api/auth/session returns 200 without DB hit when signed out or in kiosk mode', async () => {
  const origExecute = pool.execute;
  let dbCalls = 0;
  pool.execute = async () => {
    dbCalls += 1;
    return [[]];
  };
  try {
    const anonRes = mockRes();
    await getSessionStatus({ session: {} }, anonRes);
    assert.equal(anonRes.statusCode, 200);
    assert.equal(anonRes.headers['cache-control'], 'no-store');
    assert.deepEqual(anonRes.body, { authenticated: false, kiosk: false, user: null });

    const kioskRes = mockRes();
    await getSessionStatus({ session: { userId: 1, kioskMode: true } }, kioskRes);
    assert.equal(kioskRes.statusCode, 200);
    assert.equal(kioskRes.headers['cache-control'], 'no-store');
    assert.deepEqual(kioskRes.body, { authenticated: false, kiosk: true, user: null });

    assert.equal(dbCalls, 0);
  } finally {
    pool.execute = origExecute;
  }
});

test('SL-QA-01: GET /api/auth/session returns safe user when signed in', async () => {
  const origExecute = pool.execute;
  pool.execute = async () => [[
    {
      user_id: 2,
      first_name: 'Alex',
      last_name: 'Jenkins',
      name: 'Alex Jenkins',
      email: 'alex@example.test',
      role: 'volunteer',
      created_at: '2026-09-01 10:00:00',
      privacy_notice_version: '2026-04',
    },
  ]];
  try {
    const res = mockRes();
    await getSessionStatus({ session: { userId: 2 } }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.equal(res.body.authenticated, true);
    assert.equal(res.body.kiosk, false);
    assert.equal(res.body.user.user_id, 2);
    assert.equal(res.body.user.password, undefined);
  } finally {
    pool.execute = origExecute;
  }
});

test('SL-QA-01: every HTML page script src and stylesheet href points to a real frontend file', () => {
  const htmlFiles = walkFiles(FRONTEND, /\.html$/);
  const allowedServerRoutes = new Set([
    '/',
    '/launch',
    '/kiosk',
    '/login',
    '/register',
    '/apply',
    '/privacy',
    '/accessibility',
    '/opportunities',
  ]);
  const broken = [];
  for (const file of htmlFiles) {
    const rel = path.relative(ROOT, file);
    const html = fs.readFileSync(file, 'utf8');
    for (const m of html.matchAll(/(?:src|href)="(\/[^"#?]*)"/g)) {
      const target = m[1];
      if (
        allowedServerRoutes.has(target) ||
        target.startsWith('/api/') ||
        target.startsWith('/s/') ||
        target.startsWith('/platform/')
      ) {
        continue;
      }
      if (!fs.existsSync(path.join(FRONTEND, target))) {
        broken.push(`${rel} -> ${target}`);
      }
    }
  }
  assert.deepEqual(broken, []);
});

test('SL-QA-01: no frontend JS redirects to non-existent /pages/login.html', () => {
  const jsFiles = walkFiles(path.join(FRONTEND, 'js'), /\.js$/);
  const hits = [];
  for (const file of jsFiles) {
    const src = fs.readFileSync(file, 'utf8');
    if (src.includes('/pages/login.html')) {
      hits.push(path.relative(ROOT, file));
    }
  }
  assert.deepEqual(hits, []);
});

test('SL-QA-01: no HTML or JS uses undefined table-wrap class instead of table-wrapper', () => {
  const files = walkFiles(FRONTEND, /\.(html|js)$/);
  const hits = [];
  for (const file of files) {
    const src = fs.readFileSync(file, 'utf8');
    if (/\btable-wrap\b/.test(src)) {
      hits.push(path.relative(ROOT, file));
    }
  }
  assert.deepEqual(hits, []);
});

test('SL-QA-01: email-previews.js loads brand before applying shelter brand', () => {
  const src = fs.readFileSync(path.join(FRONTEND, 'js', 'admin', 'email-previews.js'), 'utf8');
  assert.match(src, /import\s*\{[^}]*\bloadBrand\b[^}]*\bapplyShelterBrand\b[^}]*\}\s*from\s*['"]\.\.\/brand\.js['"]/);
  assert.doesNotMatch(src, /applyShelterBrand\(\)\.catch/);
});

test('SL-QA-01: every HTML page declares a favicon so browsers do not log /favicon.ico 404s', () => {
  const htmlFiles = walkFiles(FRONTEND, /\.html$/);
  const missing = [];
  for (const file of htmlFiles) {
    const html = fs.readFileSync(file, 'utf8');
    if (!/rel="icon"/.test(html)) {
      missing.push(path.relative(ROOT, file));
    }
  }
  assert.deepEqual(missing, []);
});
