'use strict';

// SL-NEXT-08: staff record a parent or guardian's consent from a paper form.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const mock = require('./helpers/mockDb');

const emailPath = require.resolve('../utils/emailService');
const noop = async () => {};
require.cache[emailPath] = {
  id: emailPath,
  filename: emailPath,
  loaded: true,
  exports: new Proxy({}, { get: () => noop }),
};

const { runWithShelter } = require('../utils/shelterContext');
const { todayIso } = require('../utils/shelterTime');
const consentCtrl = require('../controllers/guardianConsentController');
const { bodies } = require('../validation/bodies');

const ROOT = path.join(__dirname, '..');
const DOB_16 = '2010-06-01';

function makeRes() {
  const res = { statusCode: 200, body: undefined };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  return res;
}

function staffReq(body, overrides = {}) {
  return {
    session: { userId: 1, role: 'staff' },
    params: { userId: 2 },
    query: {},
    body,
    ...overrides,
  };
}

let stored = null;

function db({ dob = DOB_16, minAge = 14, role = 'volunteer' } = {}) {
  stored = null;
  mock.resetCalls();
  mock.setHandler(async (sql, params) => {
    if (/FROM shelter_settings/i.test(sql)) return [[{ min_volunteer_age: minAge, updated_at: 'then' }]];
    if (/INSERT INTO guardian_consents/i.test(sql)) {
      stored = {
        id: 41,
        user_id: params[0],
        guardian_name: params[1],
        guardian_relationship: params[2],
        guardian_phone: params[3],
        guardian_email: params[4],
        recorded_by: params[5],
        consented_at: `${params[6]} 00:00:00`,
        withdrawn_at: null,
      };
      return [Object.assign([{ id: 41 }], { insertId: 41, affectedRows: 1 })];
    }
    if (/UPDATE guardian_consents/i.test(sql)) {
      const had = Boolean(stored);
      if (stored) stored.withdrawn_at = 'now';
      return [{ affectedRows: had ? 1 : 0 }];
    }
    if (/FROM guardian_consents/i.test(sql)) {
      return [stored && !stored.withdrawn_at ? [stored] : []];
    }
    if (/FROM\s+volunteer_profiles/i.test(sql)) {
      return [[{ user_id: 2, approved: 1, date_of_birth: dob }]];
    }
    if (/FROM users/i.test(sql) && /user_id = \?/i.test(sql)) {
      return [[{ user_id: 2, name: 'Young Volunteer', email: 'v@x.com', role, shelter_id: 1 }]];
    }
    return [[]];
  });
}

const inShelter = (fn) => runWithShelter(1, fn);
const inserts = () => mock.calls.filter((c) => /INSERT INTO guardian_consents/i.test(c.sql));

const PAPER = {
  guardian_name: 'Pat Guardian',
  guardian_relationship: 'Mother',
  guardian_phone: '07700 900000',
  consent_date: '2026-11-20',
  confirm: true,
};

// --- API path ----------------------------------------------------------------

test('staff record a paper consent with the date from the form', async () => {
  db();
  const res = makeRes();
  await inShelter(() => consentCtrl.recordVolunteerGuardianConsent(staffReq({ ...PAPER }), res));
  assert.equal(res.statusCode, 201);
  const [ins] = inserts();
  assert.ok(ins);
  assert.match(ins.sql, /consented_at/);
  assert.match(ins.sql, /COALESCE\(CAST\(\? AS TIMESTAMP\), CURRENT_TIMESTAMP\)/);
  assert.equal(ins.params[0], 2, 'consent is for the volunteer');
  assert.equal(ins.params[1], 'Pat Guardian');
  assert.equal(ins.params[5], 1, 'recorded by the staff member');
  assert.equal(ins.params[6], '2026-11-20');
  assert.equal(res.body.consent.guardian_name, 'Pat Guardian');
  assert.equal(String(res.body.consent.consented_at).slice(0, 10), '2026-11-20');
  assert.equal(res.body.consent.recorded_by_staff, true);
});

test('paper consent needs the date and the staff confirmation', async () => {
  db();
  let res = makeRes();
  const { consent_date: _d, confirm: _c, ...rest } = PAPER;
  await inShelter(() => consentCtrl.recordVolunteerGuardianConsent(staffReq(rest), res));
  assert.equal(res.statusCode, 400);
  assert.ok(res.body.fields.consent_date);
  assert.match(res.body.fields.confirm, /signed paper form/);

  res = makeRes();
  await inShelter(() => consentCtrl.recordVolunteerGuardianConsent(staffReq({ guardian_name: '', confirm: true, consent_date: '2026-11-20' }), res));
  assert.equal(res.statusCode, 400);
  assert.ok(res.body.fields.guardian_name);
  assert.ok(res.body.fields.guardian_relationship);
  assert.ok(res.body.fields.guardian_phone);
  assert.equal(inserts().length, 0);
});

