'use strict';

// Sign-in and request limits on the real app, default limits, local Postgres (SL-PILOT-03).
// Everyone here shares one IP, like people on a shelter's wifi.

const assert = require('node:assert/strict');
const bcrypt = require('bcrypt');
const live = require('./helpers/liveDb');

const PASSWORD = 'Limits-test-pass-1';
const LIMIT_ENV = Object.keys(process.env).filter((key) => key.startsWith('RATE_LIMIT_'));
for (const key of LIMIT_ENV) delete process.env[key];

async function seed(admin) {
  const hash = bcrypt.hashSync(PASSWORD, 4);
  await admin.query(
    `INSERT INTO users (user_id, first_name, last_name, name, email, password, role, shelter_id) VALUES
       (1, 'Alma', 'Admin', 'Alma Admin', 'admin@example.test', $1, 'admin', 1),
       (2, 'Vera', 'Volunteer', 'Vera Volunteer', 'vera@example.test', $1, 'volunteer', 1),
       (3, 'Vic', 'Volunteer', 'Vic Volunteer', 'vic@example.test', $1, 'volunteer', 1)`,
    [hash]
  );
}

async function repeat(count, call) {
  const seen = {};
  for (let done = 0; done < count; done += 50) {
    const batch = Array.from({ length: Math.min(50, count - done) }, call);
    for (const res of await Promise.all(batch)) seen[res.status] = (seen[res.status] || 0) + 1;
  }
  return seen;
}

live.runLive({ dbName: 'shelterlink_limits_test', pgPort: 54331, env: { RATE_LIMIT_STORE: 'memory' } }, async ({ port, admin }) => {
  // The API limiter is off under NODE_ENV=test. Turn the real defaults on.
  process.env.NODE_ENV = 'development';
  await seed(admin);

  const get = (urlPath, cookie) => live.request(port, 'GET', urlPath, { cookie });
  const signIn = (email, password = PASSWORD) => live.request(port, 'POST', '/api/auth/login', { json: { email, password } });
  const cookieFor = async (email) => {
    const res = await signIn(email);
    assert.equal(res.status, 200, `login ${email}: ${res.text}`);
    return live.sessionCookie(res.setCookie);
  };

  // Signed out, and wrong password.
  assert.equal((await get('/api/auth/me')).status, 401, 'signed out is 401');
  const wrong = await signIn('admin@example.test', 'not-the-password');
  assert.equal(wrong.status, 401, 'wrong password is 401, not a limit');
  assert.equal(live.sessionCookie(wrong.setCookie), '', 'wrong password gives no session');

  const adminCookie = await cookieFor('admin@example.test');
  const vera = await cookieFor('vera@example.test');
  const vic = await cookieFor('vic@example.test');

  // A volunteer on a staff endpoint is refused, but stays signed in.
  assert.equal((await get('/api/admin/volunteers', vera)).status, 403, 'volunteer on a staff endpoint');
  assert.equal((await get('/api/auth/me', vera)).status, 200, 'volunteer still signed in after a 403');

  // 25 dashboard loads at 24 requests each.
  assert.deepEqual(await repeat(25 * 24, () => get('/api/auth/me', adminCookie)), { 200: 600 }, '25 dashboard loads');

  // Signed-out traffic on the same wifi runs out. Signed-in people do not notice.
  const guests = await repeat(320, () => get('/api/auth/me'));
  assert.ok(guests[429] > 0, `signed-out traffic is still limited: ${JSON.stringify(guests)}`);
  assert.equal((await get('/api/auth/me', adminCookie)).status, 200, 'admin unaffected by guests on the wifi');
  assert.equal((await get('/api/auth/me', vera)).status, 200, 'volunteer unaffected by guests on the wifi');

  // One person can run out. Nobody else does, and running out is 429, never 401.
  const heavy = await repeat(1600, () => get('/api/auth/me', vera));
  assert.ok(heavy[429] > 0, `a signed-in person is still limited: ${JSON.stringify(heavy)}`);
  assert.equal(heavy[401], undefined, 'busy is never reported as signed out');
  assert.equal((await get('/api/auth/me', vic)).status, 200, 'another volunteer on the wifi is unaffected');

  // Logout ends the session on the server.
  const out = await live.request(port, 'POST', '/api/auth/logout', { json: {}, cookie: adminCookie });
  assert.equal(out.status, 200, `logout: ${out.text}`);
  process.env.NODE_ENV = 'test'; // signed-out budget for this IP is spent above
  assert.equal((await get('/api/auth/me', adminCookie)).status, 401, 'old cookie after logout');

  // Session expiry: move the stored expiry back rather than wait an hour.
  assert.equal((await get('/api/auth/me', vic)).status, 200);
  const { rowCount } = await admin.query(
    `UPDATE session SET expire = now() - interval '1 minute' WHERE sess->>'userId' = '3'`
  );
  assert.equal(rowCount, 1, 'one stored session for the volunteer');
  assert.equal((await get('/api/auth/me', vic)).status, 401, 'expired session is signed out');
  console.log('Sign-in limits passed.');
}).then(() => process.exit(0), (error) => {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});
