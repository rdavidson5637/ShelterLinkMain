'use strict';

// Admin-made password links on the real app and a local Postgres.

const assert = require('node:assert/strict');
const bcrypt = require('bcrypt');
const live = require('./helpers/liveDb');

const OLD = 'Old-kennel-pass-11';
const NEW = 'New-kennel-pass-22';

for (const key of ['EMAIL_HOST', 'EMAIL_FROM', 'EMAIL_USER', 'EMAIL_PASS']) process.env[key] = '';

live.runLive({ dbName: 'shelterlink_pwlink_test', pgPort: 54334, env: { PWNED_PASSWORD_CHECK: 'off' } }, async ({ port, admin }) => {
  const hash = bcrypt.hashSync(OLD, 4);
  await admin.query(`INSERT INTO shelters (id, name, slug) VALUES (2, 'Hillside Rescue', 'hillside')`);
  await admin.query(
    `INSERT INTO users (user_id, first_name, last_name, name, email, password, role, shelter_id) VALUES
       (1, 'Alma', 'Admin', 'Alma Admin', 'admin@example.test', $1, 'admin', 1),
       (2, 'Vera', 'Volunteer', 'Vera Volunteer', 'vera@example.test', $1, 'volunteer', 1),
       (3, 'Sam', 'Staff', 'Sam Staff', 'staff@example.test', $1, 'staff', 1),
       (4, 'Olive', 'Owner', 'Olive Owner', 'owner@example.test', $1, 'volunteer', 1),
       (5, 'Della', 'Dual', 'Della Dual', 'dual@example.test', $1, 'volunteer', 1),
       (6, 'Bea', 'Other', 'Bea Other', 'other@example.test', $1, 'volunteer', 2)`,
    [hash]
  );
  await admin.query('INSERT INTO platform_owners (user_id) VALUES (4)');
  await admin.query(`INSERT INTO memberships (user_id, shelter_id, role) VALUES (5, 2, 'admin')
    ON CONFLICT (user_id, shelter_id) DO UPDATE SET role = 'admin'`);

  const login = (email, password) => live.request(port, 'POST', '/api/auth/login', { json: { email, password } });
  const cookieOf = async (email) => {
    const res = await login(email, OLD);
    assert.equal(res.status, 200, res.text);
    return live.sessionCookie(res.setCookie);
  };
  const make = (cookie, id) => live.request(port, 'POST', `/api/admin/volunteers/${id}/password-link`, { json: {}, cookie });
  const reset = (token, password) => live.request(port, 'POST', '/api/auth/reset-password', { json: { token, password } });

  const alma = await cookieOf('admin@example.test');
  const sam = await cookieOf('staff@example.test');
  const vera = await cookieOf('vera@example.test');

  // Who may make one.
  assert.equal((await make(undefined, 2)).status, 401, 'signed out');
  assert.equal((await make(vera, 2)).status, 403, 'volunteer');
  assert.equal((await make(sam, 2)).status, 403, 'staff');

  // Who one may be made for.
  assert.equal((await make(alma, 1)).status, 404, 'an admin, including yourself');
  assert.equal((await make(alma, 3)).status, 404, 'staff');
  assert.equal((await make(alma, 6)).status, 404, 'another shelter');
  assert.equal((await make(alma, 4)).status, 403, 'a platform owner who also volunteers');
  assert.equal((await make(alma, 5)).status, 403, 'an admin at another shelter who volunteers here');
  const tokens = await admin.query('SELECT COUNT(*)::int n FROM users WHERE reset_token IS NOT NULL');
  assert.equal(tokens.rows[0].n, 0, 'no refused request leaves a token behind');

  // The link works once, replaces the password and ends old sessions.
  const made = await make(alma, 2);
  assert.equal(made.status, 201, made.text);
  const token = new URL(made.body.link).searchParams.get('token');
  const stored = (await admin.query('SELECT reset_token, reset_token_expires FROM users WHERE user_id = 2')).rows[0];
  assert.notEqual(stored.reset_token, token, 'only a hash is stored');
  const audit = (await admin.query(`SELECT * FROM audit_log WHERE action = 'volunteer.password_link.create'`)).rows;
  assert.equal(audit.length, 1);
  assert.equal(Number(audit[0].user_id), 1);
  assert.ok(!JSON.stringify(audit).includes(token), 'the link is not in the audit log');

  assert.equal((await reset(token, NEW)).status, 200);
  assert.equal((await live.request(port, 'GET', '/api/auth/me', { cookie: vera })).status, 401, 'old session ended');
  assert.equal((await login('vera@example.test', OLD)).status, 401);
  assert.equal((await login('vera@example.test', NEW)).status, 200);
  assert.equal((await reset(token, OLD)).status, 400, 'works once');

  // A newer link replaces an older one, and an expired one is refused.
  const first = new URL((await make(alma, 2)).body.link).searchParams.get('token');
  const second = new URL((await make(alma, 2)).body.link).searchParams.get('token');
  assert.equal((await reset(first, OLD)).status, 400, 'older link replaced');
  await admin.query(`UPDATE users SET reset_token_expires = now() - interval '1 day' WHERE user_id = 2`);
  assert.equal((await reset(second, OLD)).status, 400, 'expired link');
  console.log('Password links passed.');
}).then(() => process.exit(0), (error) => {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});
