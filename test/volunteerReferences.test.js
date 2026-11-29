'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

process.env.NODE_ENV = 'test';
process.env.APP_URL = 'https://shelterlink.example';

const mock = require('./helpers/mockDb');

const emailPath = require.resolve('../utils/emailService');
const realEmailService = require('../utils/emailService');
const sentEmails = [];
require.cache[emailPath] = {
  id: emailPath,
  filename: emailPath,
  loaded: true,
  exports: {
    ...realEmailService,
    sendEmail: async (...args) => {
      sentEmails.push({ via: 'sendEmail', args });
    },
    sendReferenceRequestEmail: async (to, details) => {
      const parts = realEmailService.buildReferenceRequest(details, {
        name: 'Assisi Sanctuary',
        namePlain: 'Assisi Sanctuary',
        signoff: 'ShelterLink, Assisi Sanctuary',
        signoffPlain: 'ShelterLink, Assisi Sanctuary',
      });
      sentEmails.push({ via: 'sendReferenceRequestEmail', to, details, parts });
    },
  },
};

const Vetting = require('../models/Vetting');
const vettingCtrl = require('../controllers/vettingController');
const profileCtrl = require('../controllers/profileController');
const appCtrl = require('../controllers/applicationController');
const { inferFromRequest } = require('../middleware/auditLog');

const ROOT = path.join(__dirname, '..');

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

test('SL-DAY-27 migration 075 is additive, idempotent, and wired into schema + setup-db', () => {
  const migration = fs.readFileSync(
    path.join(ROOT, 'database/076_volunteer_reference_nominations.pg.sql'),
    'utf8'
  );
  const schema = fs.readFileSync(path.join(ROOT, 'database/schema.pg.sql'), 'utf8');
  const setup = fs.readFileSync(path.join(ROOT, 'scripts/setup-db.js'), 'utf8');

  assert.match(migration, /ADD COLUMN IF NOT EXISTS created_at/i);
  assert.match(migration, /ADD COLUMN IF NOT EXISTS requested_by/i);
  assert.match(migration, /ALTER COLUMN requested_at DROP NOT NULL/i);
  assert.match(migration, /ALTER COLUMN token_hash DROP NOT NULL/i);
  assert.match(migration, /ALTER COLUMN expires_at DROP NOT NULL/i);
  assert.match(migration, /'pending',\s*'requested',\s*'received',\s*'declined',\s*'expired'/i);
  assert.match(schema, /CHECK \(status IN \('pending','requested','received','declined','expired'\)\)/);
  assert.match(setup, /076_volunteer_reference_nominations\.pg\.sql/);
});

test('reference token TTL is 14 days', () => {
  assert.equal(Vetting.REFERENCE_TOKEN_TTL_DAYS, 14);
  assert.ok(Vetting.REFERENCE_STATUSES.has('pending'));
});

test('applicant nominating a referee saves pending row and never sends email', async () => {
  mock.resetCalls();
  sentEmails.length = 0;

  let insertedParams = null;
  mock.setHandler(async (sql, params) => {
    if (/FROM volunteer_references\s+WHERE user_id = \?/i.test(sql)) {
      return [[]];
    }
    if (/INSERT INTO volunteer_references/i.test(sql)) {
      insertedParams = params;
      return [{ insertId: 42, affectedRows: 1 }];
    }
    if (/FROM volunteer_references WHERE id = \?/i.test(sql)) {
      return [[{
        id: 42,
        user_id: 7,
        referee_name: 'Pat Lee',
        referee_email: 'pat@example.org',
        referee_relationship: 'Former manager',
        created_at: '2026-11-29T10:00:00Z',
        requested_at: null,
        expires_at: null,
        responded_at: null,
        is_suitable: null,
        comments: null,
        status: 'pending',
      }]];
    }
    return [[]];
  });

  const res = makeRes();
  await vettingCtrl.nominateMyReference(
    {
      session: { userId: 7, role: 'volunteer' },
      body: {
        referee_name: '  Pat Lee ',
        referee_email: 'PAT@Example.org ',
        referee_relationship: 'Former manager',
      },
    },
    res
  );

  assert.equal(res.statusCode, 201);
  assert.equal(res.body.reference.status, 'pending');
  assert.equal(res.body.reference.referee_name, 'Pat Lee');
  assert.equal(res.body.reference.referee_email, 'pat@example.org');
  assert.equal(res.body.reference.requested_at, null);
  assert.equal(res.body.reference.expires_at, null);
  assert.equal(res.body.reference.comments, undefined);
  assert.equal(res.body.reference.is_suitable, undefined);
  assert.deepEqual(insertedParams, [7, 'Pat Lee', 'pat@example.org', 'Former manager']);
  assert.equal(sentEmails.length, 0, 'nominating a referee must never send an email');
});

