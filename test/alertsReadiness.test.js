'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('foster carers are told when no emergency number is set, never shown a made-up one', () => {
  const source = read('frontend/js/volunteer/foster.js');
  assert.match(source, /phone \|\| NO_EMERGENCY_PHONE/);
  assert.match(source, /not set in ShelterLink yet\. Use the contact details your shelter gave you\./);
  assert.doesNotMatch(source, /if \(data\.emergency_phone\)/);
});

test('volunteers are told when phone notifications are off', () => {
  assert.match(read('frontend/js/components/pushToggle.js'),
    /prefs\.configured === false[\s\S]{0,120}not switched on for ShelterLink yet/);
});

test('staff are warned before posting urgent cover that nobody will be alerted', () => {
  assert.match(read('controllers/urgentCoverController.js'), /alerts_on: isEmailConfigured\(\) \|\| pushService\.isConfigured\(\)/);
  assert.match(read('frontend/js/admin/urgent-cover.js'), /data\.alerts_on === false/);
});
