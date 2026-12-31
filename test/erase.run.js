'use strict';

// Erase, export and retention on the real app and a local Postgres.

const assert = require('node:assert/strict');
const bcrypt = require('bcrypt');
const live = require('./helpers/liveDb');

const PASSWORD = 'Erase-test-pass-1';
// Distinctive text put in every place that holds something about volunteer 2.
const SECRET = 'zebrafish';

async function seed(admin) {
  const hash = bcrypt.hashSync(PASSWORD, 4);
  const q = (sql, params) => admin.query(sql, params);
  await q(
    `INSERT INTO users (user_id, first_name, last_name, name, email, password, role, shelter_id, created_at, last_login) VALUES
       (1, 'Alma', 'Admin', 'Alma Admin', 'admin@example.test', $1, 'admin', 1, NOW(), NOW()),
       (2, 'Vera', '${SECRET}', 'Vera ${SECRET}', '${SECRET}@example.test', $1, 'volunteer', 1, NOW(), NOW()),
       (3, 'Works', 'Weekly', 'Works Weekly', 'weekly@example.test', $1, 'volunteer', 1, NOW() - INTERVAL '3 years', NOW() - INTERVAL '2 years'),
       (4, 'Long', 'Gone', 'Long Gone', 'gone@example.test', $1, 'volunteer', 1, NOW() - INTERVAL '3 years', NOW() - INTERVAL '2 years'),
       (5, 'Has', 'Dog', 'Has Dog', 'dog@example.test', $1, 'volunteer', 1, NOW() - INTERVAL '3 years', NOW() - INTERVAL '2 years'),
       (6, 'Stays', 'Signedin', 'Stays Signedin', 'signedin@example.test', $1, 'volunteer', 1, NOW() - INTERVAL '3 years', NOW() - INTERVAL '2 years'),
       (7, 'Wanda', 'Waiting', 'Wanda Waiting', 'wanda@example.test', $1, 'volunteer', 1, NOW(), NOW())`,
    [hash]
  );
  await q(`INSERT INTO volunteer_profiles (user_id, date_of_birth, address, emergency_contact, approved, shelter_id)
           SELECT user_id, '1990-01-01', CASE WHEN user_id = 2 THEN '1 ${SECRET} Road' ELSE '2 Test Road' END, 'Test 07700 900111', 1, 1 FROM users WHERE role = 'volunteer'`);
  await q(`INSERT INTO opportunities (opportunity_id, title, location, start_date, end_date, max_volunteers, status, shelter_id) VALUES
             (1, 'Last month', 'Yard', NOW() - INTERVAL '30 days', NOW() - INTERVAL '30 days', 5, 'open', 1),
             (2, 'Next month', 'Yard', NOW() + INTERVAL '30 days', NOW() + INTERVAL '30 days', 1, 'open', 1)`);
  await q(`INSERT INTO applications (application_id, user_id, opportunity_id, status, notes, rejection_reason, shelter_id) VALUES
             (10, 2, 1, 'accepted', 'note ${SECRET}', 'reason ${SECRET}', 1),
             (11, 2, 2, 'accepted', NULL, NULL, 1),
             (12, 3, 1, 'accepted', NULL, NULL, 1),
             (13, 7, 2, 'waitlisted', NULL, NULL, 1)`);
  await q(`INSERT INTO volunteer_hours (user_id, opportunity_id, date, hours, approved, shelter_id) VALUES (2, 1, CURRENT_DATE - 30, 3, 1, 1)`);
  await q(`INSERT INTO shift_feedback (application_id, rating, comment, shelter_id) VALUES (10, 4, 'comment ${SECRET}', 1)`);
  await q(`INSERT INTO swap_requests (id, application_id, status, claim_token, shelter_id) VALUES (1, 11, 'open', 'swap-token', 1)`);
  await q(`INSERT INTO shelter_events (id, title, description, location, capacity, event_date, shelter_id) VALUES (1, 'Open day', 'Come along', 'Yard', 50, CURRENT_DATE + 20, 1)`);
  await q(`INSERT INTO shelter_event_signups (event_id, user_id, shelter_id) VALUES (1, 2, 1)`);
  await q(`INSERT INTO animals (id, name, species, shelter_id) VALUES (1, 'Bella', 'dog', 1)`);
  await q(`INSERT INTO foster_placements (animal_id, user_id, started_on, status, shelter_id) VALUES (1, 5, CURRENT_DATE - 900, 'active', 1)`);
  await q(`INSERT INTO transport_runs (id, title, run_date, status, created_by, shelter_id) VALUES (1, 'Vet run', CURRENT_DATE + 5, 'covered', 1, 1)`);
  await q(`INSERT INTO transport_legs (id, run_id, leg_order, from_location, to_location, claimed_by, claimed_at, shelter_id) VALUES (1, 1, 1, 'A', 'B', 2, NOW(), 1)`);
  await q(`INSERT INTO shelter_settings (shelter_id, retention_inactive_months) VALUES (1, 12)
           ON CONFLICT (shelter_id) DO UPDATE SET retention_inactive_months = 12`);
}