test('applicant nomination validates email and rejects duplicates', async () => {
  mock.resetCalls();
  sentEmails.length = 0;

  const badRes = makeRes();
  await vettingCtrl.nominateMyReference(
    {
      session: { userId: 7, role: 'volunteer' },
      body: { referee_name: 'Pat', referee_email: 'not-an-email' },
    },
    badRes
  );
  assert.equal(badRes.statusCode, 400);
  assert.equal(sentEmails.length, 0);

  mock.setHandler(async (sql) => {
    if (/FROM volunteer_references\s+WHERE user_id = \?/i.test(sql)) {
      return [[{
        id: 1,
        user_id: 7,
        referee_name: 'Pat',
        referee_email: 'pat@example.org',
        status: 'pending',
      }]];
    }
    return [[]];
  });
  const dupRes = makeRes();
  await vettingCtrl.nominateMyReference(
    {
      session: { userId: 7, role: 'volunteer' },
      body: { referee_name: 'Pat', referee_email: 'PAT@example.org' },
    },
    dupRes
  );
  assert.equal(dupRes.statusCode, 409);
  assert.equal(sentEmails.length, 0);
});

test('createProfile saves optional referee nomination as pending with zero emails', async () => {
  mock.resetCalls();
  sentEmails.length = 0;

  let nominated = false;
  mock.setHandler(async (sql) => {
    if (/FROM volunteer_profiles/i.test(sql)) {
      if (mock.calls.some((c) => /INSERT INTO volunteer_profiles/i.test(c.sql))) {
        return [[{ profile_id: 1, user_id: 9, availability: 'Weekends', approved: 0 }]];
      }
      return [[]];
    }
    if (/INSERT INTO volunteer_profiles/i.test(sql)) {
      return [{ insertId: 1, affectedRows: 1 }];
    }
    if (/FROM custom_fields/i.test(sql) || /FROM custom_field_values/i.test(sql) || /FROM tags/i.test(sql)) {
      return [[]];
    }
    if (/FROM volunteer_references\s+WHERE user_id = \?/i.test(sql)) {
      return [[]];
    }
    if (/INSERT INTO volunteer_references/i.test(sql)) {
      nominated = true;
      return [{ insertId: 55, affectedRows: 1 }];
    }
    if (/FROM volunteer_references WHERE id = \?/i.test(sql)) {
      return [[{
        id: 55,
        user_id: 9,
        referee_name: 'Jo Smith',
        referee_email: 'jo@example.org',
        status: 'pending',
      }]];
    }
    return [[]];
  });

  const res = makeRes();
  await profileCtrl.createProfile(
    {
      session: { userId: 9, role: 'volunteer' },
      body: {
        availability: 'Weekends',
        referee_name: 'Jo Smith',
        referee_email: 'jo@example.org',
        referee_relationship: 'Colleague',
      },
    },
    res
  );

  assert.equal(res.statusCode, 201);
  assert.equal(nominated, true);
  assert.equal(sentEmails.length, 0, 'profile submit must never email the referee');
});

test('createProfile rejects half-filled referee fields before writing profile', async () => {
  mock.resetCalls();
  mock.setHandler(async () => [[]]);

  const res = makeRes();
  await profileCtrl.createProfile(
    {
      session: { userId: 9, role: 'volunteer' },
      body: { availability: 'Weekends', referee_name: 'Jo Smith' },
    },
    res
  );

  assert.equal(res.statusCode, 400);
  assert.equal(
    mock.calls.some((c) => /INSERT INTO volunteer_profiles/i.test(c.sql)),
    false
  );
});

