'use strict';

// Finished shifts on the real app and a local Postgres.

const assert = require('node:assert/strict');
const bcrypt = require('bcrypt');
const live = require('./helpers/liveDb');

const PASSWORD = 'Finished-test-1';

live.runLive({ dbName: 'shelterlink_finished_test', pgPort: 54338 }, async ({ port, admin }) => {
  const hash = bcrypt.hashSync(PASSWORD, 4);
  await admin.query(
    `INSERT INTO users (user_id, first_name, last_name, name, email, password, role, shelter_id) VALUES
       (1, 'Alma', 'Admin', 'Alma Admin', 'admin@example.test', $1, 'admin', 1),
       (2, 'Vera', 'Volunteer', 'Vera Volunteer', 'vera@example.test', $1, 'volunteer', 1)`, [hash]);
  await admin.query(
    `INSERT INTO volunteer_profiles (user_id, date_of_birth, address, emergency_contact, approved, shelter_id)
     VALUES (2, '1990-01-01', '1 Test Road', 'Test 07700 900111', 1, 1)`);
  // Shift times are the shelter's clock.
  await admin.query(
    `INSERT INTO opportunities (opportunity_id, title, location, start_date, end_date, max_volunteers, status, shelter_id)
     SELECT id, title, 'Yard', here + s, here + s + INTERVAL '2 hours', 5, 'open', 1
       FROM (VALUES (1, 'Just finished', INTERVAL '-3 hours'), (2, 'On now', INTERVAL '-1 hour'),
                    (3, 'Tomorrow', INTERVAL '1 day'), (4, 'Old', INTERVAL '-100 days'),
                    (5, 'Old and mine', INTERVAL '-100 days'), (6, 'Last month', INTERVAL '-30 days')) v(id, title, s),
            (SELECT CURRENT_TIMESTAMP AT TIME ZONE 'Europe/London' AS here) clock`);
  await admin.query(`INSERT INTO applications (user_id, opportunity_id, status, shelter_id) VALUES (2, 5, 'accepted', 1)`);
  const signIn = async (email) => {
    const res = await live.request(port, 'POST', '/api/auth/login', { json: { email, password: PASSWORD } });
    assert.equal(res.status, 200, res.text);
    const cookie = live.sessionCookie(res.setCookie);
    return (method, urlPath, json) => live.request(port, method, urlPath, { json, cookie });
  };
  const vera = await signIn('vera@example.test');
  const manager = await signIn('admin@example.test');

  const late = await vera('POST', '/api/applications', { opportunityId: 1 });
  assert.equal(late.status, 400, late.text);
  assert.match(late.body.error, /already finished/);
  assert.equal((await vera('POST', '/api/applications', { opportunityId: 2 })).status, 201, 'one still running is fine');
  assert.equal((await vera('POST', '/api/applications', { opportunityId: 3 })).status, 201);

  const titles = (res) => res.body.map((o) => o.title).sort();
  assert.deepEqual(titles(await vera('GET', '/api/opportunities')),
    ['Just finished', 'Last month', 'Old and mine', 'On now', 'Tomorrow']);
  assert.equal((await manager('GET', '/api/opportunities')).body.length, 6, 'staff still see everything');

  console.log('Finished shifts passed.');
}).then(() => process.exit(0), (error) => {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});
