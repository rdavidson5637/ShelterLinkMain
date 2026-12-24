'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('logout only leaves the page once the server has ended the session', () => {
  const source = read('frontend/js/auth.js');
  const logout = source.slice(source.indexOf('export async function logout()'), source.indexOf('export async function hasPendingWaivers'));
  const checks = logout.match(/if \(!\(await endServerSession\('\/auth\/logout(?:-all)?'\)\)\) \{\s*showStillSignedIn/g) || [];
  assert.equal(checks.length, 2, 'both logout and log out everywhere');
  assert.match(source, /You are still signed in/);
  assert.match(source, /keepalive: true/);
});

test('logout does not wait for a service worker that may never come', () => {
  const source = read('frontend/js/auth.js');
  assert.match(source, /serviceWorker\?\.getRegistration\('\/'\)/);
  assert.doesNotMatch(source, /await navigator\.serviceWorker\.ready/);
});

test('one wide field cannot push a form off the side of a phone', () => {
  assert.match(read('frontend/public/css/custom.css'), /\.form-grid > \*,\s*\.form-grid fieldset \{\s*min-width: 0;/);
});

test('volunteer cards on a phone have a number to tap', () => {
  assert.match(read('frontend/js/admin/volunteers.js'), /call\.href = `tel:/);
});
