'use strict';

// SL-NEXT-14: Urgent-cover card to qualified volunteers only — pure rules,
// controller endpoints, qualification-only targeting guardrails, booking flow
// reuse, disappearing when filled, and UI/CSS/SRI checks.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

process.env.NODE_ENV = 'test';

const mock = require('./helpers/mockDb');

const emailPath = require.resolve('../utils/emailService');
const emails = [];
require.cache[emailPath] = {
  id: emailPath,
  filename: emailPath,
  loaded: true,
  exports: {
    sendUrgentCover: async (to, details) => {
      emails.push({ to, details });
      return { messageId: 'test-urgent-1' };
    },
  },
};

const pushService = require('../utils/pushService');
const pushCalls = [];
const originalSendToUsers = pushService.sendToUsers;
pushService.sendToUsers = async (...args) => {
  pushCalls.push(args);
  return { sent: args[0]?.length || 0, skipped: 0, failed: 0, configured: true };
};

const jobLogPath = require.resolve('../utils/jobLog');
const claims = [];
require.cache[jobLogPath] = {
  id: jobLogPath,
  filename: jobLogPath,
  loaded: true,
  exports: {
    recordJobRun: async () => 1,
    claimJobRun: async (name, runKey) => {
      const key = `${name}:${runKey}`;
      if (claims.includes(key)) return false;
      claims.push(key);
      return true;
    },
  },
};

for (const mod of [
  '../models/Opportunity',
  '../models/Application',
  '../models/Qualification',
  '../models/Animal',
  '../models/VolunteerProfile',
  '../models/AdminMessage',
  '../models/GuardianConsent',
  '../models/ShelterClosure',
  '../utils/urgentCover',
  '../controllers/closureController',
  '../controllers/opportunityController',
  '../controllers/urgentCoverController',
]) {
  delete require.cache[require.resolve(mod)];
}

const urgentCover = require('../utils/urgentCover');
const {
  listUrgentCoverCards,
  previewUrgentCoverAudience,
  postUrgentCoverCard,
} = require('../controllers/urgentCoverController');
const { validateBody, validateQuery } = require('../middleware/validate');
const { bodies, queries } = require('../validation/bodies');
const smsModule = require('../utils/notify/smsProvider');

const ROOT = path.join(__dirname, '..');
const ADMIN_HTML = fs.readFileSync(
  path.join(ROOT, 'frontend/pages/admin/urgent-cover.html'),
  'utf8'
);
const ADMIN_JS = fs.readFileSync(
  path.join(ROOT, 'frontend/js/admin/urgent-cover.js'),
  'utf8'
);
const VOL_HTML = fs.readFileSync(
  path.join(ROOT, 'frontend/pages/volunteer/dashboard.html'),
  'utf8'
);
const VOL_JS = fs.readFileSync(
  path.join(ROOT, 'frontend/js/volunteer/dashboard.js'),
  'utf8'
);
const CSS = fs.readFileSync(
  path.join(ROOT, 'frontend/public/css/custom.css'),
  'utf8'
);

test.after(() => {
  pushService.sendToUsers = originalSendToUsers;
});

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
    session: { userId: 1, role: 'admin' },
    body: {},
    params: {},
    query: {},
    method: 'POST',
    originalUrl: '/api/opportunities/urgent-cover',
    ...overrides,
  };
}

function runMiddleware(middleware, req) {
  return new Promise((resolve) => {
    const res = makeRes();
    res.json = (payload) => {
      res.body = payload;
      resolve({ status: res.statusCode, body: payload, next: false });
    };
    middleware(req, res, () => resolve({ status: 0, body: null, next: true }));
  });
}

