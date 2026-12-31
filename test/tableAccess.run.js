'use strict';

// 079 on a real Postgres that has Supabase's API roles.

const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcrypt');
const live = require('./helpers/liveDb');
const { applySql } = require('../scripts/applySql');

const PASSWORD = 'Table-access-1';
const read = (file) => fs.readFileSync(path.join(__dirname, '..', 'database', file), 'utf8');
const API_ROLES = ['anon', 'authenticated'];

live.runLive({ dbName: 'shelterlink_access_test', pgPort: 54340 }, async ({ port, admin }) => {
  const made = [];
  try {
    for (const role of API_ROLES) {
      const { rowCount } = await admin.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role]);
      if (!rowCount) {
        await admin.query(`CREATE ROLE ${role} NOLOGIN`);
        made.push(role);
      }
    }
    for (const file of ['037_charity_register_cache', '038_platform_audit', '039_platform_audit_reactivate',
      '040_shelter_applications_pending_unique']) await applySql(admin, read(`${file}.pg.sql`));
    await admin.query('CREATE TABLE IF NOT EXISTS schema_migrations (filename VARCHAR(255) PRIMARY KEY)');
    // How Supabase sets up `public`.
    await admin.query('GRANT ALL ON ALL TABLES IN SCHEMA public TO anon, authenticated');
    await admin.query('GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO anon, authenticated');
    await admin.query('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated');
    await admin.query('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO shelterlink_platform');
    await admin.query('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO shelterlink_platform');

    // Twice: it has to be safe to run again.
    await applySql(admin, read('079_close_direct_table_access.pg.sql'));
    await applySql(admin, read('079_close_direct_table_access.pg.sql'));

    await admin.query('CREATE TABLE made_later (id int)');
    for (const role of API_ROLES) {
      const { rows } = await admin.query(
        `SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'
            AND has_table_privilege($1, oid, 'SELECT, INSERT, UPDATE, DELETE')`, [role]);
      assert.deepEqual(rows, [], `${role} has no way in, new tables included`);
    }

    // The app itself: apply, look at the queue, turn it down.
    const hash = bcrypt.hashSync(PASSWORD, 4);
    await admin.query(
      `INSERT INTO users (user_id, first_name, last_name, name, email, password, role, shelter_id) VALUES
         (1, 'Olive', 'Owner', 'Olive Owner', 'owner@example.test', $1, 'admin', 1),
         (2, 'Alma', 'Admin', 'Alma Admin', 'admin@example.test', $1, 'admin', 1)`, [hash]);
    await admin.query('INSERT INTO platform_owners (user_id) VALUES (1)');

    const applied = await live.request(port, 'POST', '/api/public/shelter-applications', {
      json: {
        shelter_name: 'North Paws', desired_slug: 'north-paws', regulator: 'ccni', charity_number: 'NIC100001',
        contact_name: 'Test Person', contact_email: 'person@example.test', started_at: Date.now() - 60000,
      },
    });
    assert.equal(applied.status, 201, applied.text);

    const signIn = async (email) => {
      const res = await live.request(port, 'POST', '/api/auth/login', { json: { email, password: PASSWORD } });
      assert.equal(res.status, 200, res.text);
      const cookie = live.sessionCookie(res.setCookie);
      return (method, url, json) => live.request(port, method, url, { json, cookie });
    };
    const owner = await signIn('owner@example.test');
    const manager = await signIn('admin@example.test');
    assert.equal((await manager('GET', '/api/platform/applications')).status, 404);
    const queue = await owner('GET', '/api/platform/applications');
    assert.equal(queue.status, 200, queue.text);
    assert.match(queue.text, /North Paws/);
    const { rows: [{ id }] } = await admin.query('SELECT id FROM shelter_applications');
    const rejected = await owner('POST', `/api/platform/applications/${id}/reject`, { reason: 'Test' });
    assert.equal(rejected.status, 200, rejected.text);
    assert.equal((await admin.query('SELECT 1 FROM platform_audit')).rowCount, 1);

    console.log('Table access passed.');
  } finally {
    for (const role of made) await admin.query(`DROP OWNED BY ${role}; DROP ROLE ${role}`);
  }
}).then(() => process.exit(0), (error) => {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});
