'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

process.env.NODE_ENV = 'test';
const mock = require('./helpers/mockDb');
const { spawnLiveRun } = require('./helpers/liveDb');
const { requireEmailForStaff, requireEmailForReset } = require('../middleware/requireEmail');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const KEYS = ['EMAIL_HOST', 'EMAIL_FROM', 'EMAIL_USER', 'EMAIL_PASS'];

function withEmail(values, fn) {
  const before = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
  for (const key of KEYS) delete process.env[key];
  Object.assign(process.env, values);
  try {
    return fn();
  } finally {
    for (const key of KEYS) {
      if (before[key] === undefined) delete process.env[key];
      else process.env[key] = before[key];
    }
  }
}

function call(middleware) {
  const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
  let passed = false;
  middleware({ body: { email: 'someone@example.test' } }, res, () => { passed = true; });
  return { res, passed };
}

test('with no email provider, a reset request says no link was sent, for any address', () => {
  withEmail({}, () => {
    const { res, passed } = call(requireEmailForReset);
    assert.equal(passed, false);
    assert.equal(res.statusCode, 503);
    assert.equal(res.body.code, 'email_not_configured');
    assert.match(res.body.error, /no link was sent/);
    assert.doesNotMatch(res.body.error, /someone@example\.test/);
  });
});

test('with an email provider, the same routes carry on', () => {
  withEmail({ EMAIL_HOST: 'smtp.example.test', EMAIL_FROM: 'hello@example.test' }, () => {
    assert.equal(call(requireEmailForReset).passed, true);
    assert.equal(call(requireEmailForStaff).passed, true);
  });
});

test('every "send an email" route is covered, before anything is marked as sent', () => {
  assert.match(read('routes/auth.js'), /'\/forgot-password'.*requireEmailForReset, authController\.forgotPassword/);
  assert.match(read('routes/admin.js'), /post\('\/messages'.*requireEmailForStaff.*sendBulkMessage/);
  assert.match(read('routes/transport.js'), /chase'.*requireEmailForStaff.*chaseCover/);
  assert.match(read('routes/vetting.js'), /references'.*requireEmailForStaff.*requestReference/);
  assert.match(read('routes/vetting.js'), /references\/:id\/send',[\s\S]*?requireEmailForStaff,[\s\S]*?sendReferenceRequest/);
  assert.match(read('routes/events.js'), /\/:id\/email',[\s\S]*?requireEmailForStaff,[\s\S]*?emailAttendees/);
  assert.match(read('routes/announcements.js'), /\/:id\/email',[\s\S]*?requireEmailForStaff,[\s\S]*?emailAnnouncement/);
});

test('the forgot password page repeats what the server said instead of "a link has been sent"', async () => {
  const { forgotPasswordFeedback } = await import('../frontend/js/utils/forgotPasswordCopy.js');
  const off = forgotPasswordFeedback({ ok: false, status: 503 }, { code: 'email_not_configured', error: 'No link was sent.' });
  assert.deepEqual(off, { type: 'error', text: 'No link was sent.', hideForm: false });
  assert.equal(forgotPasswordFeedback({ ok: true, status: 200 }, {}).type, 'success');
});

test('a reference whose email failed goes back to ready to send', async () => {
  const Vetting = require('../models/Vetting');
  mock.resetCalls();
  mock.setHandler(async () => [{ affectedRows: 1 }]);
  await Vetting.markReferenceUnsent(42);
  assert.match(mock.lastCall().sql, /SET status = 'pending'/);
  assert.match(mock.lastCall().sql, /AND status = 'requested'/);
  assert.deepEqual(mock.lastCall().params, [42]);
});

test('urgent cover says when no alert reached anyone', async () => {
  const { alertsNote } = await import('../frontend/js/utils/urgentAlertsNote.js');
  assert.match(alertsNote({ recipients: 3, sent: 0, push: { sent: 0 } }), /No email or phone alerts went out/);
  assert.equal(alertsNote({ recipients: 3, sent: 1 }), '');
  assert.equal(alertsNote({ recipients: 3, sent: 0, push: { sent: 2 } }), '');
  assert.equal(alertsNote({ recipients: 0 }), '');
});

for (const state of ['off', 'on']) {
  test(`password reset and references are honest with email ${state}`, { timeout: 120000 },
    (t) => spawnLiveRun(t, path.join(__dirname, 'honestEmail.run.js'), [state]));
}
