'use strict';

// SL-NEXT-20: name the vetting scheme per shelter location. Northern Ireland
// (CCNI) shelters see AccessNI, England and Wales (CCEW) shelters see DBS, and
// anything else sees both names, so an NI shelter never gets DBS-only wording.
// Labels only: stored check types and vetting rules are unchanged.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

process.env.NODE_ENV = 'test';

const mock = require('./helpers/mockDb');

for (const mod of [
  '../utils/vettingScheme',
  '../utils/onboardingPipeline',
  '../models/ExpiryDashboard',
  '../models/ShelterBrand',
  '../models/Vetting',
]) {
  delete require.cache[require.resolve(mod)];
}

const VettingScheme = require('../utils/vettingScheme');
const { evaluateApplicantPipeline } = require('../utils/onboardingPipeline');
const ExpiryDashboard = require('../models/ExpiryDashboard');
const ShelterBrand = require('../models/ShelterBrand');
const Vetting = require('../models/Vetting');
const { runWithShelter } = require('../utils/shelterContext');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function regulatorHandler(regulator, extra) {
  return async (sql, params) => {
    if (/SELECT charity_regulator FROM shelters/i.test(sql)) {
      return [[{ charity_regulator: regulator }], []];
    }
    if (extra) return extra(sql, params);
    return [[], []];
  };
}

test('regulator maps to scheme: CCNI AccessNI, CCEW DBS, everything else both', () => {
  assert.equal(VettingScheme.schemeKeyForRegulator('ccni'), 'accessni');
  assert.equal(VettingScheme.schemeKeyForRegulator('CCNI'), 'accessni');
  assert.equal(VettingScheme.schemeKeyForRegulator('ccew'), 'dbs');
  for (const other of [null, undefined, '', 'oscr', 'cri', 'nonsense']) {
    assert.equal(VettingScheme.schemeKeyForRegulator(other), 'either');
  }
  assert.equal(VettingScheme.schemeName('accessni'), 'AccessNI');
  assert.equal(VettingScheme.schemeName('dbs'), 'DBS');
  assert.equal(VettingScheme.schemeName('either'), 'AccessNI / DBS');
  assert.equal(VettingScheme.schemeName('bogus'), 'AccessNI / DBS');
});

test('check type labels keep the stored accessni_* values and only rename the scheme', () => {
  assert.equal(VettingScheme.checkTypeLabel('accessni_basic', 'accessni'), 'AccessNI Basic');
  assert.equal(VettingScheme.checkTypeLabel('accessni_enhanced', 'dbs'), 'DBS Enhanced');
  assert.equal(VettingScheme.checkTypeLabel('accessni_standard', 'either'), 'AccessNI / DBS Standard');
  assert.equal(VettingScheme.checkTypeLabel('other', 'dbs'), 'Other check');
  assert.equal(VettingScheme.checkTypeLabel('mystery', 'dbs'), 'Background check');
  // Vetting logic is unchanged: no DBS check type was added.
  assert.deepEqual(
    [...Vetting.CHECK_TYPES].sort(),
    ['accessni_basic', 'accessni_enhanced', 'accessni_standard', 'other']
  );
});

test('no NI or unknown-location shelter is shown DBS-only wording', () => {
  for (const key of ['accessni', 'either']) {
    for (const type of Object.keys(VettingScheme.LEVELS)) {
      assert.match(VettingScheme.checkTypeLabel(type, key), /AccessNI/);
    }
    assert.match(VettingScheme.schemeName(key), /AccessNI/);
  }
});

test('currentSchemeKey reads the shelter regulator and falls back to both names', async () => {
  mock.setHandler(regulatorHandler('ccew'));
  assert.equal(await runWithShelter(3, () => VettingScheme.currentSchemeKey()), 'dbs');
  mock.setHandler(regulatorHandler('ccni'));
  assert.equal(await runWithShelter(3, () => VettingScheme.currentSchemeKey()), 'accessni');
  mock.setHandler(async () => { throw new Error('db down'); });
  assert.equal(await runWithShelter(3, () => VettingScheme.currentSchemeKey()), 'either');
  assert.equal(await VettingScheme.currentSchemeKey(), 'either');
  mock.setHandler(async () => [[], []]);
});

test('public brand payload carries the vetting scheme from charity_regulator', async () => {
  mock.setHandler(async (sql) => {
    if (/FROM shelters/i.test(sql)) {
      assert.match(sql, /charity_regulator/);
      return [[{ name: 'Lagan Rescue', slug: 'lagan', charity_regulator: 'ccew', has_logo: false }], []];
    }
    return [[], []];
  });
  const brand = await runWithShelter(4, () => ShelterBrand.getPublicBrand());
  assert.equal(brand.vettingScheme, 'dbs');
  mock.setHandler(async () => [[], []]);
  assert.match(read('controllers/brandController.js'), /vettingScheme: brand\.vettingScheme \|\| 'either'/);
});