test('paper consent date: not in the future, a real date, not before birth', async () => {
  const tomorrow = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
  for (const [date, re] of [
    [tomorrow, /future/],
    ['2026-02-30', /real date/],
    ['20/11/2026', /real date/],
    ['2009-01-01', /before the volunteer was born/],
  ]) {
    db();
    const res = makeRes();
    await inShelter(() => consentCtrl.recordVolunteerGuardianConsent(staffReq({ ...PAPER, consent_date: date }), res));
    assert.equal(res.statusCode, 400, date);
    assert.match(res.body.fields.consent_date, re, date);
  }
  assert.equal(inserts().length, 0);

  db();
  const res = makeRes();
  await inShelter(() => consentCtrl.recordVolunteerGuardianConsent(staffReq({ ...PAPER, consent_date: todayIso() }), res));
  assert.equal(res.statusCode, 201, 'today is allowed');
});

test('paper consent is refused for adults, under the minimum, non-volunteers and volunteers', async () => {
  db({ dob: '1990-01-01' });
  let res = makeRes();
  await inShelter(() => consentCtrl.recordVolunteerGuardianConsent(staffReq({ ...PAPER }), res));
  assert.equal(res.statusCode, 400);

  db({ minAge: 17 });
  res = makeRes();
  await inShelter(() => consentCtrl.recordVolunteerGuardianConsent(staffReq({ ...PAPER }), res));
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error, /minimum volunteer age of 17/);

  db({ role: 'staff' });
  res = makeRes();
  await inShelter(() => consentCtrl.recordVolunteerGuardianConsent(staffReq({ ...PAPER }), res));
  assert.equal(res.statusCode, 404);

  db();
  res = makeRes();
  await inShelter(() => consentCtrl.recordVolunteerGuardianConsent(
    staffReq({ ...PAPER }, { session: { userId: 2, role: 'volunteer' } }),
    res
  ));
  assert.equal(res.statusCode, 403);
  assert.equal(inserts().length, 0);
});

test('paper consent is audited with its source and date', async () => {
  db();
  const res = makeRes();
  await inShelter(() => consentCtrl.recordVolunteerGuardianConsent(staffReq({ ...PAPER }), res));
  assert.equal(res.statusCode, 201);
  const auditCall = mock.calls.find((c) => /INSERT INTO audit_log/i.test(c.sql));
  assert.ok(auditCall, 'audit row written');
  const detail = auditCall.params.find((p) => typeof p === 'string' && p.includes('paper_form'));
  assert.ok(detail, 'audit detail names the paper form');
  assert.match(detail, /2026-11-20/);
});

test('withdraw still works after a paper consent is recorded', async () => {
  db();
  let res = makeRes();
  await inShelter(() => consentCtrl.recordVolunteerGuardianConsent(staffReq({ ...PAPER }), res));
  assert.equal(res.statusCode, 201);

  res = makeRes();
  await inShelter(() => consentCtrl.withdrawVolunteerGuardianConsent(staffReq({}), res));
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.withdrawn, true);

  res = makeRes();
  await inShelter(() => consentCtrl.getVolunteerGuardianConsent(staffReq({}), res));
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.consent, null);
  assert.equal(res.body.consent_required, true);
});

test('the volunteer form still dates consent now and is not marked as staff', async () => {
  db();
  const res = makeRes();
  await inShelter(() => consentCtrl.giveMyGuardianConsent(
    {
      session: { userId: 2, role: 'volunteer' },
      params: {},
      query: {},
      body: { guardian_name: 'Pat', guardian_relationship: 'Mother', guardian_phone: '1', confirm: true },
    },
    res
  ));
  assert.equal(res.statusCode, 201);
  const [ins] = inserts();
  assert.equal(ins.params[6], null, 'no paper date: database uses now');
  assert.equal(ins.params[5], 2);
});

