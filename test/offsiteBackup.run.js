'use strict';

// Dump a real database, store it, fetch it back and restore it.

const assert = require('node:assert/strict');
const zlib = require('zlib');
const live = require('./helpers/liveDb');

const KEY = 'offsite-test-key-not-real';
// Text that looks like the lines the dump filter changes must come back as it was.
const AWKWARD = 'line one\n\\.\nCREATE SCHEMA public;\nALTER DEFAULT PRIVILEGES tab\there \\ é';

live.runLive({ dbName: 'shelterlink_offsite_test', pgPort: 54339 }, async ({ admin }) => {
  const { connectionParts, dumpGzip } = require('../utils/backupDump');
  const { fetchLatest, storeBackup } = require('../utils/backupStore');
  const { drill } = require('../scripts/backup-drill');

  await admin.query(
    `INSERT INTO users (user_id, first_name, last_name, name, email, password, role, shelter_id)
     SELECT n, 'V', 'T', 'V T', 'v' || n || '@example.test', 'x', 'volunteer', 1 FROM generate_series(1, 2500) n`);
  await admin.query(
    `INSERT INTO opportunities (opportunity_id, title, description, location, start_date, end_date, shelter_id)
     VALUES (1, 'ALTER DEFAULT PRIVILEGES ', $1, 'Yard', NOW(), NOW(), 1)`, [AWKWARD]);
  // What Supabase has that an ordinary Postgres does not.
  await admin.query('CREATE SCHEMA auth; CREATE TABLE auth.users (id int); INSERT INTO auth.users VALUES (1)');
  await admin.query('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO shelterlink_app');

  const objects = new Map();
  const client = { put: async (k, v) => { objects.set(k, v); }, get: async (k) => objects.get(k) || null };
  await storeBackup(await dumpGzip(connectionParts()), { client, key: KEY });
  const { latest, gzipped } = await fetchLatest({ client, key: KEY });

  assert.equal(latest.tables.users, 2500);
  assert.equal(latest.tables.opportunities, 1);
  const sql = zlib.gunzipSync(gzipped).toString('utf8');
  assert.ok(!/^ALTER DEFAULT PRIVILEGES/m.test(sql));
  assert.ok(!sql.includes('COPY auth.'), 'only our own tables');
  assert.ok(sql.includes('GRANT'), 'the app cannot read a restored copy without its grants');

  const result = await drill({ gzipped, url: process.env.DATABASE_URL, log: () => {} });
  assert.equal(result.tables, Object.keys(latest.tables).length);

  // And the row itself, not only the count.
  const { rows: [{ copied }] } = await admin.query('SELECT description AS copied FROM opportunities WHERE opportunity_id = 1');
  assert.equal(copied, AWKWARD);
  assert.ok(sql.includes('line one\\n\\\\.\\nCREATE SCHEMA public;\\nALTER DEFAULT PRIVILEGES tab\\there \\\\ é'));

  await assert.rejects(
    drill({ gzipped: zlib.gzipSync(sql.replace(/\n\\\.\n/, '\n')), url: process.env.DATABASE_URL, log: () => {} }),
    'a dump cut about in the middle must not pass');
  const { rows } = await admin.query(`SELECT datname FROM pg_database WHERE datname LIKE 'shelterlink_drill_%'`);
  assert.deepEqual(rows, [], 'the scratch copy is always dropped');
  console.log('Off-site backup passed.');
}).then(() => process.exit(0), (error) => {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});
