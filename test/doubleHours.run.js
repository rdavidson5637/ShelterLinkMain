'use strict';

const assert = require('node:assert/strict');
const bcrypt = require('bcrypt');
const live = require('./helpers/liveDb');

const PASSWORD = 'Double-hours-1';

live.runLive({ dbName: 'shelterlink_double_test', pgPort: 54341 }, async ({ port, admin }) => {
  const hash = bcrypt.hashSync(PASSWORD, 4);
  await admin.query(
    `INSERT INTO users (user_id, first_name, last_name, name, email, password, role, shelter_id) VALUES
       (1, 'Alma', 'Admin', 'Alma Admin', 'admin@example.test', $1, 'admin', 1),
       (2, 'Vera', 'Volunteer', 'Vera Volunteer', 'vera@example.test', $1, 'volunteer', 1),
       (3, 'Will', 'Volunteer', 'Will Volunteer', 'will@example.test', $1, 'volunteer', 1)`, [hash]);
  await admin.query(
    `INSERT INTO opportunities (opportunity_id, title, location, start_date, end_date, shelter_id) VALUES
       (1, 'Dogs', 'Yard', '2026-12-01 09:00', '2026-12-01 12:00', 1),
       (2, 'Cats', 'Yard', '2026-12-01 13:00', '2026-12-01 15:00', 1)`);
  await admin.query(
    `INSERT INTO volunteer_hours (record_id, user_id, opportunity_id, date, hours, approved, verified_by_checkin, shelter_id) VALUES
       (1, 2, 1, '2026-12-01', 2.75, 1, 1, 1),  -- check-in recorded it
       (2, 2, 1, '2026-12-01', 3, 0, 0, 1),     -- and she logged it by hand
       (3, 2, 2, '2026-12-01', 2, 0, 0, 1),     -- another shift that day
       (4, 3, 1, '2026-12-01', 3, 0, 0, 1),     -- someone else, logged twice
       (5, 3, 1, '2026-12-01', 3, 0, 0, 1),
       (6, 2, 1, '2026-12-02', 1, 0, 0, 1),     -- another day
       (7, 2, NULL, '2026-12-01', 1, 0, 0, 1),  -- no shift to compare
       (8, 2, NULL, '2026-12-01', 1, 0, 0, 1)`);

  const login = await live.request(port, 'POST', '/api/auth/login', { json: { email: 'admin@example.test', password: PASSWORD } });
  const cookie = live.sessionCookie(login.setCookie);
  const res = await live.request(port, 'GET', '/api/hours/pending', { cookie });
  assert.equal(res.status, 200, res.text);
  const seen = Object.fromEntries(res.body.map((h) => [h.id, [h.same_shift_approved_hours, h.same_shift_waiting]]));
  assert.deepEqual(seen, {
    2: [2.75, 0], 3: [0, 0], 4: [0, 1], 5: [0, 1], 6: [0, 0], 7: [0, 0], 8: [0, 0],
  });
  console.log('Double hours passed.');
}).then(() => process.exit(0), (error) => {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});
