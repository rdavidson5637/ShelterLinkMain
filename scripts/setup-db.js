#!/usr/bin/env node
/**
 * ShelterLink — Database setup (Postgres)
 * ---------------------------------------------------------------------------
 * Rebuilds all tables from database/schema.pg.sql and (by default) loads
 * sample data from database/seed.pg.sql using the same connection as the app
 * (.env DATABASE_URL or DB_*).
 *
 * Usage:
 *   node scripts/setup-db.js            # schema + sample data (default)
 *   node scripts/setup-db.js --no-seed  # schema only, empty database
 *   node scripts/setup-db.js --seed     # explicit schema + sample data
 *   DEMO_MODE=true node scripts/setup-db.js --demo
 *                                       # schema + Crosskennan Demo Shelter
 *                                       # (refuses on live prod or real accounts)
 *
 * or via npm:
 *   npm run db:setup      # schema only
 *   npm run db:reset      # schema + sample data (fresh start)
 *   DEMO_MODE=true npm run db:demo  # schema + seeded demo shelter (SL-NEXT-10)
 *
 * schema.pg.sql DROPs and recreates every table — this destroys all data.
 * When NODE_ENV=production the script refuses to run without --force, and
 * refuses to seed demo accounts at all. Use `npm run migrate` to upgrade a
 * live database without data loss.
 */

const fs = require('fs');
const path = require('path');
require('dotenv').config();
const { pgPool, closePool } = require('../config/database');
const { applySql } = require('./applySql');
const { resolveSetupMode, assertOnlyFictionalData } = require('../utils/demoMode');
const { loadDemoSeedSql } = require('../utils/demoReset');

const args = process.argv.slice(2);
const mode = resolveSetupMode({ args, env: process.env });
if (!mode.ok) {
  console.error(`\n✗ ${mode.error}`);
  process.exit(1);
}
const withSeed = mode.withSeed;
const isDemo = mode.demo;

