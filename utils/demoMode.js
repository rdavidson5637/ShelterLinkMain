'use strict';

/**
 * Demo mode (SL-NEXT-10).
 *
 * A dedicated staging or local demo copy runs with DEMO_MODE=true.
 * Production (shelterlink.online, or anywhere DEMO_MODE is unset/false) never
 * enables demo logins, demo banner, or demo seeding.
 *
 * Every destructive demo path checks BOTH DEMO_MODE=true, a non-production
 * origin, AND a database containing only fictional demo accounts.
 */

const DEMO_SHELTER_NAME = 'Crosskennan Demo Shelter';
const DEMO_SHELTER_SLUG = 'crosskennan-demo';

const DEFAULT_DEMO_MANAGER_EMAIL = 'demo.manager@example.com';
const DEFAULT_DEMO_VOLUNTEER_EMAIL = 'demo.volunteer@example.com';

const DEMO_PHOTO_PLACEHOLDER = {
  heading: 'Partner shelter photo coming ahead of launch',
  body:
    'A credited photograph from our first partner sanctuary will appear here once written permission is confirmed (planned Q1 2027). Crosskennan Demo Shelter uses fictional data only and no stock photos.',
  ariaLabel: 'Shelter photography status: partner sanctuary photo awaiting written permission',
  who: 'First partner animal sanctuary',
  when: 'Before launch (planned Q1 2027), once written permission is confirmed',
  permissionStatus: 'pending_written_permission',
};

const FICTIONAL_EMAIL_SQL =
  "lower(email) NOT LIKE '%@example.com' AND lower(email) NOT LIKE '%@shelterlink.org'";

function isProductionOrigin(env = process.env) {
  try {
    const hostname = new URL(String(env.APP_URL || '').trim()).hostname.toLowerCase().replace(/\.$/, '');
    return hostname === 'shelterlink.online' || hostname.endsWith('.shelterlink.online');
  } catch {
    return false;
  }
}

function isDemoMode(env = process.env) {
  if (String(env.DEMO_MODE || '').trim().toLowerCase() !== 'true') {
    return false;
  }
  try {
    const url = new URL(String(env.APP_URL || '').trim());
    if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password) return false;
  } catch {
    return false;
  }
  if (isProductionOrigin(env)) {
    return false;
  }
  return true;
}

/**
 * One-click demo sign-in skips the password, so it is stricter than demo
 * mode itself: never when NODE_ENV=production. A staging demo copy must run
 * with NODE_ENV=staging (or development) to offer the demo buttons.
 */
function isDemoLoginAllowed(env = process.env) {
  if (!isDemoMode(env)) return false;
  return String(env.NODE_ENV || '').trim().toLowerCase() !== 'production';
}

function isFictionalDemoEmail(email) {
  const clean = String(email || '').trim().toLowerCase();
  return clean.endsWith('@example.com') || clean.endsWith('@shelterlink.org');
}

function demoManagerEmail(env = process.env) {
  const fromEnv = String(env.DEMO_ADMIN_EMAIL || '').trim().toLowerCase();
  if (fromEnv && isFictionalDemoEmail(fromEnv)) return fromEnv;
  return DEFAULT_DEMO_MANAGER_EMAIL;
}

function demoVolunteerEmail(env = process.env) {
  const fromEnv = String(env.DEMO_VOLUNTEER_EMAIL || '').trim().toLowerCase();
  if (fromEnv && isFictionalDemoEmail(fromEnv)) return fromEnv;
  return DEFAULT_DEMO_VOLUNTEER_EMAIL;
}

function demoLoginOptions(env = process.env) {
  if (!isDemoLoginAllowed(env)) return [];
  return [
    {
      role: 'manager',
      buttonLabel: 'Log in as demo manager',
      name: 'Jordan Vance',
      email: demoManagerEmail(env),
      summary: "See today's cover, week sheet, short shifts, and the 6 demo volunteers.",
    },
    {
      role: 'volunteer',
      buttonLabel: 'Log in as demo volunteer',
      name: 'Sam Brooks',
      email: demoVolunteerEmail(env),
      summary: 'Browse the 12 open shifts across the next 7 days, claim a shift, and check in.',
    },
  ];
}

/**
 * Decide how scripts/setup-db.js should behave. Pure so it can be tested.
 * Returns { ok, error, withSeed, demo }.
 */
function resolveSetupMode({ args = [], env = process.env } = {}) {
  const demo = args.includes('--demo');
  const isProduction = String(env.NODE_ENV || '').trim().toLowerCase() === 'production';
  const forced = args.includes('--force');

  if (demo) {
    if (isProduction) {
      return { ok: false, error: 'Refusing to load demo data when NODE_ENV=production.' };
    }
    if (isProductionOrigin(env)) {
      return {
        ok: false,
        error: 'Refusing to load demo data on shelterlink.online. Demo mode is staging/local only.',
      };
    }
    if (!isDemoMode(env)) {
      return {
        ok: false,
        error: 'Refusing to load demo data: set DEMO_MODE=true to confirm this is a demo database.',
      };
    }
    return { ok: true, withSeed: false, demo: true };
  }

  if (isProduction && !forced) {
    return {
      ok: false,
      error:
        'Refusing to run in production: this DROPs every table. For a first-time production build re-run with --force. To upgrade an existing production database without data loss: npm run migrate',
    };
  }
  if (isProduction && args.includes('--seed')) {
    return {
      ok: false,
      error: 'Refusing to load demo/sample data in production (--seed ignored in prod).',
    };
  }
  const withSeed = !isProduction && (args.includes('--seed') || !args.includes('--no-seed'));
  return { ok: true, withSeed, demo: false };
}

/**
 * Throws unless the database is empty or holds only fictional accounts.
 * A missing users table counts as empty (first build).
 */
async function assertOnlyFictionalData(pgPool) {
  let rows;
  try {
    ({ rows } = await pgPool.query(
      `SELECT COUNT(*)::int AS real_accounts FROM users WHERE ${FICTIONAL_EMAIL_SQL}`
    ));
  } catch (error) {
    if (error && error.code === '42P01') return; // undefined_table
    throw error;
  }
  const realAccounts = rows && rows[0] ? Number(rows[0].real_accounts) : 0;
  if (realAccounts > 0) {
    throw new Error(
      `Refusing to rebuild: ${realAccounts} account(s) are not @example.com or @shelterlink.org. DEMO_MODE must only be set on a demo database.`
    );
  }
}

module.exports = {
  DEMO_SHELTER_NAME,
  DEMO_SHELTER_SLUG,
  DEFAULT_DEMO_MANAGER_EMAIL,
  DEFAULT_DEMO_VOLUNTEER_EMAIL,
  DEMO_PHOTO_PLACEHOLDER,
  FICTIONAL_EMAIL_SQL,
  isProductionOrigin,
  isDemoMode,
  isDemoLoginAllowed,
  isFictionalDemoEmail,
  demoManagerEmail,
  demoVolunteerEmail,
  demoLoginOptions,
  resolveSetupMode,
  assertOnlyFictionalData,
};