test('staff explicit send issues 14-day token, sends escaped email, and audits without raw token', async () => {
  mock.resetCalls();
  sentEmails.length = 0;

  let updateParams = null;
  let storedStatus = 'pending';
  mock.setHandler(async (sql, params) => {
    if (/FROM users\s+WHERE user_id = \?/i.test(sql)) {
      return [[{ user_id: 7, first_name: 'Alex', last_name: '<O&Brien>', email: 'alex@example.org' }]];
    }
    if (/FROM volunteer_references WHERE id = \?/i.test(sql)) {
      return [[{
        id: 42,
        user_id: 7,
        referee_name: 'Pat <Lee>',
        referee_email: 'pat@example.org',
        referee_relationship: 'Manager',
        created_at: '2026-11-29T10:00:00Z',
        requested_at: storedStatus === 'requested' ? '2026-11-29T10:05:00Z' : null,
        expires_at: storedStatus === 'requested' ? updateParams[2] : null,
        responded_at: null,
        is_suitable: null,
        comments: null,
        status: storedStatus,
      }]];
    }
    if (/UPDATE volunteer_references\s+SET token_hash = \?/i.test(sql)) {
      updateParams = params;
      storedStatus = 'requested';
      return [{ affectedRows: 1 }];
    }
    if (/INSERT INTO audit_log/i.test(sql)) {
      return [{ insertId: 1, affectedRows: 1 }];
    }
    return [[]];
  });

  const before = Date.now();
  const res = makeRes();
  await vettingCtrl.sendReferenceRequest(
    {
      session: { userId: 1, role: 'staff' },
      user: { role: 'staff' },
      params: { userId: '7', id: '42' },
      body: {},
    },
    res
  );
  const after = Date.now();

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.link_sent, true);
  assert.equal(res.body.reference.status, 'requested');

  // Expiry is 14 days from send time.
  const expiresMs = new Date(updateParams[2]).getTime();
  const fourteenDaysMs = 14 * 24 * 60 * 60 * 1000;
  assert.ok(expiresMs >= before + fourteenDaysMs - 2000 && expiresMs <= after + fourteenDaysMs + 2000);

  // Email sent once with escaped HTML and a tokenised link whose hash matches DB.
  assert.equal(sentEmails.length, 1);
  const sent = sentEmails[0];
  assert.equal(sent.to, 'pat@example.org');
  const tokenMatch = /token=([a-f0-9]{64})/.exec(sent.details.link);
  assert.ok(tokenMatch, 'email link includes 64-hex token');
  const rawToken = tokenMatch[1];
  assert.equal(updateParams[0], Vetting.hashToken(rawToken), 'DB stores sha256 hash, never raw token');
  assert.match(sent.parts.html, /Pat &lt;Lee&gt;/);
  assert.match(sent.parts.html, /Alex &lt;O&amp;Brien&gt;/);
  assert.equal(sent.parts.html.includes('Pat <Lee>'), false);

  // Audit row recorded without raw token.
  const auditCall = mock.calls.find((c) => /INSERT INTO audit_log/i.test(c.sql));
  assert.ok(auditCall);
  assert.equal(auditCall.params[1], 'volunteer.reference.send');
  assert.equal(JSON.stringify(auditCall.params).includes(rawToken), false);
});

test('staff send forbids volunteers and rejects already-sent references with 409', async () => {
  mock.resetCalls();
  sentEmails.length = 0;

  const forbidden = makeRes();
  await vettingCtrl.sendReferenceRequest(
    {
      session: { userId: 7, role: 'volunteer' },
      user: { role: 'volunteer' },
      params: { userId: '7', id: '42' },
    },
    forbidden
  );
  assert.equal(forbidden.statusCode, 403);
  assert.equal(sentEmails.length, 0);

  mock.setHandler(async (sql) => {
    if (/FROM users\s+WHERE user_id = \?/i.test(sql)) {
      return [[{ user_id: 7, first_name: 'Alex' }]];
    }
    if (/FROM volunteer_references WHERE id = \?/i.test(sql)) {
      return [[{ id: 42, user_id: 7, referee_name: 'Pat', referee_email: 'pat@example.org', status: 'received' }]];
    }
    return [[]];
  });
  const conflict = makeRes();
  await vettingCtrl.sendReferenceRequest(
    {
      session: { userId: 1, role: 'staff' },
      user: { role: 'staff' },
      params: { userId: '7', id: '42' },
    },
    conflict
  );
  assert.equal(conflict.statusCode, 409);
  assert.equal(sentEmails.length, 0);
});

test('getAllApplications attaches staff-visible references in one batched query', async () => {
  mock.resetCalls();
  mock.setHandler(async (sql) => {
    if (/FROM applications a/i.test(sql)) {
      return [[
        { application_id: 10, user_id: 7, opportunity_id: 3, status: 'pending', applied_at: '2026-11-29', first_name: 'Alex', last_name: 'J', email: 'alex@example.org', opportunity_title: 'Morning walk' },
        { application_id: 11, user_id: 8, opportunity_id: 3, status: 'pending', applied_at: '2026-11-29', first_name: 'Sam', last_name: 'K', email: 'sam@example.org', opportunity_title: 'Morning walk' },
      ]];
    }
    if (/FROM volunteer_references\s+WHERE user_id IN/i.test(sql)) {
      return [[
        {
          id: 42,
          user_id: 7,
          referee_name: 'Pat Lee',
          referee_email: 'pat@example.org',
          referee_relationship: 'Manager',
          status: 'received',
          is_suitable: 1,
          comments: 'Very reliable with dogs.',
          requested_at: '2026-11-20',
          responded_at: '2026-11-21',
          expires_at: '2026-12-04',
        },
      ]];
    }
    return [[]];
  });

  const res = makeRes();
  await appCtrl.getAllApplications(
    { session: { userId: 1, role: 'staff' }, user: { role: 'staff' }, query: { status: 'pending' } },
    res
  );

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.length, 2);
  assert.equal(res.body[0].references.length, 1);
  assert.equal(res.body[0].references[0].referee_name, 'Pat Lee');
  assert.equal(res.body[0].references[0].comments, 'Very reliable with dogs.');
  assert.equal(res.body[0].references[0].is_suitable, 1);
  assert.deepEqual(res.body[1].references, []);

  const refQueries = mock.calls.filter((c) => /FROM volunteer_references/i.test(c.sql));
  assert.equal(refQueries.length, 1, 'references loaded in one batched query');
});