test('request bodies: staff body takes consent_date, volunteer body does not', () => {
  assert.equal(bodies.staffGuardianConsent.safeParse(PAPER).success, true);
  assert.equal(bodies.staffGuardianConsent.safeParse({ ...PAPER, shelter_id: 2 }).success, false);
  assert.equal(bodies.staffGuardianConsent.safeParse({ ...PAPER, user_id: 3 }).success, false);
  assert.equal(bodies.guardianConsent.safeParse(PAPER).success, false);
  const routes = fs.readFileSync(path.join(ROOT, 'routes', 'admin.js'), 'utf8');
  assert.match(
    routes,
    /router\.post\('\/volunteers\/:userId\/guardian-consent', isAuthenticated, staffOrAdmin, validateBody\(bodies\.staffGuardianConsent\)/
  );
});

// --- Screen --------------------------------------------------------------------

test('screen: shown only when consent is needed and none is active', async () => {
  const { canRecordPaperConsent } = await import('../frontend/js/admin/guardian-consent-paper.js');
  assert.equal(canRecordPaperConsent({ consent_required: true, under_min_age: false, consent: null }), true);
  assert.equal(canRecordPaperConsent({ consent_required: true, under_min_age: false, consent: { id: 1 } }), false);
  assert.equal(canRecordPaperConsent({ consent_required: false, under_min_age: false, consent: null }), false);
  assert.equal(canRecordPaperConsent({ consent_required: true, under_min_age: true, consent: null }), false);
  assert.equal(canRecordPaperConsent(null), false);
});

test('screen: form names the volunteer and asks for guardian, date and confirmation', async () => {
  const { paperConsentFormHtml } = await import('../frontend/js/admin/guardian-consent-paper.js');
  const html = paperConsentFormHtml({ volunteerName: 'Sam <b>Young</b>', today: '2026-11-29' });
  assert.match(html, /id="paperGuardianConsentForm"/);
  assert.match(html, /Sam &lt;b&gt;Young&lt;\/b&gt;/, 'volunteer name escaped');
  assert.doesNotMatch(html, /<b>Young/);
  for (const name of ['guardian_name', 'guardian_relationship', 'guardian_phone', 'guardian_email', 'consent_date', 'confirm']) {
    assert.match(html, new RegExp(`name="${name}"`), name);
  }
  assert.match(html, /type="date" name="consent_date" max="2026-11-29" value="2026-11-29" required/);
  assert.match(html, /type="checkbox" name="confirm"[^>]*required/);
  assert.match(html, /signed paper form/);
});

test('screen: builds the API body and reads field errors', async () => {
  const { paperConsentBody, paperConsentErrorText } = await import('../frontend/js/admin/guardian-consent-paper.js');
  assert.deepEqual(
    paperConsentBody({
      guardian_name: ' Pat ',
      guardian_relationship: 'Mother',
      guardian_phone: '',
      guardian_email: 'p@x.com',
      consent_date: '2026-11-20',
      confirm: 'true',
    }),
    { guardian_name: 'Pat', guardian_relationship: 'Mother', consent_date: '2026-11-20', guardian_email: 'p@x.com', confirm: true }
  );
  assert.equal(paperConsentBody({ guardian_name: 'Pat', confirm: null }).confirm, undefined);
  // The body the screen sends passes the route's validator.
  assert.equal(bodies.staffGuardianConsent.safeParse(paperConsentBody({ ...PAPER, confirm: 'true' })).success, true);
  assert.equal(
    paperConsentErrorText({ error: 'Check the consent form.', fields: { confirm: 'Tick it.', guardian_name: 'Name.' } }),
    'Name. Tick it.'
  );
  assert.equal(paperConsentErrorText({ error: 'Forbidden' }), 'Forbidden');
});

test('screen: volunteer profile panel uses the paper form and keeps withdraw', () => {
  const js = fs.readFileSync(path.join(ROOT, 'frontend', 'js', 'admin', 'volunteers.js'), 'utf8');
  assert.match(js, /from '\.\/guardian-consent-paper\.js'/);
  assert.match(js, /canRecordPaperConsent\(g\)/);
  assert.match(js, /bindPaperConsentForm\(\{/);
  assert.match(js, /withdrawGuardianConsentBtn/);
  assert.match(js, /method: 'DELETE'/);
  assert.match(js, /Entered by staff from a paper form/);
  const mod = fs.readFileSync(path.join(ROOT, 'frontend', 'js', 'admin', 'guardian-consent-paper.js'), 'utf8');
  assert.match(mod, /\/admin\/volunteers\/\$\{userId\}\/guardian-consent/);
  assert.match(mod, /method: 'POST'/);
  assert.doesNotMatch(mod, /innerHTML/, 'no raw HTML writes in the binder');
});
