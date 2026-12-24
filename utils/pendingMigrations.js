'use strict';

const fs = require('fs');
const path = require('path');

const MIGRATIONS_DIR = path.join(__dirname, '..', 'database');

function migrationFiles(dir = MIGRATIONS_DIR) {
  return fs.readdirSync(dir).filter((f) => /^\d{3}_.+\.pg\.sql$/.test(f)).sort();
}

/**
 * Compare the migration files in this release with schema_migrations.
 * Read-only. Returns { recorded, pending }. recorded is false when the
 * database has no migration history (a fresh npm run db:reset).
 */
async function findPendingMigrations(pgPool, dir = MIGRATIONS_DIR) {
  let rows;
  try {
    ({ rows } = await pgPool.query('SELECT filename FROM schema_migrations'));
  } catch (error) {
    if (error && error.code === '42P01') return { recorded: false, pending: [] };
    throw error;
  }
  const applied = new Set(rows.map((r) => r.filename));
  return { recorded: true, pending: migrationFiles(dir).filter((f) => !applied.has(f)) };
}

/**
 * Say in the boot log when this release is ahead of its database. Deploys do
 * not run migrations, so a missing one otherwise only shows up as a failed
 * panel. Never blocks a boot and never changes the database.
 */
async function logPendingMigrations(pgPool, log = console) {
  try {
    const { recorded, pending } = await findPendingMigrations(pgPool);
    if (!recorded) {
      log.log('[Schema] No migration history in this database (fresh build).');
    } else if (pending.length) {
      log.error(`[Schema] ${pending.length} migration(s) not applied to this database: ${pending.join(', ')}`);
    } else {
      log.log('[Schema] All migrations applied.');
    }
  } catch (error) {
    log.warn('[Schema] Could not check migrations:', error.message);
  }
}

module.exports = { migrationFiles, findPendingMigrations, logPendingMigrations };
