'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const {
  roleForQuery,
  isSessionOnlySql,
  isGlobalOpsSql,
} = require('../config/database');

const ROOT = path.join(__dirname, '..');
const MIGRATION = '062_app_roles_no_bypass.pg.sql';
const migration = fs.readFileSync(path.join(ROOT, 'database', MIGRATION), 'utf8');
const setupDb = fs.readFileSync(path.join(ROOT, 'scripts', 'setup-db.js'), 'utf8');
const { applySql } = require('../scripts/applySql');

test('062 creates non-bypass app and platform roles without touching postgres BYPASSRLS', () => {
  assert.match(migration, /CREATE ROLE shelterlink_app NOLOGIN NOBYPASSRLS;/);
  assert.match(migration, /CREATE ROLE shelterlink_platform NOLOGIN NOBYPASSRLS;/);
  assert.match(migration, /GRANT shelterlink_app TO postgres;/);
  assert.match(migration, /GRANT shelterlink_platform TO postgres;/);
  assert.match(migration, /GRANT shelterlink_app TO CURRENT_USER;/);
  assert.doesNotMatch(migration, /REVOKE\s+BYPASSRLS/i);
  assert.doesNotMatch(migration, /NOBYPASSRLS\s+FROM\s+postgres/i);
  assert.doesNotMatch(migration, /ALTER ROLE postgres/i);
});

test('062 grants the session store and ops tables only to shelterlink_app', () => {
  assert.match(migration, /CREATE POLICY app_session_all ON session/);
  assert.match(migration, /GRANT SELECT, INSERT, UPDATE, DELETE ON session TO shelterlink_app;/);
  assert.match(migration, /CREATE POLICY app_job_runs_all ON job_runs/);
  assert.match(migration, /CREATE POLICY app_rate_limit_hits_all ON rate_limit_hits/);
  assert.match(migration, /REVOKE ALL ON TABLE schema_migrations FROM shelterlink_app;/);
  assert.match(migration, /REVOKE ALL ON TABLE schema_migrations FROM shelterlink_platform;/);
});

test('062 adds an explicit platform_unscoped policy on existing RLS tables', () => {
  assert.match(migration, /CREATE POLICY platform_unscoped ON %I FOR ALL TO shelterlink_platform USING \(true\) WITH CHECK \(true\)/);
  assert.match(migration, /GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO shelterlink_platform;/);
});

test('roleForQuery uses tenant, platform, or fail-closed app roles — never the login role', () => {
  assert.equal(roleForQuery('SELECT * FROM opportunities', { shelterId: 1 }), 'shelterlink_tenant');
  assert.equal(roleForQuery('SELECT * FROM opportunities', { bypass: true }), 'shelterlink_platform');
  assert.equal(roleForQuery('SELECT * FROM opportunities', null), 'shelterlink_app');
  assert.equal(roleForQuery('SELECT * FROM opportunities', {}), 'shelterlink_app');
  assert.equal(roleForQuery('SELECT * FROM session WHERE sid = $1', { shelterId: 1 }), 'shelterlink_app');
  assert.equal(roleForQuery('INSERT INTO job_runs (job_name) VALUES ($1)', null), 'shelterlink_app');
  assert.equal(roleForQuery('SELECT * FROM rate_limit_hits', { shelterId: 2 }), 'shelterlink_app');
  assert.equal(isSessionOnlySql('DELETE FROM session WHERE sid = $1'), true);
  assert.equal(isSessionOnlySql('SELECT * FROM users'), false);
  assert.equal(isGlobalOpsSql('DELETE FROM rate_limit_hits WHERE key = $1'), true);
  assert.equal(isGlobalOpsSql('SELECT * FROM users u JOIN job_runs j ON true'), false);
});

// SL-FIX-14: a fresh `npm run db:reset` never created the app roles, yet
// every query (including the boot-time testConnection) does
// SET LOCAL ROLE to one of them, so the server exited before listen().
// The migration alone is not enough — setup-db.js must apply it.
test('setup-db.js (db:reset / db:setup) applies 062_app_roles_no_bypass', () => {
  assert.match(setupDb, /loadSql\('062_app_roles_no_bypass\.pg\.sql'\)/);
});

test('setup-db.js applies 062 after 033, so platform policies land on the RLS tables', () => {
  const rolesAt = setupDb.indexOf("loadSql('062_app_roles_no_bypass.pg.sql')");
  const tenancyAt = setupDb.indexOf("loadSql('033_add_shelters.pg.sql')");
  assert.ok(rolesAt > 0, 'setup-db.js does not apply 062_app_roles_no_bypass.pg.sql');
  assert.ok(tenancyAt > 0, 'setup-db.js does not apply 033_add_shelters.pg.sql');
  assert.ok(rolesAt > tenancyAt, '062_app_roles must run after 033_add_shelters');
});

// SL-FIX-14: the fix is only safe if re-applying 062 cannot fail —
// db:reset is re-runnable, and `npm run migrate` after a setup-built
// database re-applies 062 (setup-db records nothing in schema_migrations).
test('applySql ignores a duplicate CREATE ROLE (42710) but not other errors', async () => {
  const attempted = [];
  const duplicateRolePool = {
    async query(sql) {
      attempted.push(sql);
      if (/CREATE ROLE/i.test(sql)) {
        const err = new Error('role "shelterlink_app" already exists');
        err.code = '42710';
        throw err;
      }
      return { rows: [] };
    },
  };
  await applySql(
    duplicateRolePool,
    'CREATE ROLE shelterlink_app NOLOGIN NOBYPASSRLS;\n-- @break\nSELECT 1'
  );
  assert.equal(attempted.length, 2, 'both @break parts should still run');

  const otherErrorPool = {
    async query() {
      const err = new Error('relation "session" already exists');
      err.code = '42P07';
      throw err;
    },
  };
  await assert.rejects(
    applySql(otherErrorPool, 'CREATE TABLE session (sid varchar NOT NULL)'),
    /already exists/
  );
});
