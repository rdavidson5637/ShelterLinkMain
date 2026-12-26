'use strict';

// People pressing the same button at the same moment, on the real app and a
// local Postgres. A mock cannot show these: they need real row locks.

const assert = require('node:assert/strict');
const bcrypt = require('bcrypt');
const live = require('./helpers/liveDb');
const { nowLocalSql, todayIso } = require('../utils/shelterTime');

const PASSWORD = 'Seat-race-pass-1';
const VOLUNTEERS = [2, 3, 4, 5, 6, 7];

async function seed(admin) {
  const hash = bcrypt.hashSync(PASSWORD, 4);
  await admin.query(
    `INSERT INTO users (user_id, first_name, last_name, name, email, password, role, shelter_id)
     VALUES (1, 'Alma', 'Admin', 'Alma Admin', 'admin@example.test', $1, 'admin', 1)`,
    [hash]
  );
  for (const id of VOLUNTEERS) {
    await admin.query(
      `INSERT INTO users (user_id, first_name, last_name, name, email, password, role, shelter_id)
       VALUES ($1::int, 'Vol', 'Unteer', 'Vol Unteer', 'v' || $1::int || '@example.test', $2, 'volunteer', 1)`,
      [id, hash]
    );
    await admin.query(
      `INSERT INTO volunteer_profiles (user_id, date_of_birth, address, emergency_contact, approved, shelter_id)
       VALUES ($1, '1990-01-01', '1 Test Road', 'Test 07700 900111', 1, 1)`,
      [id]
    );
  }
  const now = nowLocalSql();
  const shifts = [
    [1, 'One place', '2031-03-04 10:00:00', '2031-03-04 12:00:00', 1],
    [2, 'Ten places', '2031-03-05 10:00:00', '2031-03-05 12:00:00', 10],
    [3, 'Double tap', '2031-03-06 10:00:00', '2031-03-06 12:00:00', 5],
    [4, 'On now', now, `${todayIso()} 23:59:00`, 5],
  ];
  for (const [id, title, start, end, max] of shifts) {
    await admin.query(
      `INSERT INTO opportunities (opportunity_id, title, location, start_date, end_date, max_volunteers, status, check_in_code, shelter_id)
       VALUES ($1, $2, 'Yard', $3, $4, $5, 'open', 'ABC123', 1)`,
      [id, title, start, end, max]
    );
  }
  for (const id of VOLUNTEERS) {
    await admin.query(
      `INSERT INTO applications (application_id, user_id, opportunity_id, status, shelter_id) VALUES ($1, $1, 1, 'pending', 1)`,
      [id]
    );
  }
  await admin.query(`INSERT INTO applications (application_id, user_id, opportunity_id, status, shelter_id) VALUES (50, 2, 4, 'accepted', 1)`);
  await admin.query(
    `INSERT INTO group_bookings (id, opportunity_id, group_name, contact_name, contact_email, size, status, shelter_id) VALUES
       (1, 2, 'Scouts', 'A', 'a@example.test', 8, 'pending', 1),
       (2, 2, 'School', 'B', 'b@example.test', 8, 'pending', 1)`
  );
  await admin.query(`SELECT setval(pg_get_serial_sequence('applications', 'application_id'), 1000)`);
}

const statuses = (results) => results.map((r) => r.status).sort();

live.runLive({ dbName: 'shelterlink_seats_test', pgPort: 54335 }, async ({ port, admin }) => {
  await seed(admin);
  const signIn = async (email) => {
    const res = await live.request(port, 'POST', '/api/auth/login', { json: { email, password: PASSWORD } });
    assert.equal(res.status, 200, res.text);
    const cookie = live.sessionCookie(res.setCookie);
    return (method, urlPath, json) => live.request(port, method, urlPath, { json, cookie });
  };
  const manager = await signIn('admin@example.test');
  const volunteer = await signIn('v2@example.test');
  const one = async (sql) => (await admin.query(sql)).rows[0].n;

  // Six people waiting for one place, all accepted at once: one gets it.
  const accepts = await Promise.all(
    VOLUNTEERS.map((id) => manager('PUT', `/api/applications/${id}`, { status: 'accepted' }))
  );
  assert.equal(
    Number(await one(`SELECT COUNT(*) n FROM applications WHERE opportunity_id = 1 AND status = 'accepted'`)), 1,
    'one place, one accepted volunteer'
  );
  assert.deepEqual(statuses(accepts), [200, 400, 400, 400, 400, 400]);
  assert.match(accepts.find((r) => r.status === 400).body.error, /full capacity/);

  // Accept pressed twice for the last place: both presses say yes.
  await admin.query(`UPDATE applications SET status = 'pending' WHERE opportunity_id = 1`);
  const twice = await Promise.all([1, 2].map(() => manager('PUT', '/api/applications/3', { status: 'accepted' })));
  assert.deepEqual(statuses(twice), [200, 200], twice.map((r) => r.text).join('\n'));

  // Two groups of eight for ten places: one is confirmed.
  const groups = await Promise.all([1, 2].map((id) => manager('POST', `/api/group-bookings/${id}/confirm`, {})));
  assert.equal(
    Number(await one(`SELECT COALESCE(SUM(size), 0) n FROM group_bookings WHERE opportunity_id = 2 AND status = 'confirmed'`)), 8,
    'ten places, one group of eight'
  );
  assert.deepEqual(statuses(groups), [200, 400]);

  // The sign-up button pressed five times: one booking and a plain answer.
  const taps = await Promise.all(
    [1, 2, 3, 4, 5].map(() => volunteer('POST', '/api/applications', { opportunityId: 3 }))
  );
  assert.deepEqual(statuses(taps), [201, 409, 409, 409, 409], taps.map((r) => r.text).join('\n'));

  // Check in pressed twice: one check-in, and never an empty answer.
  const ins = await Promise.all([1, 2].map(() => volunteer('POST', '/api/applications/50/check-in', { code: 'ABC123' })));
  assert.deepEqual(statuses(ins), [200, 400], ins.map((r) => r.text).join('\n'));

  // If saving the hours fails, the check-out is undone so it can be retried.
  await admin.query(`UPDATE applications SET checked_in_at = checked_in_at - INTERVAL '2 hours' WHERE application_id = 50`);
  await admin.query(`ALTER TABLE volunteer_hours ADD CONSTRAINT hours_blocked CHECK (hours < 0) NOT VALID`);
  assert.equal((await volunteer('POST', '/api/applications/50/check-out', { code: 'ABC123' })).status, 500);
  await admin.query('ALTER TABLE volunteer_hours DROP CONSTRAINT hours_blocked');
  const out = await volunteer('POST', '/api/applications/50/check-out', { code: 'ABC123' });
  assert.equal(out.status, 200, out.text);
  assert.equal(Number(await one('SELECT SUM(hours) n FROM volunteer_hours WHERE user_id = 2')), 2);

  console.log('Seat races passed.');
}).then(() => process.exit(0), (error) => {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});