test('public reference GET returns volunteer name and rejects expired tokens with 410', async () => {
  mock.resetCalls();
  mock.setHandler(async (sql) => {
    if (/FROM volunteer_references WHERE token_hash/i.test(sql)) {
      return [[{
        id: 42,
        user_id: 7,
        shelter_id: 1,
        referee_name: 'Pat Lee',
        referee_relationship: 'Manager',
        status: 'requested',
        expires_at: '2099-01-01T00:00:00Z',
      }]];
    }
    if (/FROM shelters WHERE id = \?/i.test(sql)) {
      return [[{ name: 'Assisi Sanctuary', has_logo: false }]];
    }
    if (/SELECT first_name, last_name, name FROM users/i.test(sql)) {
      return [[{ first_name: 'Alex', last_name: 'Jenkins', name: 'Alex Jenkins' }]];
    }
    return [[]];
  });

  const okRes = makeRes();
  await vettingCtrl.getPublicReference({ params: { token: 'good-token' } }, okRes);
  assert.equal(okRes.statusCode, 200);
  assert.equal(okRes.body.referee_name, 'Pat Lee');
  assert.equal(okRes.body.volunteer_name, 'Alex Jenkins');
  assert.equal(okRes.body.shelter_name, 'Assisi Sanctuary');

  mock.setHandler(async (sql) => {
    if (/FROM volunteer_references WHERE token_hash/i.test(sql)) {
      return [[{
        id: 43,
        user_id: 7,
        referee_name: 'Pat Lee',
        status: 'requested',
        expires_at: '2020-01-01T00:00:00Z',
      }]];
    }
    return [[]];
  });
  const expiredRes = makeRes();
  await vettingCtrl.getPublicReference({ params: { token: 'old-token' } }, expiredRes);
  assert.equal(expiredRes.statusCode, 410);
});

test('auditLog maps reference send and request endpoints cleanly', () => {
  const sendInfo = inferFromRequest({
    method: 'POST',
    originalUrl: '/api/vetting/volunteers/7/references/42/send',
    params: { userId: '7', id: '42' },
  });
  assert.equal(sendInfo.action, 'volunteer.reference.send');

  const reqInfo = inferFromRequest({
    method: 'POST',
    originalUrl: '/api/vetting/volunteers/7/references',
    params: { userId: '7' },
  });
  assert.equal(reqInfo.action, 'volunteer.reference.request');
});

test('UI surfaces wire applicant nomination, staff send on click, and human-designed markup', () => {
  const profileHtml = fs.readFileSync(
    path.join(ROOT, 'frontend/pages/volunteer/complete-profile.html'),
    'utf8'
  );
  const reviewHtml = fs.readFileSync(
    path.join(ROOT, 'frontend/pages/admin/review-applications.html'),
    'utf8'
  );
  const refHtml = fs.readFileSync(
    path.join(ROOT, 'frontend/pages/public/reference.html'),
    'utf8'
  );
  const vettingRoutes = fs.readFileSync(path.join(ROOT, 'routes/vetting.js'), 'utf8');

  assert.match(profileHtml, /id="referee_name"/);
  assert.match(profileHtml, /id="referee_email"/);
  assert.match(profileHtml, /id="volunteerReferencesSection"/);
  assert.match(profileHtml, /id="addRefereeForm"/);
  assert.match(reviewHtml, /<th scope="col">References<\/th>/);
  assert.match(reviewHtml, /id="referencesModal"/);
  assert.match(reviewHtml, /aria-labelledby="references-modal-title"/);
  assert.match(refHtml, /id="referenceForm"/);
  assert.match(vettingRoutes, /\/me\/references/);
  assert.match(vettingRoutes, /\/volunteers\/:userId\/references\/:id\/send/);

  // No SMS, no generic AI card grids / gradient blobs / emoji decoration.
  for (const html of [profileHtml, reviewHtml, refHtml]) {
    assert.doesNotMatch(html, /twilio|gradient-blob|rounded-2xl/i);
  }
});