function describeTarget() {
  if (process.env.DATABASE_URL) {
    try {
      const u = new URL(process.env.DATABASE_URL);
      const db = u.pathname.replace(/^\//, '') || 'postgres';
      return `${u.hostname}:${u.port || 5432}  database "${db}"`;
    } catch {
      return '(DATABASE_URL)';
    }
  }
  const host = process.env.DB_HOST || 'localhost';
  const port = process.env.DB_PORT || '5432';
  const user = process.env.DB_USER || 'postgres';
  const name = process.env.DB_NAME || 'shelterlink';
  return `${user}@${host}:${port}  database "${name}"`;
}

function loadSql(file) {
  const full = path.join(__dirname, '..', 'database', file);
  return fs.readFileSync(full, 'utf8');
}

async function run() {
  console.log('ShelterLink database setup');
  console.log(`  Target: ${describeTarget()}`);
  console.log(`  Mode:   ${isDemo ? 'schema + Crosskennan Demo Shelter' : withSeed ? 'schema + sample data' : 'schema only'}`);

  try {
    await pgPool.query('SELECT 1');
  } catch (err) {
    console.error('\n✗ Could not connect to Postgres.');
    console.error(`  ${err.message}`);
    console.error('  Check that Postgres/Supabase is reachable and DATABASE_URL or DB_* are set.');
    process.exit(1);
  }

  try {
    if (isDemo) {
      await assertOnlyFictionalData(pgPool);
    }
    console.log('\n→ Building schema...');
    await pgPool.query(loadSql('schema.pg.sql'));
    console.log('  ✓ Tables created.');

    if (withSeed) {
      console.log('→ Loading sample data...');
      await pgPool.query(loadSql('seed.pg.sql'));
      console.log('  ✓ Sample data loaded.');
    }

    console.log('→ Applying shelter tenancy...');
    await applySql(pgPool, loadSql('033_add_shelters.pg.sql'));
    await applySql(pgPool, loadSql('036_self_serve_shelters.pg.sql'));
    await applySql(pgPool, loadSql('037_charity_register_cache.pg.sql'));
    await applySql(pgPool, loadSql('038_platform_audit.pg.sql'));
    await applySql(pgPool, loadSql('039_platform_audit_reactivate.pg.sql'));
    await applySql(pgPool, loadSql('041_under_18_guardian_consent.pg.sql'));
    await applySql(pgPool, loadSql('042_staff_totp.pg.sql'));
    await applySql(pgPool, loadSql('043_training_modules.pg.sql'));
    await applySql(pgPool, loadSql('044_booking_policy.pg.sql'));
    await applySql(pgPool, loadSql('046_rate_limit_job_dedupe.pg.sql'));
    await applySql(pgPool, loadSql('047_mileage_claims.pg.sql'));
    await applySql(pgPool, loadSql('048_memberships.pg.sql'));
    await applySql(pgPool, loadSql('049_shelter_logo_storage.pg.sql'));
    await applySql(pgPool, loadSql('050_newsletter_marketing_consent.pg.sql'));
    await applySql(pgPool, loadSql('051_quiet_hours.pg.sql'));
    await applySql(pgPool, loadSql('052_setup_checklist_dismiss.pg.sql'));
    await applySql(pgPool, loadSql('053_shelter_retention.pg.sql'));
    await applySql(pgPool, loadSql('054_waitlist_offers.pg.sql'));
    await applySql(pgPool, loadSql('055_hash_ical_tokens.pg.sql'));
    await applySql(pgPool, loadSql('056_training_module_validity.pg.sql'));
    await applySql(pgPool, loadSql('057_tenant_hot_path_indexes.pg.sql'));
    await applySql(pgPool, loadSql('058_shelter_closures.pg.sql'));
    await applySql(pgPool, loadSql('061_induction_checklist.pg.sql'));
    // SL-FIX-14: app/platform roles. config/database.js does
    // SET LOCAL ROLE shelterlink_app / shelterlink_platform on every query
    // (and testConnection() does it at boot), so a fresh install must create
    // them. 062 is already applied by migrate.js; applySql ignores the
    // duplicate CREATE ROLE (42710), so setup-then-migrate and re-running
    // db:reset are both safe. Runs after 033 so the platform_unscoped
    // policies land on the RLS tables, in the same order migrate.js uses.
    await applySql(pgPool, loadSql('062_app_roles_no_bypass.pg.sql'));
    await applySql(pgPool, loadSql('062_shelter_resources.pg.sql'));
    await applySql(pgPool, loadSql('063_volunteer_milestones.pg.sql'));
    await applySql(pgPool, loadSql('065_volunteer_buddies.pg.sql'));
    await applySql(pgPool, loadSql('066_document_expiry_dashboard.pg.sql'));
    await applySql(pgPool, loadSql('068_volunteer_shift_notes.pg.sql'));
    await applySql(pgPool, loadSql('069_noshow_followup.pg.sql'));
    await applySql(pgPool, loadSql('070_volunteer_usual_availability.pg.sql'));
    await applySql(pgPool, loadSql('071_volunteer_staff_notes.pg.sql'));
    await applySql(pgPool, loadSql('072_shelter_announcements.pg.sql'));
    await applySql(pgPool, loadSql('073_shelter_wishlist.pg.sql'));
    await applySql(pgPool, loadSql('074_shelter_events.pg.sql'));
    await applySql(pgPool, loadSql('075_recurring_shift_patterns.pg.sql'));
    await applySql(pgPool, loadSql('076_volunteer_reference_nominations.pg.sql'));
    await applySql(pgPool, loadSql('077_foster_homes.pg.sql'));
    await applySql(pgPool, loadSql('078_volunteer_feedback_checkins.pg.sql'));
    await applySql(pgPool, loadSql('079_close_direct_table_access.pg.sql'));
    console.log('  ✓ Shelter tenancy applied.');

    console.log('→ Applying shelter application indexes...');
    await applySql(pgPool, loadSql('040_shelter_applications_pending_unique.pg.sql'));
    console.log('  ✓ Shelter application indexes applied.');

    if (isDemo) {
      console.log('→ Loading Crosskennan Demo Shelter data...');
      await pgPool.query(loadDemoSeedSql());
      console.log('  ✓ Demo shelter seeded (12 open shifts, 6 demo volunteers, 2 short shifts).');
      console.log('\n  Demo accounts are documented at the top of database/demo-seed.pg.sql.');
      console.log('  Start in demo mode with:  DEMO_MODE=true npm run dev');
    } else if (withSeed) {
      console.log('\n  Seeded logins are documented at the top of database/seed.pg.sql.');
    }

    console.log('\n✓ Done. Start the app with:  npm run dev');
  } catch (err) {
    console.error('\n✗ Setup failed:', err.message);
    process.exit(1);
  } finally {
    await closePool();
  }
}

run();