/** Every text column in the database that still holds the word. */
async function whereIs(admin, word) {
  const { rows: columns } = await admin.query(
    `SELECT table_name, column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND data_type IN ('text', 'character varying', 'json', 'jsonb')`
  );
  const found = [];
  for (const { table_name: table, column_name: column } of columns) {
    const { rows } = await admin.query(
      `SELECT COUNT(*)::int AS n FROM "${table}" WHERE "${column}"::text ILIKE $1`, [`%${word}%`]
    );
    if (rows[0].n) found.push(`${table}.${column}`);
  }
  return found.sort();
}

live.runLive({ dbName: 'shelterlink_erase_test', pgPort: 54337 }, async ({ port, admin }) => {
  await seed(admin);
  const signIn = async (email) => {
    const res = await live.request(port, 'POST', '/api/auth/login', { json: { email, password: PASSWORD } });
    assert.equal(res.status, 200, res.text);
    const cookie = live.sessionCookie(res.setCookie);
    return (method, urlPath, json) => live.request(port, method, urlPath, { json, cookie });
  };
  const manager = await signIn('admin@example.test');
  const vera = await signIn(`${SECRET}@example.test`);
  // Signed in now, but last_login was two years ago: a session that kept renewing.
  await signIn('signedin@example.test');
  await admin.query(`UPDATE users SET last_login = NOW() - INTERVAL '2 years' WHERE user_id = 6`);
  const one = async (sql) => (await admin.query(sql)).rows[0];

  // Retention only finds the person who is really gone.
  const preview = await manager('GET', '/api/admin/gdpr/retention/preview');
  assert.equal(preview.status, 200, preview.text);
  assert.deepEqual(preview.body.candidates.map((c) => c.user_id), [4], preview.text);

  // Their own download includes what they wrote and signed up to.
  const mine = await vera('GET', '/api/volunteer/data-export');
  assert.equal(mine.status, 200, mine.text);
  assert.match(mine.body.shift_feedback[0].comment, /zebrafish/);
  assert.equal(mine.body.event_signups[0].title, 'Open day');
  assert.ok(Array.isArray(mine.body.certificates));

  // Someone with an animal at home is not erased by accident.
  const fostering = await manager('POST', '/api/admin/gdpr/volunteers/5/erase', { confirmation: 'DELETE' });
  assert.equal(fostering.status, 409, fostering.text);
  assert.match(fostering.body.error, /foster/i);

  const erased = await manager('POST', '/api/admin/gdpr/volunteers/2/erase', { confirmation: 'DELETE' });
  assert.equal(erased.status, 200, erased.text);
  assert.deepEqual(await whereIs(admin, SECRET), [], 'nothing about them is left anywhere');
  assert.equal((await vera('GET', '/api/volunteer/profile')).status, 401);
  assert.equal(Number((await one('SELECT SUM(hours) AS n FROM volunteer_hours WHERE user_id = 2')).n), 3, 'hours stay');

  // They no longer hold a place, a swap, an event or a drive.
  assert.equal((await one('SELECT status FROM applications WHERE application_id = 11')).status, 'cancelled');
  assert.equal((await one('SELECT status FROM applications WHERE application_id = 10')).status, 'accepted', 'history stays');
  assert.equal((await one('SELECT status FROM swap_requests WHERE id = 1')).status, 'cancelled');
  assert.ok((await one('SELECT cancelled_at FROM shelter_event_signups WHERE event_id = 1')).cancelled_at);
  assert.equal((await one('SELECT claimed_by FROM transport_legs WHERE id = 1')).claimed_by, null);
  assert.equal((await one('SELECT status FROM transport_runs WHERE id = 1')).status, 'open');
  // The place goes to the next person waiting.
  assert.equal((await one('SELECT user_id FROM waitlist_offers WHERE opportunity_id = 2')).user_id, 7);

  console.log('Erase and retention passed.');
}).then(() => process.exit(0), (error) => {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});
