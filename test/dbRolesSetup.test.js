'use strict';

// SL-FIX-14: live check that a fresh `npm run db:reset` creates the
// shelterlink_app / shelterlink_platform roles and the app can then run a
// real pooled query (the boot-time testConnection path), and that
// `npm run migrate` afterwards does not error on the duplicate roles.
//
// Local Postgres only, in a throwaway database this test creates and drops
// (same guard as scripts/check-migration-039.js and
// test/tenantIsolation.run.js). It SKIPS — it does not fail — when no local
// Postgres is reachable, so `npm test` still passes on machines without one;
// CI runs it for real against the postgres service (TENANT_DATABASE_URL).

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const path = require('path');
const { Client } = require('pg');

const ROOT = path.join(__dirname, '..');
const DB_NAME = 'shelterlink_db_roles_check';

function maintenanceUrl() {
  const raw =
    process.env.DB_ROLES_CHECK_DATABASE_URL ||
    process.env.TENANT_DATABASE_URL ||
    'postgresql://postgres@127.0.0.1:5432/postgres';
  const url = new URL(raw);
  if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') {
    throw new Error('Refusing to run the db-roles check against a non-local database.');
  }
  url.pathname = '/postgres';
  return url.toString();
}

function targetUrl() {
  const url = new URL(maintenanceUrl());
  url.pathname = `/${DB_NAME}`;
  return url.toString();
}

// config/database reads DATABASE_URL at require time; point it at the
// throwaway database before requiring it.
process.env.DATABASE_URL = targetUrl();
const { pool, closePool } = require('../config/database');

const MAINTENANCE = maintenanceUrl();
const TARGET = targetUrl();

async function withClient(url, fn) {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

function runNode(script, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, script), ...args], {
      cwd: ROOT,
      env: { ...process.env, NODE_ENV: 'test', DATABASE_URL: TARGET },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk) => { output += chunk.toString('utf8'); });
    child.on('error', reject);
    child.on('exit', (code) => resolve({ code, output }));
  });
}

async function assertAppRoles(client) {
  const { rows } = await client.query(
    `SELECT rolname, rolcanlogin, rolbypassrls FROM pg_roles
      WHERE rolname IN ('shelterlink_app', 'shelterlink_platform')
      ORDER BY rolname`
  );
  assert.deepEqual(
    rows.map((r) => r.rolname),
    ['shelterlink_app', 'shelterlink_platform'],
    'expected both app roles to exist'
  );
  for (const row of rows) {
    assert.equal(row.rolcanlogin, false, `${row.rolname} must be NOLOGIN`);
    assert.equal(row.rolbypassrls, false, `${row.rolname} must be NOBYPASSRLS`);
  }
}

test('db:reset creates the app roles and the pool can run a query; migrate after setup is clean', { timeout: 300000 }, async (t) => {
  // No local Postgres here: skip instead of failing (CI provides one).
  try {
    await withClient(MAINTENANCE, async (c) => { await c.query('SELECT 1'); });
  } catch (err) {
    t.skip(`No local Postgres reachable at ${new URL(MAINTENANCE).host} (${err.code || err.message}); set DB_ROLES_CHECK_DATABASE_URL to run this live check.`);
    return;
  }

  try {
    await withClient(MAINTENANCE, async (c) => {
      await c.query(`DROP DATABASE IF EXISTS ${DB_NAME}`);
      await c.query(`CREATE DATABASE ${DB_NAME}`);
    });

    // The exact `npm run db:reset` path (setup-db.js --seed), twice: a fresh
    // install must create the roles, and re-running must not fail on the
    // duplicate CREATE ROLE.
    for (const run of [1, 2]) {
      const setup = await runNode('scripts/setup-db.js', ['--seed']);
      assert.equal(
        setup.code, 0,
        `db:reset run ${run} failed:\n${setup.output}`
      );
    }

    await withClient(TARGET, async (c) => { await assertAppRoles(c); });

    // A table without row level security can be reached through Supabase's own
    // web API. A new table that forgets it fails here (SL-PROD-02).
    await withClient(TARGET, async (c) => {
      const { rows: open } = await c.query(
        `SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace
            AND relkind IN ('r', 'p') AND NOT relrowsecurity ORDER BY relname`
      );
      assert.deepEqual(open.map((r) => r.relname), [], 'tables without row level security');
    });

    // The boot-time check: pool.query runs BEGIN + SET LOCAL ROLE
    // shelterlink_app (config/database.js testConnection does the same).
    // Before SL-FIX-14 this failed with role "shelterlink_app" does not exist.
    const [rows] = await pool.query('SELECT 1 AS ok');
    assert.equal(rows[0].ok, 1);

    // Setup records nothing in schema_migrations, so migrate re-applies 062;
    // the duplicate CREATE ROLE must be swallowed, not an error.
    const migrate = await runNode('scripts/migrate.js', []);
    assert.equal(migrate.code, 0, `migrate after setup failed:\n${migrate.output}`);
    assert.match(migrate.output, /062_app_roles_no_bypass\.pg\.sql/);

    await withClient(TARGET, async (c) => { await assertAppRoles(c); });
  } finally {
    try { await closePool(); } catch { /* pool may never have connected */ }
    await withClient(MAINTENANCE, async (c) => {
      await c.query(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
          WHERE datname = '${DB_NAME}' AND pid <> pg_backend_pid()`
      );
      await c.query(`DROP DATABASE IF EXISTS ${DB_NAME}`);
    });
  }
});