test('onboarding next steps name the shelter scheme', () => {
  const base = { user_id: 1, has_profile: true, approved: 1, references_received: 1, pending_checks: 1, clear_checks: 0 };
  const dbs = evaluateApplicantPipeline(base, { vettingScheme: 'dbs' });
  assert.equal(dbs.next_step, 'Record DBS check outcome once received');
  const ni = evaluateApplicantPipeline(base, { vettingScheme: 'accessni' });
  assert.equal(ni.next_step, 'Record AccessNI check outcome once received');
  const unknown = evaluateApplicantPipeline(base);
  assert.equal(unknown.next_step, 'Record AccessNI / DBS check outcome once received');
  const flagged = evaluateApplicantPipeline({ ...base, flagged_checks: 1 }, { vettingScheme: 'dbs' });
  assert.equal(flagged.next_step, 'Review flagged DBS check');
});

test('expiry dashboard labels follow the shelter scheme', async () => {
  const checks = async (sql) => {
    if (/FROM background_checks/i.test(sql)) {
      return [[{
        id: 1, user_id: 2, check_type: 'accessni_enhanced', status: 'clear',
        expires_on: '2026-12-10', first_name: 'Sam', last_name: 'Lee', email: 's@example.com',
      }], []];
    }
    return [[], []];
  };
  const now = new Date('2026-12-01T12:00:00.000Z');
  mock.setHandler(regulatorHandler('ccew', checks));
  let result = await runWithShelter(1, () => ExpiryDashboard.listExpiring({ days: 30, now }));
  assert.equal(result.items[0].label, 'DBS Enhanced');
  mock.setHandler(regulatorHandler('ccni', checks));
  result = await runWithShelter(1, () => ExpiryDashboard.listExpiring({ days: 30, now }));
  assert.equal(result.items[0].label, 'AccessNI Enhanced');
  mock.setHandler(async () => [[], []]);
});

test('browser copy matches the server mapping and relabels options and spans', async () => {
  const mod = await import(pathToFileURL(path.join(ROOT, 'frontend/js/utils/vettingScheme.js')).href);
  for (const key of ['accessni', 'dbs', 'either', 'bogus']) {
    assert.equal(mod.schemeName(key), VettingScheme.schemeName(key));
    for (const type of ['accessni_basic', 'accessni_standard', 'accessni_enhanced', 'other', 'x']) {
      assert.equal(mod.checkTypeLabel(type, key), VettingScheme.checkTypeLabel(type, key));
    }
  }

  const span = { textContent: 'AccessNI / DBS' };
  const optA = { value: 'accessni_basic', textContent: 'AccessNI Basic' };
  const optOther = { value: 'other', textContent: 'Other' };
  const root = {
    querySelectorAll(sel) {
      if (sel === '[data-vetting-scheme]') return [span];
      if (sel === 'option') return [optA, optOther];
      return [];
    },
  };
  assert.equal(mod.applyVettingSchemeLabels('dbs', root), 'dbs');
  assert.equal(span.textContent, 'DBS');
  assert.equal(optA.textContent, 'DBS Basic');
  assert.equal(optOther.textContent, 'Other');
  assert.equal(mod.currentVettingScheme(), 'dbs');
  assert.equal(mod.applyVettingSchemeLabels('nope', root), 'either');
  assert.equal(span.textContent, 'AccessNI / DBS');

  const pipelineModel = await import(
    pathToFileURL(path.join(ROOT, 'frontend/js/utils/onboardingPipelineModel.js')).href
  );
  const facts = pipelineModel.buildEvidenceFacts({ evidence: { clear_checks: 1 } }, 'dbs');
  assert.ok(facts.includes('DBS clear'));
  assert.ok(pipelineModel.buildEvidenceFacts({ evidence: { pending_checks: 1 } }).includes('AccessNI / DBS pending'));
});

test('no page hard-codes AccessNI-only scheme wording any more', () => {
  const files = [
    'frontend/pages/admin/help/approve-bookings.html',
    'frontend/pages/admin/help/post-a-shift.html',
    'frontend/pages/admin/staff-guide.html',
    'frontend/pages/admin/security.html',
    'frontend/pages/volunteer/dashboard.html',
  ];
  for (const rel of files) {
    const html = read(rel);
    assert.match(html, /<span data-vetting-scheme>AccessNI \/ DBS<\/span>/, rel);
    assert.match(html, /src="\/js\/vettingSchemeLabels\.js"/, rel);
    assert.doesNotMatch(html.replace(/<span data-vetting-scheme>[^<]*<\/span>/g, ''), /AccessNI/, rel);
  }
  for (const rel of ['frontend/js/admin/dashboard.js', 'frontend/js/admin/volunteers.js']) {
    const js = read(rel);
    assert.doesNotMatch(js, /'AccessNI (Basic|Standard|Enhanced)'/, rel);
    assert.match(js, /loadVettingScheme\(\)/, rel);
  }
  assert.match(read('frontend/js/admin/create-opportunity.js'), /await loadVettingScheme\(\)/);
  assert.doesNotMatch(read('jobs/backgroundCheckExpiry.js'), /`AccessNI checks expiring/);
});

test('pricing note exists, states what is undecided, and presents no price as decided', () => {
  const note = read('docs/PRICING-NOTE-SMALL-SHELTERS.md');
  assert.match(note, /Not decided/i);
  assert.match(note, /Ryan/);
  assert.match(note, /not a published price list/i);
  // No currency amounts at all: options are described, never priced.
  assert.doesNotMatch(note, /[£$€]\s?\d/);
});
