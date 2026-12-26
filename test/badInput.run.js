'use strict';

// Requests through the real app and a local Postgres. Tests that call a
// controller directly miss a route wired up wrong or a save the database refuses.

const assert = require('node:assert/strict');
const bcrypt = require('bcrypt');
const live = require('./helpers/liveDb');

const PASSWORD = 'Bad-input-pass-1';

async function seed(admin) {
  const hash = bcrypt.hashSync(PASSWORD, 4);
  await admin.query(
    `INSERT INTO users (user_id, first_name, last_name, name, email, password, role, shelter_id) VALUES
       (1, 'Alma', 'Admin', 'Alma Admin', 'admin@example.test', $1, 'admin', 1),
       (2, 'Vera', 'Volunteer', 'Vera Volunteer', 'vera@example.test', $1, 'volunteer', 1)`,
    [hash]
  );
  await admin.query(
    `INSERT INTO volunteer_profiles (user_id, date_of_birth, address, emergency_contact, approved, shelter_id)
     VALUES (2, '1990-01-01', '1 Test Road', 'Test 07700 900111', 1, 1)`
  );
  await admin.query(
    `INSERT INTO opportunities (opportunity_id, title, location, start_date, end_date, max_volunteers, status, shelter_id)
     VALUES (1, 'Kennels', 'Yard', '2026-03-04 10:00:00', '2026-03-04 12:00:00', 5, 'open', 1)`
  );
  await admin.query(
    `INSERT INTO applications (application_id, user_id, opportunity_id, status, shelter_id) VALUES (10, 2, 1, 'accepted', 1)`
  );
}

live.runLive({ dbName: 'shelterlink_input_test', pgPort: 54336 }, async ({ port, admin }) => {
  await seed(admin);
  const signIn = async (email) => {
    const res = await live.request(port, 'POST', '/api/auth/login', { json: { email, password: PASSWORD } });
    assert.equal(res.status, 200, res.text);
    const cookie = live.sessionCookie(res.setCookie);
    return (method, urlPath, json) => live.request(port, method, urlPath, { json, cookie });
  };
  const manager = await signIn('admin@example.test');
  const vera = await signIn('vera@example.test');

  // A volunteer's note about a shift saves, reads back as typed, and staff see it.
  const saved = await vera('POST', '/api/volunteer-shift-notes', {
    application_id: 10, body: 'I <3 Bella. Lead is < 1m, needs replacing', notify: false,
  });
  assert.equal(saved.status, 201, saved.text);
  assert.equal(saved.body.note.body, 'I <3 Bella. Lead is < 1m, needs replacing');
  const seen = await manager('GET', '/api/admin/opportunities/1/volunteer-notes');
  assert.match(seen.text, /I <3 Bella/);
  // Markup is still filtered.
  const markup = await vera('POST', '/api/volunteer-shift-notes', {
    application_id: 10, body: '<img src=x onerror=alert(1)><script>alert(1)</script>', notify: false,
  });
  assert.doesNotMatch(markup.text, /onerror|<script/);

  // Saving something twice says so.
  assert.equal((await manager('POST', '/api/qualifications', { name: 'Dog handling' })).status, 201);
  const again = await manager('POST', '/api/qualifications', { name: 'Dog handling' });
  assert.equal(again.status, 409, again.text);
  assert.match(again.body.error, /already exists/);

  // Things the database would refuse are the sender's mistake, and name the box.
  const cases = [
    ['GET', '/api/opportunities/99999999999', undefined, /positive integer/],
    ['GET', '/api/admin/audit-log?userId=abc', undefined, /Not a valid id/],
    ['GET', '/api/admin/audit-log?from=2027-02-31', undefined, /Enter a real date/],
    ['PUT', '/api/opportunities/1', { start_date: '2027-02-31 10:00' }, /Enter a real date: start date/],
    ['PUT', '/api/opportunities/1', { title: ' ' }, /Enter a title/],
    ['PUT', '/api/opportunities/1', { end_date: '2026-03-03 10:00:00' }, /End date must be on or after start date/],
    ['PUT', '/api/opportunities/1', { location: 'x'.repeat(256) }, /Invalid request data/],
  ];
  for (const [method, urlPath, json, message] of cases) {
    const res = await manager(method, urlPath, json);
    assert.equal(res.status, 400, `${method} ${urlPath}: ${res.text}`);
    assert.match(res.text, message);
  }
  const nullByte = await manager('PUT', '/api/opportunities/1', { title: 'Ken\u0000nels', cancellation_cutoff_hours: null });
  assert.equal(nullByte.status, 200, nullByte.text);
  assert.equal(nullByte.body.title, 'Kennels');

  console.log('Bad input passed.');
}).then(() => process.exit(0), (error) => {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});
