'use strict';

const fs = require('fs');
const path = require('path');
const { isDemoMode, assertOnlyFictionalData } = require('./demoMode');

const DEMO_SEED_PATH = path.join(__dirname, '..', 'database', 'demo-seed.pg.sql');

function loadDemoSeedSql() {
  return fs.readFileSync(DEMO_SEED_PATH, 'utf8');
}

/**
 * Refresh the Crosskennan Demo Shelter dataset in place without dropping the
 * schema or roles. Refuses unless DEMO_MODE=true (non-production origin) AND
 * every existing user row is fictional (@example.com or @shelterlink.org).
 */
async function resetDemoData(pgPool, { env = process.env } = {}) {
  if (!isDemoMode(env)) {
    throw new Error('Refusing to reset demo data: DEMO_MODE=true is required on a non-production origin.');
  }
  await assertOnlyFictionalData(pgPool);
  await pgPool.query(loadDemoSeedSql());
}

module.exports = {
  DEMO_SEED_PATH,
  loadDemoSeedSql,
  resetDemoData,
};
