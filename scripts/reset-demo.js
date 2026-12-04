#!/usr/bin/env node
'use strict';

/**
 * ShelterLink — Refresh demo shelter data in place (SL-NEXT-10)
 *
 * Refuses unless DEMO_MODE=true, APP_URL is not shelterlink.online, and every
 * existing user row is fictional (@example.com or @shelterlink.org).
 *
 * Usage:
 *   DEMO_MODE=true npm run db:demo-reset
 */

require('dotenv').config();
const { pgPool, closePool } = require('../config/database');
const { resetDemoData } = require('../utils/demoReset');

async function run() {
  try {
    await resetDemoData(pgPool, { env: process.env });
    console.log('✓ Crosskennan Demo Shelter data refreshed.');
  } catch (err) {
    console.error(`✗ Demo reset failed: ${err.message}`);
    process.exit(1);
  } finally {
    await closePool();
  }
}

run();
