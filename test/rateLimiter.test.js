'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { LIMITS, WINDOW_MS, useSharedStore, apiLimitFor, apiLimitKey } = require('../middleware/rateLimiter');

test('rate limiters match live production budgets', () => {
  assert.strictEqual(WINDOW_MS, 15 * 60 * 1000);
  assert.strictEqual(LIMITS.login, 15);
  assert.strictEqual(LIMITS.loginAccount, 5);
  assert.strictEqual(LIMITS.api, 300);
  assert.ok(LIMITS.register <= 10);
  assert.ok(LIMITS.registerEmail <= 5);
  assert.ok(LIMITS.forgotPassword <= 10);
  assert.strictEqual(LIMITS.forgotAccount, 5);
  const authRoute = fs.readFileSync(path.join(__dirname, '../routes/auth.js'), 'utf8');
  assert.match(authRoute, /forgotAccountLimiter,\s*forgotPasswordLimiter/);
  assert.match(authRoute, /registerEmailLimiter,\s*registerLimiter/);
  assert.ok(LIMITS.resetPassword <= 10);
  assert.ok(LIMITS.shelterApply <= 10);
  assert.ok(LIMITS.shelterApplyEmail <= 5);
  assert.strictEqual(LIMITS.groupBookingEmail, 3);
  const groupRoute = fs.readFileSync(path.join(__dirname, '../routes/groupBookings.js'), 'utf8');
  assert.match(groupRoute, /groupBookingEmailLimiter/);
  const publicRoute = fs.readFileSync(path.join(__dirname, '../routes/public.js'), 'utf8');
  assert.match(publicRoute, /shelterApplyEmailLimiter,\s*shelterApplyLimiter/);
});

test('non-production defaults to the in-process rate limit store', () => {
  assert.notStrictEqual(process.env.NODE_ENV, 'production');
  assert.strictEqual(useSharedStore(), false);
});

test('rate limiter wires a Postgres store for production', () => {
  const source = fs.readFileSync(path.join(__dirname, '../middleware/rateLimiter.js'), 'utf8');
  assert.match(source, /createPgRateLimitStore/);
  assert.match(source, /storeFor\('rl:login:'\)/);
  assert.match(source, /NODE_ENV === 'production'/);
  assert.match(source, /RATE_LIMIT_STORE/);
});

test('signed-in people each get their own API budget; signed-out traffic is per IP', () => {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = 'development';
  try {
    const guest = { ip: '203.0.113.7', session: {} };
    const manager = { ip: '203.0.113.7', session: { userId: 1 } };
    const volunteer = { ip: '203.0.113.7', session: { userId: 2 } };
    assert.strictEqual(apiLimitFor(guest), 300);
    assert.strictEqual(apiLimitFor(manager), 1500);
    assert.notStrictEqual(apiLimitKey(manager), apiLimitKey(volunteer));
    assert.notStrictEqual(apiLimitKey(manager), apiLimitKey(guest));
    // Only the server-side session decides. A request cannot name a user.
    const spoof = { ip: '203.0.113.7', session: {}, body: { userId: 9 }, query: { userId: 9 }, headers: { 'x-user-id': '9' } };
    assert.strictEqual(apiLimitKey(spoof), apiLimitKey(guest));
    assert.strictEqual(apiLimitFor(spoof), 300);
  } finally {
    process.env.NODE_ENV = previous;
  }
});
