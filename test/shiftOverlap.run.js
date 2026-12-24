'use strict';

// Overlapping shift warnings on the real app and a local Postgres.

const assert = require('node:assert/strict');
const bcrypt = require('bcrypt');
const live = require('./helpers/liveDb');

const PASSWORD = 'Overlap-test-pass-1';
const DAY = '2031-03-04';

async function seed(admin) {
  const hash = bcrypt.hashSync(PASSWORD, 4);
  await admin.query(
    `INSERT INTO users (user_id, first_name, last_name, name, email, password, role, shelter_id) VALUES
       (1, 'Alma', 'Admin', 'Alma Admin', 'admin@example.test', $1, 'admin', 1),
       (2, 'Vera', 'Volunteer', 'Vera Volunteer', 'vera@example.test', $1, 'volunteer', 1),
       (3, 'Vic', 'Volunteer', 'Vic Volunteer', 'vic@example.test', $1, 'volunteer', 1)`,
    [hash]
  );
  await admin.query(
    `INSERT INTO volunteer_profiles (user_id, date_of_birth, address, emergency_contact, approved, shelter_id)
     VALUES (2, '1990-01-01', '1 Test Road', 'Test 07700 900111', 1, 1),
            (3, '1990-01-01', '2 Test Road', 'Test 07700 900112', 1, 1)`
  );
  const shifts = [
    [1, 'Kennels', '10:00', '12:00', 'open'],
    [2, 'Cattery', '11:00', '13:00', 'open'],
    [3, 'Dog walking', '12:00', '14:00', 'open'], // starts as Kennels ends
    [4, 'Laundry', '09:00', '15:00', 'open'], // covers the whole day
    [5, 'Called off', '10:00', '12:00', 'cancelled'],
    [6, 'Reception', '11:30', '12:30', 'open'],
  ];
  for (const [id, title, start, end, status] of shifts) {
    await admin.query(
      `INSERT INTO opportunities (opportunity_id, title, location, start_date, end_date, max_volunteers, status, shelter_id)
       VALUES ($1, $2, 'Yard', $3, $4, 5, $5, 1)`,
      [id, title, `${DAY} ${start}:00`, `${DAY} ${end}:00`, status]
    );
  }
}

live.runLive({ dbName: 'shelterlink_overlap_test', pgPort: 54332 }, async ({ port, admin }) => {
  await seed(admin);
  const signIn = async (email) => {
    const res = await live.request(port, 'POST', '/api/auth/login', { json: { email, password: PASSWORD } });
    assert.equal(res.status, 200, res.text);
    const cookie = live.sessionCookie(res.setCookie);
    return (method, urlPath, json) => live.request(port, method, urlPath, { json, cookie });
  };
  const manager = await signIn('admin@example.test');
  const vera = await signIn('vera@example.test');
  const vic = await signIn('vic@example.test');
  const signUp = (who, opportunityId, extra = {}) => who('POST', '/api/applications', { opportunityId, ...extra });
  const count = async (sql, params) => Number((await admin.query(sql, params)).rows[0].n);
  const applied = (user, shift) =>
    count('SELECT COUNT(*) n FROM applications WHERE user_id = $1 AND opportunity_id = $2', [user, shift]);
  const appId = async (user, shift) => (await admin.query(
    'SELECT application_id FROM applications WHERE user_id = $1 AND opportunity_id = $2', [user, shift]
  )).rows[0].application_id;

  // Volunteer sign-up: first shift is clean, an overlap warns and saves nothing.
  assert.equal((await signUp(vera, 1)).status, 201, 'first shift');
  const warned = await signUp(vera, 2);
  assert.equal(warned.status, 409, warned.text);
  assert.equal(warned.body.code, 'shift_overlap');
  assert.match(warned.body.error, /You already have a shift at the same time: Kennels, Tue 4 Mar 2031, 10:00 to 12:00\./);
  assert.deepEqual(warned.body.overlaps.map((o) => o.title), ['Kennels']);
  assert.equal(await applied(2, 2), 0, 'nothing saved until they say yes');
  // Only a real yes counts.
  assert.equal((await signUp(vera, 2, { confirm_overlap: false })).status, 409);
  assert.equal((await signUp(vera, 2, { confirm_overlap: 'yes' })).status, 400);
  // A yes goes through: a warning, not a block.
  assert.equal((await signUp(vera, 2, { confirm_overlap: true })).status, 201);

  // Clean: back to back, and a cancelled shift at the same time.
  assert.equal((await signUp(vic, 1)).status, 201);
  assert.equal((await signUp(vic, 3)).status, 201, 'back-to-back shifts do not overlap');
  await admin.query(`INSERT INTO applications (user_id, opportunity_id, status, shelter_id) VALUES (3, 5, 'accepted', 1)`);
  await admin.query('DELETE FROM applications WHERE user_id = 3 AND opportunity_id IN (1, 3)');
  assert.equal((await signUp(vic, 1)).status, 201, 'a cancelled shift is ignored');
  // A longer shift that contains the other one.
  assert.equal((await signUp(vic, 4)).status, 409, 'containing shift');

  // Manager accept: two pending requests are not a clash yet, two accepted are.
  const first = await appId(2, 1);
  const second = await appId(2, 2);
  assert.equal((await manager('PUT', `/api/applications/${first}`, { status: 'accepted' })).status, 200);
  const clash = await manager('PUT', `/api/applications/${second}`, { status: 'accepted' });
  assert.equal(clash.status, 409, clash.text);
  assert.equal(clash.body.code, 'shift_overlap');
  assert.match(clash.body.error, /This volunteer is already booked at the same time: Kennels/);
  assert.equal(await count(`SELECT COUNT(*) n FROM applications WHERE application_id = $1 AND status = 'pending'`, [second]), 1);
  // A yes accepts.
  assert.equal((await manager('PUT', `/api/applications/${second}`, { status: 'accepted', confirm_overlap: true })).status, 200);
  // Someone else's booking is not this volunteer's clash.
  assert.equal((await manager('PUT', `/api/applications/${await appId(3, 1)}`, { status: 'accepted' })).status, 200);

  // Covering someone else's shift warns too.
  const offered = await vera('POST', `/api/applications/${second}/swap`, {});
  assert.equal(offered.status, 201, offered.text);
  const claimUrl = `/api/applications/swaps/${offered.body.swap.id}/claim`;
  const cover = await vic('POST', claimUrl, {});
  assert.equal(cover.status, 409, cover.text);
  assert.equal(cover.body.code, 'shift_overlap');
  assert.equal((await vic('POST', claimUrl, { confirm_overlap: true })).status, 200);

  // A waitlist place warns, keeps the offer open, and a yes claims it.
  await admin.query(`INSERT INTO applications (user_id, opportunity_id, status, shelter_id) VALUES (3, 6, 'waitlisted', 1)`);
  await admin.query(
    `INSERT INTO waitlist_offers (shelter_id, opportunity_id, application_id, user_id, claim_token)
     VALUES (1, 6, $1, 3, 'overlap-test-token')`,
    [await appId(3, 6)]
  );
  const claim = (extra) => vic('POST', '/api/applications/waitlist/claim-by-token', { token: 'overlap-test-token', ...extra });
  const place = await claim();
  assert.equal(place.status, 409, place.text);
  assert.equal(place.body.code, 'shift_overlap');
  const claimed = await claim({ confirm_overlap: true });
  assert.equal(claimed.status, 200, claimed.text);

  console.log('Overlap warnings passed.');
}).then(() => process.exit(0), (error) => {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});
