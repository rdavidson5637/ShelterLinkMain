'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

test('API 404/5xx stay on the current page; a bare 403 still redirects', async () => {
  const { shouldRedirectStatus } = await import('../frontend/js/utils/apiErrorPolicy.js');

  assert.equal(shouldRedirectStatus(404), false);
  assert.equal(shouldRedirectStatus(503), false);
  assert.equal(shouldRedirectStatus(400), false);
  assert.equal(shouldRedirectStatus(429), false);
  assert.equal(shouldRedirectStatus(403), true);
  assert.equal(shouldRedirectStatus(403, 'Forbidden'), true);
  assert.equal(
    shouldRedirectStatus(403, 'This shift requires a clear accessni basic background check before you can claim it.'),
    false
  );
  // One failing dashboard panel must never replace the whole page.
  assert.equal(shouldRedirectStatus(500), false);
  assert.equal(shouldRedirectStatus(502), false);
});

test('server faults show the load problem banner; 503 and 4xx do not', async () => {
  const { shouldShowLoadProblem } = await import('../frontend/js/utils/apiErrorPolicy.js');
  assert.equal(shouldShowLoadProblem(500), true);
  assert.equal(shouldShowLoadProblem(502), true);
  assert.equal(shouldShowLoadProblem(503), false);
  assert.equal(shouldShowLoadProblem(404), false);
  assert.equal(shouldShowLoadProblem(429), false);
});

test('the 500 page retry button leaves the error page instead of reloading it', () => {
  const source = fs.readFileSync(path.join(__dirname, '../frontend/js/error/500.js'), 'utf8');
  assert.match(source, /location\.href = '\/launch'/);
  assert.doesNotMatch(source, /location\.reload\(/);
});

test('a rate limit or server fault is not treated as signed out', async () => {
  const { isTemporaryAuthStatus } = await import('../frontend/js/utils/apiErrorPolicy.js');
  assert.equal(isTemporaryAuthStatus(429), true);
  assert.equal(isTemporaryAuthStatus(500), true);
  assert.equal(isTemporaryAuthStatus(503), true);
  // Real sign-out answers still count as signed out.
  assert.equal(isTemporaryAuthStatus(401), false);
  assert.equal(isTemporaryAuthStatus(403), false);
});

test('login says why it failed instead of blaming the password', async () => {
  const { loginFailureMessage } = await import('../frontend/js/utils/apiErrorPolicy.js');
  assert.match(loginFailureMessage(429), /Wait 15 minutes/);
  assert.match(loginFailureMessage(500, 'Internal server error'), /could not sign you in/);
  assert.equal(loginFailureMessage(401, 'Invalid credentials'), 'Invalid credentials');
});