function futureTimestamp(daysAhead = 2, hour = 9) {
  const d = new Date(Date.now() + daysAhead * 24 * 60 * 60 * 1000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(hour).padStart(2, '0');
  return `${y}-${m}-${day} ${hh}:00:00`;
}

function baseShift(overrides = {}) {
  return {
    opportunity_id: 21,
    id: 21,
    title: 'Kennels',
    description: 'Morning kennel care',
    requirements: 'Dog Handling required',
    location: 'Main Kennels',
    start_date: futureTimestamp(2, 9),
    end_date: futureTimestamp(2, 12),
    max_volunteers: 3,
    spots_filled: 1,
    status: 'open',
    is_urgent: 1,
    urgent_flagged_at: null,
    check_in_code: 'KEN123',
    activity_notes: 'Internal staff note',
    required_qualifications: [{ id: 1, name: 'Dog Handling' }],
    animals: [],
    ...overrides,
  };
}

test('utils/urgentCover: enforces qualification-only rule and disappears when filled', () => {
  const now = new Date(2026, 11, 4, 8, 0); // Friday 4 Dec 2026
  const satShift = baseShift({
    start_date: '2026-12-05 09:00:00',
    end_date: '2026-12-05 12:00:00',
    max_volunteers: 3,
    spots_filled: 1,
    required_qualifications: [{ id: 1, name: 'Dog Handling' }],
  });

  assert.equal(urgentCover.placesNeeded(satShift), 2);
  assert.equal(urgentCover.isActiveUrgentCoverCard(satShift, now), true);

  // Untargeted urgent shift (no required qualification) is NEVER an active card
  assert.equal(
    urgentCover.isActiveUrgentCoverCard({ ...satShift, required_qualifications: [] }, now),
    false
  );

  // Filled shift (spots_filled === max_volunteers) disappears immediately
  assert.equal(
    urgentCover.isActiveUrgentCoverCard({ ...satShift, spots_filled: 3 }, now),
    false
  );
  assert.equal(urgentCover.placesNeeded({ ...satShift, spots_filled: 3 }), 0);

  // Closed day or non-urgent or closed status -> not active
  assert.equal(
    urgentCover.isActiveUrgentCoverCard({ ...satShift, closed_reason: 'Holiday' }, now),
    false
  );
  assert.equal(
    urgentCover.isActiveUrgentCoverCard({ ...satShift, is_urgent: 0 }, now),
    false
  );
  assert.equal(
    urgentCover.isActiveUrgentCoverCard({ ...satShift, status: 'closed' }, now),
    false
  );

  // Qualification matching: valid qual passes; missing/expired/already-applied rejected
  const validQual = [{ qualification_id: 1, expires_at: '2027-01-01' }];
  const wrongQual = [{ qualification_id: 2, expires_at: '2027-01-01' }];
  const expiredQual = [{ qualification_id: 1, expires_at: '2026-12-01' }];
  const expiresBeforeShift = [{ qualification_id: 1, expires_at: '2026-12-04' }];

  assert.equal(
    urgentCover.isVolunteerQualifiedForCard(satShift, validQual, { now }),
    true
  );
  assert.equal(
    urgentCover.isVolunteerQualifiedForCard(satShift, wrongQual, { now }),
    false
  );
  assert.equal(
    urgentCover.isVolunteerQualifiedForCard(satShift, expiredQual, { now }),
    false
  );
  assert.equal(
    urgentCover.isVolunteerQualifiedForCard(satShift, expiresBeforeShift, { now }),
    false
  );
  assert.equal(
    urgentCover.isVolunteerQualifiedForCard(satShift, validQual, {
      now,
      appliedOpportunityIds: new Set([21]),
    }),
    false
  );

  // Summary line names time, job, number needed, and required qualification
  const sunShift = baseShift({
    title: 'Kennels',
    start_date: '2026-12-06 09:00:00',
    end_date: '2026-12-06 12:00:00',
    max_volunteers: 3,
    spots_filled: 1,
    required_qualifications: [{ id: 1, name: 'Dog handling trained' }],
  });
  assert.equal(
    urgentCover.formatUrgentCoverSummary(sunShift, now),
    'Sunday 9am, Kennels, need 2 people, Dog handling trained only'
  );
});

test('frontend urgentCoverModel: formats card headline, preview, and filters by qualification & capacity', async () => {
  const model = await import('../frontend/js/utils/urgentCoverModel.js');
  const now = new Date(2026, 11, 3, 8, 0); // Thursday 3 Dec 2026 -> Saturday 5 Dec is "Saturday"

  const card = {
    opportunity_id: 10,
    title: 'Kennels',
    location: 'Main Kennels',
    start_date: '2026-12-05 09:00:00',
    end_date: '2026-12-05 12:00:00',
    max_volunteers: 4,
    spots_filled: 2,
    is_urgent: 1,
    status: 'open',
    required_qualifications: [{ id: 1, name: 'Dog handling trained' }],
  };

  assert.equal(
    model.formatUrgentCoverHeadline(card, now),
    'Saturday 9am, Kennels, need 2 people, Dog handling trained only'
  );

  const preview = model.buildUrgentCoverPreview({
    title: 'Kennels',
    location: 'Main Kennels',
    startDate: '2026-12-05 09:00:00',
    endDate: '2026-12-05 12:00:00',
    placesNeeded: 2,
    qualifications: [{ id: 1, name: 'Dog handling trained' }],
    now,
  });
  assert.equal(preview.need_label, 'Need 2 people');
  assert.equal(preview.qualification_rule, 'Dog handling trained only');
  assert.equal(preview.has_qualification, true);
  assert.equal(
    preview.headline,
    'Saturday 9am, Kennels, need 2 people, Dog handling trained only'
  );

  const cards = [
    card,
    { ...card, opportunity_id: 11, spots_filled: 4 }, // filled -> disappears
    { ...card, opportunity_id: 12, required_qualifications: [] }, // untargeted -> excluded
    { ...card, opportunity_id: 13, required_qualifications: [{ id: 2, name: 'Cattery' }] }, // different qual
  ];

  const visibleForDogHandler = model.filterActiveUrgentCards(cards, {
    heldQualifications: [{ qualification_id: 1, expires_at: '2027-01-01' }],
    appliedOpportunityIds: [],
    now,
  });
  assert.deepEqual(
    visibleForDogHandler.map((c) => c.opportunity_id),
    [10]
  );

  // Disappears after volunteer applies
  const afterApply = model.filterActiveUrgentCards(cards, {
    heldQualifications: [{ qualification_id: 1, expires_at: '2027-01-01' }],
    appliedOpportunityIds: [10],
    now,
  });
  assert.deepEqual(afterApply, []);
});

test('validation schemas enforce strict fields on urgent-cover post and audience query', async () => {
  const ok = await runMiddleware(validateBody(bodies.urgentCoverPost), {
    body: {
      opportunity_id: 1,
      places_needed: 2,
      qualification_ids: [1],
    },
  });
  assert.equal(ok.next, true);

  const extraField = await runMiddleware(validateBody(bodies.urgentCoverPost), {
    body: {
      opportunity_id: 1,
      places_needed: 2,
      qualification_ids: [1],
      broadcast_all: true,
    },
  });
  assert.equal(extraField.status, 400);

  const zeroNeeded = await runMiddleware(validateBody(bodies.urgentCoverPost), {
    body: {
      opportunity_id: 1,
      places_needed: 0,
      qualification_ids: [1],
    },
  });
  assert.equal(zeroNeeded.status, 400);

  const badAudienceQuery = await runMiddleware(validateQuery(queries.urgentCoverAudience), {
    query: { qualification_ids: 'abc' },
  });
  assert.equal(badAudienceQuery.status, 400);

  const goodAudienceQuery = await runMiddleware(validateQuery(queries.urgentCoverAudience), {
    query: { qualification_ids: '1,2', opportunity_id: '5' },
  });
  assert.equal(goodAudienceQuery.next, true);
});

test('POST /api/opportunities/urgent-cover refuses broadcast without a required qualification', async () => {
  mock.resetCalls();
  emails.length = 0;
  pushCalls.length = 0;
  claims.length = 0;

  // Non-staff refused
  const resVol = makeRes();
  await postUrgentCoverCard(
    makeReq({
      session: { userId: 2, role: 'volunteer' },
      body: { opportunity_id: 21, places_needed: 2, qualification_ids: [1] },
    }),
    resVol
  );
  assert.equal(resVol.statusCode, 403);

  // Missing qualification refused with 400 — never broadcasts to all volunteers
  const resNoQual = makeRes();
  await postUrgentCoverCard(
    makeReq({
      body: { opportunity_id: 21, places_needed: 2, qualification_ids: [] },
    }),
    resNoQual
  );
  assert.equal(resNoQual.statusCode, 400);
  assert.match(resNoQual.body.error, /qualified volunteers only/i);
  assert.equal(emails.length, 0);
  assert.equal(pushCalls.length, 0);

  // Unknown/cross-shelter qualification ID refused with 400
  mock.setHandler(async (sql) => {
    if (/FROM qualifications/i.test(sql)) {
      return [[{ id: 1, name: 'Dog Handling' }]];
    }
    return [[]];
  });
  const resUnknownQual = makeRes();
  await postUrgentCoverCard(
    makeReq({
      body: { opportunity_id: 21, places_needed: 2, qualification_ids: [999] },
    }),
    resUnknownQual
  );
  assert.equal(resUnknownQual.statusCode, 400);
  assert.equal(emails.length, 0);
});

test('POST /api/opportunities/urgent-cover posts for existing shift, targets qualified volunteers only, SMS stays disabled', async () => {
  mock.resetCalls();
  emails.length = 0;
  pushCalls.length = 0;
  claims.length = 0;

  const existing = baseShift({
    opportunity_id: 21,
    spots_filled: 1,
    max_volunteers: 2,
    is_urgent: 0,
    urgent_flagged_at: null,
  });
  let updatedMax = existing.max_volunteers;
  let assignedQualIds = [];

  mock.setHandler(async (sql, params) => {
    if (/FROM qualifications/i.test(sql) && !/opportunity_qualifications/i.test(sql)) {
      return [[{ id: 1, name: 'Dog Handling' }, { id: 2, name: 'Cattery Care' }]];
    }
    if (/FROM shelter_closures/i.test(sql)) {
      return [[]];
    }
    if (/UPDATE opportunities/i.test(sql) && /max_volunteers/i.test(sql)) {
      updatedMax = Number(params[0]);
      return [{ affectedRows: 1 }];
    }
    if (/DELETE FROM opportunity_qualifications/i.test(sql)) {
      return [{ affectedRows: 0 }];
    }
    if (/INSERT INTO opportunity_qualifications/i.test(sql)) {
      assignedQualIds = params.filter((_, i) => i % 2 === 1).map(Number);
      return [{ insertId: 1 }];
    }
    if (/UPDATE opportunities/i.test(sql) && /is_urgent/i.test(sql)) {
      return [{ affectedRows: 1 }];
    }
    if (/WHERE opportunity_id = \?/i.test(sql) && /SELECT/i.test(sql) && !/users/i.test(sql)) {
      return [[{
        ...existing,
        max_volunteers: updatedMax,
        is_urgent: 1,
      }]];
    }
    if (/FROM users u/i.test(sql) && /volunteer_profiles/i.test(sql)) {
      assert.match(sql, /opportunity_qualifications/i);
      assert.match(sql, /volunteer_qualifications/i);
      assert.match(sql, /NOT EXISTS[\s\S]*applications/i);
      return [[
        {
          user_id: 2,
          email: 'qualified@example.com',
          first_name: 'Sam',
          last_name: 'Brooks',
          date_of_birth: '1994-05-12',
          prefer_urgent: 1,
        },
      ]];
    }
    if (/FROM opportunity_qualifications/i.test(sql)) {
      return [[{ opportunity_id: 21, id: 1, name: 'Dog Handling' }]];
    }
    if (/FROM opportunity_animals/i.test(sql)) {
      return [[]];
    }
    if (/FROM shelter_settings/i.test(sql)) {
      return [[{ min_volunteer_age: null }]];
    }
    if (/FROM guardian_consents/i.test(sql)) {
      return [[]];
    }
    if (/INSERT INTO admin_messages/i.test(sql)) {
      return [{ insertId: 55 }];
    }
    if (/FROM admin_messages/i.test(sql)) {
      return [[{ id: 55, recipient_count: 1 }]];
    }
    return [[]];
  });

  const res = makeRes();
  await postUrgentCoverCard(
    makeReq({
      body: {
        opportunity_id: 21,
        places_needed: 2,
        qualification_ids: [1],
      },
    }),
    res
  );

  assert.equal(res.statusCode, 200);
  // spots_filled (1) + places_needed (2) = max_volunteers (3)
  assert.equal(updatedMax, 3);
  assert.deepEqual(assignedQualIds, [1]);
  assert.equal(res.body.card.places_needed, 2);
  assert.deepEqual(res.body.targeting, {
    mode: 'qualification_only',
    qualification_ids: [1],
    qualification_names: ['Dog Handling'],
  });
  assert.equal(res.body.recipients, 1);
  assert.equal(emails.length, 1);
  assert.equal(emails[0].to, 'qualified@example.com');
  assert.equal(emails[0].details.placesNeeded, 2);
  assert.deepEqual(emails[0].details.qualificationNames, ['Dog Handling']);
  assert.equal(pushCalls.length, 1);
  assert.deepEqual(pushCalls[0][0], [2]);
  assert.equal(pushCalls[0][1].url, '/pages/volunteer/dashboard.html#urgentCoverSection');
  assert.equal(smsModule.getSmsProvider().isEnabled(), false);
});

test('POST /api/opportunities/urgent-cover creates a new targeted urgent shift and returns 201', async () => {
  mock.resetCalls();
  emails.length = 0;
  pushCalls.length = 0;
  claims.length = 0;

  const startDate = futureTimestamp(3, 9);
  const endDate = futureTimestamp(3, 12);

  mock.setHandler(async (sql) => {
    if (/FROM qualifications/i.test(sql) && !/opportunity_qualifications/i.test(sql)) {
      return [[{ id: 1, name: 'Dog Handling' }]];
    }
    if (/FROM shelter_closures/i.test(sql)) return [[]];
    if (/INSERT INTO opportunities/i.test(sql)) return [{ insertId: 77 }];
    if (/DELETE FROM opportunity_qualifications/i.test(sql)) return [{ affectedRows: 0 }];
    if (/INSERT INTO opportunity_qualifications/i.test(sql)) return [{ insertId: 1 }];
    if (/UPDATE opportunities/i.test(sql) && /is_urgent/i.test(sql)) return [{ affectedRows: 1 }];
    if (/WHERE opportunity_id = \?/i.test(sql) && /SELECT/i.test(sql) && !/users/i.test(sql)) {
      return [[{
        opportunity_id: 77,
        id: 77,
        title: 'Kennels',
        description: 'Urgent cover needed for Kennels.',
        location: 'Main Kennels',
        start_date: startDate,
        end_date: endDate,
        max_volunteers: 2,
        spots_filled: 0,
        status: 'open',
        is_urgent: 1,
        urgent_flagged_at: null,
      }]];
    }
    if (/FROM opportunity_qualifications/i.test(sql)) {
      return [[{ opportunity_id: 77, id: 1, name: 'Dog Handling' }]];
    }
    if (/FROM opportunity_animals/i.test(sql)) return [[]];
    if (/FROM users u/i.test(sql) && /volunteer_profiles/i.test(sql)) return [[]];
    if (/FROM shelter_settings/i.test(sql)) return [[{ min_volunteer_age: null }]];
    if (/FROM guardian_consents/i.test(sql)) return [[]];
    if (/INSERT INTO admin_messages/i.test(sql)) return [{ insertId: 56 }];
    if (/FROM admin_messages/i.test(sql)) return [[{ id: 56, recipient_count: 0 }]];
    return [[]];
  });

  const res = makeRes();
  await postUrgentCoverCard(
    makeReq({
      body: {
        title: 'Kennels',
        location: 'Main Kennels',
        start_date: startDate,
        end_date: endDate,
        places_needed: 2,
        qualification_id: 1,
      },
    }),
    res
  );

  assert.equal(res.statusCode, 201);
  assert.equal(res.body.card.opportunity_id, 77);
  assert.equal(res.body.card.title, 'Kennels');
  assert.equal(res.body.card.places_needed, 2);
  assert.deepEqual(res.body.card.qualification_names, ['Dog Handling']);
});

test('GET /api/opportunities/urgent-cover shows card ONLY to qualified volunteers and hides filled/untargeted shifts', async () => {
  const openTargeted = baseShift({
    opportunity_id: 31,
    id: 31,
    title: 'Morning Dog Walking',
    max_volunteers: 4,
    spots_filled: 2,
    is_urgent: 1,
  });
  const filledTargeted = baseShift({
    opportunity_id: 32,
    id: 32,
    title: 'Already Filled Shift',
    max_volunteers: 2,
    spots_filled: 2,
    is_urgent: 1,
  });
  const untargetedUrgent = baseShift({
    opportunity_id: 33,
    id: 33,
    title: 'Untargeted Shift',
    max_volunteers: 4,
    spots_filled: 1,
    is_urgent: 1,
  });

  function installListMock({ approved = 1, heldQuals = [], appliedOppIds = [] } = {}) {
    mock.setHandler(async (sql) => {
      if (/FROM volunteer_profiles/i.test(sql)) {
        return [[{ user_id: 2, approved }]];
      }
      if (/FROM opportunities/i.test(sql)) {
        return [[openTargeted, filledTargeted, untargetedUrgent]];
      }
      if (/FROM opportunity_qualifications/i.test(sql)) {
        return [[
          { opportunity_id: 31, id: 1, name: 'Dog Handling' },
          { opportunity_id: 32, id: 1, name: 'Dog Handling' },
        ]];
      }
      if (/FROM opportunity_animals/i.test(sql)) return [[]];
      if (/FROM shelter_closures/i.test(sql)) return [[]];
      if (/FROM volunteer_qualifications/i.test(sql)) return [heldQuals];
      if (/FROM applications/i.test(sql)) {
        return [appliedOppIds.map((opportunity_id) => ({ opportunity_id, status: 'accepted' }))];
      }
      return [[]];
    });
  }

  // 1. Qualified volunteer sees ONLY #31 (#32 is filled, #33 has no required qual)
  installListMock({
    approved: 1,
    heldQuals: [{ qualification_id: 1, name: 'Dog Handling', expires_at: '2029-01-01' }],
  });
  const resQual = makeRes();
  await listUrgentCoverCards(
    makeReq({ session: { userId: 2, role: 'volunteer' }, method: 'GET' }),
    resQual
  );
  assert.equal(resQual.statusCode, 200);
  assert.equal(resQual.body.total, 1);
  assert.equal(resQual.body.cards[0].opportunity_id, 31);
  assert.equal(resQual.body.cards[0].places_needed, 2);
  assert.equal(resQual.body.cards[0].check_in_code, undefined, 'admin fields stripped');
  assert.equal(resQual.body.cards[0].activity_notes, undefined, 'admin fields stripped');

  // 2. Unqualified volunteer (holds Cattery Care #2, not Dog Handling #1) sees ZERO cards
  installListMock({
    approved: 1,
    heldQuals: [{ qualification_id: 2, name: 'Cattery Care', expires_at: '2029-01-01' }],
  });
  const resUnqual = makeRes();
  await listUrgentCoverCards(
    makeReq({ session: { userId: 4, role: 'volunteer' }, method: 'GET' }),
    resUnqual
  );
  assert.equal(resUnqual.statusCode, 200);
  assert.deepEqual(resUnqual.body.cards, []);

  // 3. Expired qualification -> ZERO cards
  installListMock({
    approved: 1,
    heldQuals: [{ qualification_id: 1, name: 'Dog Handling', expires_at: '2020-01-01' }],
  });
  const resExpired = makeRes();
  await listUrgentCoverCards(
    makeReq({ session: { userId: 5, role: 'volunteer' }, method: 'GET' }),
    resExpired
  );
  assert.equal(resExpired.statusCode, 200);
  assert.deepEqual(resExpired.body.cards, []);

  // 4. Volunteer who already claimed/applied -> card disappears for them
  installListMock({
    approved: 1,
    heldQuals: [{ qualification_id: 1, name: 'Dog Handling', expires_at: '2029-01-01' }],
    appliedOppIds: [31],
  });
  const resApplied = makeRes();
  await listUrgentCoverCards(
    makeReq({ session: { userId: 2, role: 'volunteer' }, method: 'GET' }),
    resApplied
  );
  assert.equal(resApplied.statusCode, 200);
  assert.deepEqual(resApplied.body.cards, []);

  // 5. Unapproved volunteer -> ZERO cards
  installListMock({
    approved: 0,
    heldQuals: [{ qualification_id: 1, name: 'Dog Handling', expires_at: '2029-01-01' }],
  });
  const resPending = makeRes();
  await listUrgentCoverCards(
    makeReq({ session: { userId: 6, role: 'volunteer' }, method: 'GET' }),
    resPending
  );
  assert.equal(resPending.statusCode, 200);
  assert.deepEqual(resPending.body.cards, []);
});

test('GET /api/opportunities/urgent-cover/audience is staff-only and returns aggregate count without PII', async () => {
  mock.resetCalls();

  const resVol = makeRes();
  await previewUrgentCoverAudience(
    makeReq({
      session: { userId: 2, role: 'volunteer' },
      method: 'GET',
      query: { qualification_ids: '1' },
    }),
    resVol
  );
  assert.equal(resVol.statusCode, 403);

  mock.setHandler(async (sql) => {
    if (/FROM qualifications/i.test(sql)) {
      return [[{ id: 1, name: 'Dog Handling' }]];
    }
    if (/COUNT\(DISTINCT u\.user_id\)/i.test(sql)) {
      return [[{ qualified_count: 3 }]];
    }
    return [[]];
  });

  const resStaff = makeRes();
  await previewUrgentCoverAudience(
    makeReq({
      session: { userId: 1, role: 'staff' },
      method: 'GET',
      query: { qualification_ids: '1' },
    }),
    resStaff
  );
  assert.equal(resStaff.statusCode, 200);
  assert.deepEqual(resStaff.body, {
    count: 3,
    alerts_on: false,
    qualifications: [{ id: 1, name: 'Dog Handling' }],
    targeting: 'qualification_only',
  });
});

test('UI markup, single Claim button booking reuse, SRI, and DESIGN-BRIEF guardrails', () => {
  // Manager page has pinned Pico SRI, form fields for job/time/places_needed/qualification, and preview
  assert.match(ADMIN_HTML, /<title>Urgent cover - ShelterLink<\/title>/);
  assert.match(ADMIN_HTML, /<h1>Urgent cover<\/h1>/);
  assert.match(
    ADMIN_HTML,
    /pico-2\.1\.1\.min\.css"[^>]*integrity="sha384-L1dWfspMTHU\/ApYnFiMz2QID\/PlP1xCW9visvBdbEkOLkSSWsP6ZJWhPw6apiXxU"/
  );
  assert.match(ADMIN_HTML, /id="urgentTitle"/);
  assert.match(ADMIN_HTML, /id="urgentDate"/);
  assert.match(ADMIN_HTML, /id="urgentStartTime"/);
  assert.match(ADMIN_HTML, /id="urgentEndTime"/);
  assert.match(ADMIN_HTML, /id="urgentPlacesNeeded"/);
  assert.match(ADMIN_HTML, /id="qualificationChoices"/);
  assert.match(ADMIN_HTML, /id="urgentCardPreview"/);
  assert.match(ADMIN_HTML, /id="activeUrgentCoverList"/);
  assert.doesNotMatch(ADMIN_HTML, /\u2014/); // no em dashes per DESIGN-BRIEF

  // Manager JS posts to /opportunities/urgent-cover and checks audience
  assert.match(ADMIN_JS, /\/opportunities\/urgent-cover\/audience/);
  assert.match(ADMIN_JS, /apiRequest\('\/opportunities\/urgent-cover',\s*\{\s*method:\s*'POST'/s);

  // Volunteer My shifts mounts urgentCoverSection above my-shifts-board
  assert.match(VOL_HTML, /id="urgentCoverSection"[^>]*hidden/);
  const urgentIdx = VOL_HTML.indexOf('id="urgentCoverSection"');
  const nextIdx = VOL_HTML.indexOf('id="nextShiftCard"');
  assert.ok(urgentIdx > 0 && urgentIdx < nextIdx, 'urgent cover appears before next shift');

  // Volunteer JS fetches /opportunities/urgent-cover and reuses handleClaimShift (POST /api/applications)
  assert.match(VOL_JS, /apiRequest\('\/opportunities\/urgent-cover'/);
  assert.match(VOL_JS, /claimBtn\.dataset\.action = 'claim-urgent'/);
  assert.match(VOL_JS, /claimBtn\.addEventListener\('click', \(\) => handleClaimShift\(card, claimBtn\)\)/);

  // CSS block obeys DESIGN-BRIEF (no gradients, no glow, no var(--accent) text)
  const blockStart = CSS.indexOf('SL-NEXT-14:');
  assert.ok(blockStart > 0, 'SL-NEXT-14 CSS block present');
  const block = CSS.slice(blockStart);
  assert.doesNotMatch(block, /linear-gradient|radial-gradient|box-shadow:\s*0\s+0\s+\d+px/i);
  assert.doesNotMatch(block, /color:\s*var\(--accent\)\s*;/);
});

test('POST urgent-cover on an existing shift validates dates before claiming the daily key', async () => {
  mock.resetCalls();
  emails.length = 0;
  claims.length = 0;
  const existing = baseShift({ opportunity_id: 41, spots_filled: 1, max_volunteers: 2, urgent_flagged_at: null });
  mock.setHandler(async (sql) => {
    if (/FROM qualifications/i.test(sql) && !/opportunity_qualifications/i.test(sql)) {
      return [[{ id: 1, name: 'Dog Handling' }]];
    }
    if (/FROM shelter_closures/i.test(sql)) return [[]];
    if (/WHERE opportunity_id = \?/i.test(sql) && /SELECT/i.test(sql)) return [[existing]];
    return [[]];
  });

  const res = makeRes();
  await postUrgentCoverCard(
    makeReq({
      body: {
        opportunity_id: 41,
        places_needed: 1,
        qualification_ids: [1],
        start_date: '2099-01-02 12:00:00',
        end_date: '2099-01-02 09:00:00',
      },
    }),
    res
  );
  assert.equal(res.statusCode, 400);
  assert.equal(claims.length, 0, 'a rejected request must not burn the daily claim');
  assert.ok(!mock.calls.some((c) => /UPDATE opportunities/i.test(c.sql)), 'nothing written');
  assert.equal(emails.length, 0);
});

test('POST urgent-cover never shrinks an existing shift and only adds qualifications', async () => {
  mock.resetCalls();
  emails.length = 0;
  claims.length = 0;
  const existing = baseShift({ opportunity_id: 42, spots_filled: 1, max_volunteers: 6, urgent_flagged_at: null });
  let updatedMax = null;
  let deleted = false;
  let insertSql = '';
  mock.setHandler(async (sql, params) => {
    if (/FROM qualifications/i.test(sql) && !/opportunity_qualifications/i.test(sql)) {
      return [[{ id: 1, name: 'Dog Handling' }]];
    }
    if (/FROM shelter_closures/i.test(sql)) return [[]];
    if (/UPDATE opportunities/i.test(sql) && /max_volunteers/i.test(sql)) {
      updatedMax = Number(params[0]);
      return [{ affectedRows: 1 }];
    }
    if (/DELETE FROM opportunity_qualifications/i.test(sql)) { deleted = true; return [{ affectedRows: 1 }]; }
    if (/SELECT qualification_id FROM opportunity_qualifications/i.test(sql)) return [[{ qualification_id: 2 }]];
    if (/INSERT INTO opportunity_qualifications/i.test(sql)) { insertSql = sql; return [{ affectedRows: 1 }]; }
    if (/UPDATE opportunities/i.test(sql) && /is_urgent/i.test(sql)) return [{ affectedRows: 1 }];
    if (/FROM opportunity_qualifications/i.test(sql)) return [[{ opportunity_id: 42, id: 1, name: 'Dog Handling' }]];
    if (/WHERE opportunity_id = \?/i.test(sql) && /SELECT/i.test(sql) && !/users/i.test(sql)) {
      return [[{ ...existing, is_urgent: 1 }]];
    }
    if (/INSERT INTO admin_messages/i.test(sql)) return [{ insertId: 57 }];
    if (/FROM admin_messages/i.test(sql)) return [[{ id: 57, recipient_count: 0 }]];
    if (/FROM shelter_settings/i.test(sql)) return [[{ min_volunteer_age: null }]];
    return [[]];
  });

  const res = makeRes();
  await postUrgentCoverCard(
    makeReq({ body: { opportunity_id: 42, places_needed: 2, qualification_ids: [1] } }),
    res
  );
  assert.equal(res.statusCode, 200);
  assert.equal(updatedMax, 6, 'capacity stays at 6, not cut to filled + needed');
  assert.equal(deleted, false, 'existing qualification requirements are kept');
  assert.match(insertSql, /ON CONFLICT/i);
  assert.deepEqual(res.body.changes.max_volunteers, { from: 6, to: 6 });
  assert.deepEqual(res.body.changes.added_qualification_ids, [1]);
});
