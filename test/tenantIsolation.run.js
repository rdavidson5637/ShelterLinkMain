'use strict';

// Local Postgres only. This file refuses to use any other database.
// CI sets TENANT_DATABASE_URL to a localhost service container.
// Otherwise this file starts a temporary cluster with initdb from PATH or PG_BIN.
function assertLocalTestUrl(connectionString) {
  let parsed;
  try {
    parsed = new URL(connectionString);
  } catch {
    console.error('Refusing to run tenant isolation: database URL is not parseable.');
    process.exit(1);
  }
  const host = parsed.hostname;
  if (host !== '127.0.0.1' && host !== 'localhost') {
    console.error('Refusing to run tenant isolation against a non-local database.');
    process.exit(1);
  }
  const dbName = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (dbName !== 'shelterlink_tenant_test') {
    console.error(`Refusing tenant test database name ${dbName}`);
    process.exit(1);
  }
  return parsed;
}

const SERVICE_URL = process.env.TENANT_DATABASE_URL || '';
const USE_SERVICE = Boolean(SERVICE_URL);
const LOCAL = USE_SERVICE
  ? SERVICE_URL
  : 'postgresql://postgres@127.0.0.1:54329/shelterlink_tenant_test';
assertLocalTestUrl(LOCAL);
process.env.DATABASE_URL = LOCAL;
process.env.NODE_ENV = 'test';
// Email looks set up but goes to a closed local port, so routes that need it
// still run and their shelter checks are what gets tested. Nothing is sent.
process.env.EMAIL_HOST = '127.0.0.1';
process.env.EMAIL_PORT = '1';
process.env.EMAIL_FROM = 'isolation@example.test';
process.env.SESSION_SECRET = 'tenant-isolation-test-secret-value';
process.env.PORT = '0';

const { spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const bcrypt = require('bcrypt');
const { Client } = require('pg');

const ROOT = path.join(__dirname, '..');
const DATA = '/tmp/shelterlink-tenant-pg';
const PG_PORT = '54329';
const DB_NAME = 'shelterlink_tenant_test';
const MARKER = 'MarkerA';
const A_EMAILS = ['a.admin@example.test', 'a.volunteer@example.test'];
const ICAL_A = 'b'.repeat(64);
const RESET_TOKEN = 'marker-a-reset-token';
const REFERENCE_TOKEN = 'marker-a-reference-token';

let pgBin = '';
let startedLocalCluster = false;

function resolvePgBin() {
  if (process.env.PG_BIN) {
    if (fs.existsSync(path.join(process.env.PG_BIN, 'initdb'))) return process.env.PG_BIN;
    throw new Error(`PG_BIN does not contain initdb: ${process.env.PG_BIN}`);
  }
  const found = spawnSync('sh', ['-c', 'command -v initdb'], { encoding: 'utf8' });
  const initdb = (found.stdout || '').trim();
  if (!initdb) return '';
  return path.dirname(initdb);
}

function bin(name) {
  return path.join(pgBin, name);
}

function runPg(name, args, { allowFail = false } = {}) {
  const result = spawnSync(bin(name), args, { encoding: 'utf8' });
  if (!allowFail && result.status !== 0) {
    const detail = `${result.stdout || ''}\n${result.stderr || ''}`.trim();
    throw new Error(`${name} failed (${result.status}): ${detail}`);
  }
  return result;
}

function startCluster() {
  pgBin = resolvePgBin();
  if (!pgBin || !fs.existsSync(bin('initdb'))) {
    throw new Error('Postgres initdb was not found on PATH. Install Postgres client tools, set PG_BIN, or set TENANT_DATABASE_URL to a local Postgres service.');
  }
  runPg('pg_ctl', ['-D', DATA, 'stop', '-m', 'immediate', '-w'], { allowFail: true });
  fs.rmSync(DATA, { recursive: true, force: true });
  runPg('initdb', [
    '-D', DATA,
    '-U', 'postgres',
    '--auth-local=trust',
    '--auth-host=trust',
    '--no-instructions',
  ]);
  runPg('pg_ctl', [
    '-D', DATA,
    '-l', path.join(DATA, 'server.log'),
    '-w',
    '-o', `-p ${PG_PORT} -k /tmp -c listen_addresses=127.0.0.1`,
    'start',
  ]);
  runPg('createdb', ['-h', '127.0.0.1', '-p', PG_PORT, '-U', 'postgres', DB_NAME]);
  startedLocalCluster = true;
}

function stopCluster() {
  if (!startedLocalCluster) return;
  runPg('pg_ctl', ['-D', DATA, 'stop', '-m', 'immediate', '-w'], { allowFail: true });
  fs.rmSync(DATA, { recursive: true, force: true });
  startedLocalCluster = false;
}

function maintenanceUrl() {
  const url = new URL(LOCAL);
  url.pathname = '/postgres';
  return url.toString();
}

async function withMaintenance(fn) {
  const client = new Client({ connectionString: maintenanceUrl() });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

async function resetServiceDatabase() {
  await withMaintenance(async (client) => {
    await client.query(
      `SELECT pg_terminate_backend(pid)
       FROM pg_stat_activity
       WHERE datname = 'shelterlink_tenant_test' AND pid <> pg_backend_pid()`
    );
    await client.query('DROP DATABASE IF EXISTS shelterlink_tenant_test');
    await client.query('DROP ROLE IF EXISTS shelterlink_app');
    await client.query('DROP ROLE IF EXISTS shelterlink_platform');
    await client.query('DROP ROLE IF EXISTS shelterlink_tenant');
    await client.query('CREATE DATABASE shelterlink_tenant_test');
  });
}

async function dropServiceDatabase() {
  await withMaintenance(async (client) => {
    await client.query(
      `SELECT pg_terminate_backend(pid)
       FROM pg_stat_activity
       WHERE datname = 'shelterlink_tenant_test' AND pid <> pg_backend_pid()`
    );
    await client.query('DROP DATABASE IF EXISTS shelterlink_tenant_test');
    await client.query('DROP ROLE IF EXISTS shelterlink_app');
    await client.query('DROP ROLE IF EXISTS shelterlink_platform');
    await client.query('DROP ROLE IF EXISTS shelterlink_tenant');
  });
}

async function applySchema(admin) {
  const schema = fs.readFileSync(path.join(ROOT, 'database', 'schema.pg.sql'), 'utf8');
  const tenancy = fs.readFileSync(path.join(ROOT, 'database', '033_add_shelters.pg.sql'), 'utf8');
  const selfServe = fs.readFileSync(path.join(ROOT, 'database', '036_self_serve_shelters.pg.sql'), 'utf8');
  const appRoles = fs.readFileSync(path.join(ROOT, 'database', '062_app_roles_no_bypass.pg.sql'), 'utf8');
  const volunteerShiftNotes = fs.readFileSync(
    path.join(ROOT, 'database', '068_volunteer_shift_notes.pg.sql'),
    'utf8'
  );
  await admin.query(schema);
  const { applySql } = require('../scripts/applySql');
  await applySql(admin, tenancy);
  await applySql(admin, selfServe);
  await applySql(admin, appRoles);
  await applySql(admin, fs.readFileSync(path.join(ROOT, 'database', '079_close_direct_table_access.pg.sql'), 'utf8'));
  await applySql(admin, volunteerShiftNotes);
}

async function seed(admin) {
  const passwordHash = bcrypt.hashSync('Password1', 4);
  const resetHash = crypto.createHash('sha256').update(RESET_TOKEN).digest('hex');
  const referenceHash = crypto.createHash('sha256').update(REFERENCE_TOKEN).digest('hex');
  const icalHashA = crypto.createHash('sha256').update(ICAL_A).digest('hex');
  const icalHashAdmin = crypto.createHash('sha256').update('a'.repeat(64)).digest('hex');

  await admin.query(
    `INSERT INTO shelters (id, name, slug) VALUES (2, 'Second Shelter', 'second')`
  );
  await admin.query(
    `INSERT INTO users (
       user_id, first_name, last_name, name, email, password, role, shelter_id, ical_token, reset_token, reset_token_expires
     ) VALUES
     (1, 'Ada', 'MarkerA', 'Ada MarkerA', 'a.admin@example.test', $1, 'admin', 1, $3, NULL, NULL),
     (2, 'Ann', 'MarkerA', 'Ann MarkerA', 'a.volunteer@example.test', $1, 'volunteer', 1, $4, $2, '2099-12-01'),
     (3, 'Bea', 'Other', 'Bea Other', 'b.admin@example.test', $1, 'admin', 2, NULL, NULL, NULL),
     (4, 'Ben', 'Other', 'Ben Other', 'b.volunteer@example.test', $1, 'volunteer', 2, NULL, NULL, NULL)`,
    [passwordHash, resetHash, icalHashAdmin, icalHashA]
  );
  await admin.query(`
    INSERT INTO volunteer_profiles (user_id, address, approved, shelter_id) VALUES
      (1, '1 MarkerA lane', 1, 1),
      (2, '1 MarkerA lane', 1, 1),
      (3, 'home', 1, 2),
      (4, 'home', 1, 2);
    INSERT INTO opportunities (
      opportunity_id, title, description, location, start_date, end_date, max_volunteers,
      status, created_by, check_in_code, shelter_id
    ) VALUES (
      1, 'MarkerA shift', 'MarkerA', 'Yard', '2099-06-01 10:00:00', '2099-06-01 12:00:00', 4,
      'open', 1, 'ABC123', 1
    );
    INSERT INTO applications (
      application_id, user_id, opportunity_id, status, notes, shelter_id
    ) VALUES (1, 2, 1, 'accepted', 'MarkerA', 1);
    -- A past shelter A shift with a no-show, so attendance counts are non-zero
    -- for shelter A and must stay invisible to shelter B (SL-LATER-34).
    INSERT INTO opportunities (
      opportunity_id, title, description, location, start_date, end_date, max_volunteers,
      status, created_by, check_in_code, shelter_id
    ) VALUES (
      2, 'MarkerA past shift', 'MarkerA', 'Yard', NOW() - INTERVAL '30 days',
      NOW() - INTERVAL '30 days' + INTERVAL '2 hours', 4, 'closed', 1, 'ABC124', 1
    );
    INSERT INTO applications (
      application_id, user_id, opportunity_id, status, no_show, notes, shelter_id
    ) VALUES (2, 2, 2, 'accepted', 1, 'MarkerA', 1);
    INSERT INTO shift_feedback (id, application_id, rating, comment, shelter_id)
      VALUES (1, 1, 3, 'MarkerA', 1);
    INSERT INTO swap_requests (id, application_id, status, claim_token, waitlist_offered_to_user_id, shelter_id)
      VALUES (1, 1, 'open', 'marker-a-claim-token', 2, 1);
    INSERT INTO volunteer_hours (record_id, user_id, opportunity_id, date, hours, approved, shelter_id)
      VALUES (1, 2, 1, '2099-06-01', 2, 0, 1);
    INSERT INTO qualifications (id, name, description, shelter_id)
      VALUES (1, 'MarkerA handling', 'MarkerA', 1);
    INSERT INTO volunteer_qualifications (id, user_id, qualification_id, awarded_at, shelter_id)
      VALUES (1, 2, 1, '2099-01-01', 1);
    INSERT INTO opportunity_qualifications (opportunity_id, qualification_id, shelter_id)
      VALUES (1, 1, 1);
    INSERT INTO tags (id, name, shelter_id) VALUES (100, 'MarkerA', 1);
    INSERT INTO volunteer_tags (user_id, tag_id, shelter_id) VALUES (2, 100, 1);
    INSERT INTO opportunity_tags (opportunity_id, tag_id, shelter_id) VALUES (1, 100, 1);
    INSERT INTO opportunity_match_queue (id, opportunity_id, user_id, shelter_id)
      VALUES (1, 1, 2, 1);
    INSERT INTO tag_digest_log (user_id, digest_date, shelter_id) VALUES (2, '2099-06-01', 1);
    INSERT INTO custom_fields (id, label, shelter_id) VALUES (1, 'MarkerA field', 1);
    INSERT INTO custom_field_values (id, field_id, user_id, value, shelter_id)
      VALUES (1, 1, 2, 'MarkerA', 1);
    INSERT INTO waivers (id, title, body, shelter_id) VALUES (1, 'MarkerA waiver', 'MarkerA', 1);
    INSERT INTO waiver_acceptances (id, waiver_id, user_id, version, shelter_id)
      VALUES (1, 1, 2, 1, 1);
    INSERT INTO user_documents (
      id, user_id, filename, original_name, mime_type, size, label, shelter_id
    ) VALUES (1, 2, 'MarkerA.pdf', 'MarkerA.pdf', 'application/pdf', 4, 'MarkerA', 1);
    INSERT INTO admin_messages (id, admin_id, subject, body, shelter_id)
      VALUES (1, 1, 'MarkerA', 'MarkerA', 1);
    INSERT INTO audit_log (id, user_id, action, entity_type, detail_json, shelter_id)
      VALUES (1, 1, 'MarkerA.touch', 'users', '{"note":"MarkerA"}', 1);
    INSERT INTO group_bookings (
      id, opportunity_id, group_name, contact_name, contact_email, size, notes, shelter_id
    ) VALUES (1, 1, 'MarkerA group', 'MarkerA', 'group@example.test', 2, 'MarkerA', 1);
    INSERT INTO animals (id, name, notes, shelter_id) VALUES (1, 'MarkerA dog', 'MarkerA', 1);
    INSERT INTO opportunity_animals (opportunity_id, animal_id, shelter_id) VALUES (1, 1, 1);
    INSERT INTO animal_activity (id, animal_id, user_id, application_id, activity_type, notes, shelter_id)
      VALUES (1, 1, 2, 1, 'walk', 'MarkerA', 1);
    INSERT INTO animal_photos (animal_id, content, mime_type, shelter_id)
      VALUES (1, decode('ffd8', 'hex'), 'image/jpeg', 1);
    INSERT INTO foster_requests (
      id, animal_id, created_by, needed_from, description, status, shelter_id
    ) VALUES (1, 1, 1, '2099-06-01', 'MarkerA', 'open', 1);
    INSERT INTO foster_offers (id, request_id, user_id, note, shelter_id)
      VALUES (1, 1, 2, 'MarkerA', 1);
    INSERT INTO foster_placements (
      id, animal_id, user_id, request_id, started_on, status, notes, shelter_id
    ) VALUES (1, 1, 2, 1, '2099-06-01', 'active', 'MarkerA', 1);
    INSERT INTO transport_runs (id, animal_id, title, run_date, created_by, shelter_id)
      VALUES (1, 1, 'MarkerA run', '2099-06-01', 1, 1);
    INSERT INTO transport_legs (
      id, run_id, leg_order, from_location, to_location, shelter_id
    ) VALUES (1, 1, 1, 'MarkerA', 'Yard', 1);
    INSERT INTO incidents (id, animal_id, opportunity_id, reported_by, body, shelter_id)
      VALUES (1, 1, 1, 1, 'MarkerA', 1);
    INSERT INTO message_threads (id, subject, context_type, context_id, created_by, shelter_id)
      VALUES (1, 'MarkerA thread', 'direct', NULL, 1, 1);
    INSERT INTO thread_participants (thread_id, user_id, shelter_id) VALUES (1, 1, 1);
    INSERT INTO messages (id, thread_id, user_id, body, shelter_id)
      VALUES (1, 1, 1, 'MarkerA', 1);
    INSERT INTO message_digest_log (user_id, digest_hour, shelter_id)
      VALUES (1, '2099-06-01 10:00:00', 1);
    INSERT INTO shift_notes (id, opportunity_id, author_id, body, shelter_id)
      VALUES (1, 1, 1, 'MarkerA', 1);
    INSERT INTO volunteer_shift_notes (
      id, application_id, user_id, opportunity_id, body, shelter_id
    ) VALUES (1, 1, 2, 1, 'MarkerA', 1);
    INSERT INTO certificates (id, user_id, code, shelter_id)
      VALUES (1, 2, 'MARKERACODE1', 1);
    INSERT INTO volunteer_references (
      id, user_id, referee_name, referee_email, token_hash, expires_at, shelter_id
    ) VALUES (
      1, 2, 'MarkerA', 'ref@example.test', '${referenceHash}', '2099-12-01', 1
    );
    INSERT INTO background_checks (id, user_id, status, notes, shelter_id)
      VALUES (1, 2, 'pending', 'MarkerA', 1);
    INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, shelter_id)
      VALUES (1, 2, 'https://push.example.test/MarkerA', 'key', 'auth', 1);
    INSERT INTO opportunity_templates (id, name, payload_json, created_by, shelter_id)
      VALUES (1, 'MarkerA template', '{}', 1, 1);
    INSERT INTO shelter_closures (id, starts_on, ends_on, reason, created_by, shelter_id)
      VALUES (1, '2099-12-24', '2099-12-26', 'MarkerA closure', 1, 1);
  `);

  const sequences = [
    ['shelters', 'id'],
    ['users', 'user_id'],
    ['volunteer_profiles', 'profile_id'],
    ['opportunities', 'opportunity_id'],
    ['applications', 'application_id'],
    ['shift_feedback', 'id'],
    ['swap_requests', 'id'],
    ['volunteer_hours', 'record_id'],
    ['qualifications', 'id'],
    ['volunteer_qualifications', 'id'],
    ['tags', 'id'],
    ['opportunity_match_queue', 'id'],
    ['custom_fields', 'id'],
    ['custom_field_values', 'id'],
    ['waivers', 'id'],
    ['waiver_acceptances', 'id'],
    ['user_documents', 'id'],
    ['admin_messages', 'id'],
    ['audit_log', 'id'],
    ['group_bookings', 'id'],
    ['animals', 'id'],
    ['animal_activity', 'id'],
    ['foster_requests', 'id'],
    ['foster_offers', 'id'],
    ['foster_placements', 'id'],
    ['transport_runs', 'id'],
    ['transport_legs', 'id'],
    ['incidents', 'id'],
    ['message_threads', 'id'],
    ['messages', 'id'],
    ['shift_notes', 'id'],
    ['volunteer_shift_notes', 'id'],
    ['certificates', 'id'],
    ['volunteer_references', 'id'],
    ['background_checks', 'id'],
    ['push_subscriptions', 'id'],
    ['opportunity_templates', 'id'],
    ['shelter_closures', 'id'],
  ];
  for (const [table, column] of sequences) {
    if (!/^[a-z_]+$/.test(table) || !/^[a-z_]+$/.test(column)) {
      throw new Error(`Bad sequence name ${table}.${column}`);
    }
    await admin.query(
      `SELECT setval(pg_get_serial_sequence('${table}', '${column}'), (SELECT MAX(${column}) FROM ${table}))`
    );
  }
}

async function countsForShelter(admin) {
  const { TENANT_TABLES } = require('../utils/shelterContext');
  const counts = {};
  for (const table of TENANT_TABLES) {
    if (table === 'shelters' || !/^[a-z_]+$/.test(table)) continue;
    const result = await admin.query(`SELECT count(*)::int AS n FROM ${table} WHERE shelter_id = 1`);
    counts[table] = result.rows[0].n;
  }
  return counts;
}

async function snapshot(admin) {
  const result = await admin.query(`
    SELECT
      (SELECT name FROM animals WHERE id = 1) AS animal_name,
      (SELECT status FROM applications WHERE application_id = 1) AS app_status,
      (SELECT checked_in_at IS NULL FROM applications WHERE application_id = 1) AS not_checked_in,
      (SELECT approved FROM volunteer_hours WHERE record_id = 1) AS hours_approved,
      (SELECT password FROM users WHERE user_id = 2) AS volunteer_password,
      (SELECT reset_token FROM users WHERE user_id = 2) AS reset_token,
      (SELECT last_name FROM users WHERE user_id = 2) AS last_name,
      (SELECT status FROM foster_placements WHERE id = 1) AS placement_status,
      (SELECT ended_on IS NULL FROM foster_placements WHERE id = 1) AS placement_open,
      (SELECT body FROM incidents WHERE id = 1) AS incident_body,
      (SELECT status FROM volunteer_references WHERE id = 1) AS reference_status,
      (SELECT count(*)::int FROM users WHERE shelter_id = 1) AS user_count
  `);
  return result.rows[0];
}

async function assertRls(admin) {
  await admin.query('BEGIN');
  try {
    await admin.query(`SELECT set_config('app.shelter_id', '2', true)`);
    await admin.query('SET LOCAL ROLE shelterlink_tenant');
    const animals = await admin.query('SELECT count(*)::int AS n FROM animals');
    const users = await admin.query('SELECT count(*)::int AS n FROM users');
    if (animals.rows[0].n !== 0) {
      throw new Error(`RLS let shelter 2 see ${animals.rows[0].n} animals`);
    }
    if (users.rows[0].n !== 2) {
      throw new Error(`RLS user count for shelter 2 was ${users.rows[0].n}, expected 2`);
    }
  } finally {
    await admin.query('ROLLBACK');
  }
}

// Database-level fail-closed: the default app role, used when applyTenant is
// skipped or no shelter context is set, cannot read or write tenant rows.
async function assertAppRoleBlocked(admin) {
  await admin.query('BEGIN');
  try {
    await admin.query('SET LOCAL ROLE shelterlink_app');
    for (const table of ['opportunities', 'applications', 'animals', 'volunteer_hours', 'users']) {
      await admin.query('SAVEPOINT app_role_read');
      try {
        const result = await admin.query(`SELECT count(*)::int AS n FROM ${table}`);
        await admin.query('RELEASE SAVEPOINT app_role_read');
        if (result.rows[0].n !== 0) {
          throw new Error(`shelterlink_app could read ${result.rows[0].n} rows from ${table} without applyTenant`);
        }
      } catch (err) {
        await admin.query('ROLLBACK TO SAVEPOINT app_role_read');
        if (err.code !== '42501') throw err;
      }
    }
    await admin.query('SAVEPOINT app_role_write');
    let writeBlocked = false;
    try {
      await admin.query(
        `INSERT INTO opportunities (
           title, description, location, start_date, end_date, max_volunteers, status, created_by, shelter_id
         ) VALUES ('leak', 'leak', 'Yard', '2099-01-01', '2099-01-01', 1, 'open', 1, 1)`
      );
    } catch (err) {
      writeBlocked = true;
      await admin.query('ROLLBACK TO SAVEPOINT app_role_write');
    }
    if (!writeBlocked) {
      throw new Error('shelterlink_app was allowed to insert a tenant opportunity without applyTenant');
    }
  } finally {
    await admin.query('ROLLBACK');
  }
}

async function assertPlatformLoginAndSession(admin) {
  await admin.query('BEGIN');
  try {
    await admin.query('SET LOCAL ROLE shelterlink_platform');
    const users = await admin.query(
      `SELECT email FROM users WHERE email = 'b.admin@example.test'`
    );
    if (users.rows.length !== 1) {
      throw new Error(`platform login lookup returned ${users.rows.length} rows`);
    }
  } finally {
    await admin.query('ROLLBACK');
  }
  await admin.query('BEGIN');
  try {
    await admin.query('SET LOCAL ROLE shelterlink_app');
    await admin.query(
      `INSERT INTO session (sid, sess, expire) VALUES ('rls-app-test', '{"userId":"4"}', '2099-01-01 00:00:00')`
    );
    const rows = await admin.query(`SELECT sid FROM session WHERE sid = 'rls-app-test'`);
    if (rows.rows.length !== 1) {
      throw new Error('shelterlink_app could not read a session row it just wrote');
    }
    await admin.query(`DELETE FROM session WHERE sid = 'rls-app-test'`);
  } finally {
    await admin.query('ROLLBACK');
  }
}

function request(port, method, urlPath, { json, raw, type, cookie } = {}) {
  const payload = raw || (json == null ? null : Buffer.from(JSON.stringify(json)));
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: urlPath,
      method,
      headers: {
        ...(payload ? {
          'content-type': type || 'application/json',
          'content-length': payload.length,
        } : {}),
        ...(cookie ? { cookie } : {}),
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        resolve({
          status: res.statusCode,
          text: Buffer.concat(chunks).toString('utf8'),
          setCookie: res.headers['set-cookie'] || [],
        });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function sessionCookie(setCookie) {
  let cookie = '';
  for (const line of setCookie) {
    const pair = String(line).split(';')[0];
    if (pair.startsWith('connect.sid=')) cookie = pair;
  }
  return cookie;
}

function leaks(text) {
  if (text.includes(MARKER)) return MARKER;
  for (const email of A_EMAILS) {
    if (text.includes(email)) return email;
  }
  return '';
}

function cases(feedbackToken) {
  const deny = (method, urlPath, json) => ({ method, urlPath, json, expect: 'deny' });
  const own = (method, urlPath, json) => ({ method, urlPath, json, expect: 'own' });
  const list = [
    own('GET', '/api/auth/me'),
    own('GET', '/api/volunteer/profile'),
    own('GET', '/api/volunteer/badges'),
    own('GET', '/api/volunteer/hours-statement?startDate=2026-01-01&endDate=2026-12-31'),
    own('GET', '/api/opportunities'),
    own('GET', '/api/applications'),
    own('GET', '/api/applications/my-applications'),
    own('GET', '/api/applications/no-shows'),
    own('GET', '/api/hours/my-hours'),
    own('GET', '/api/hours/pending'),
    own('GET', '/api/admin/day-sheet?date=2099-06-01'),
    own('GET', '/api/admin/week-sheet'),
    own('GET', '/api/admin/week-sheet.ics'),
    own('GET', '/api/admin/this-week'),
    own('GET', '/api/admin/milestones'),
    own('GET', '/api/admin/expiry-dashboard'),
    own('GET', '/api/admin/week-sheet/copy-preview?source_week=2099-06-01&target_week=2099-06-08'),
    own('GET', '/api/admin/stats'),
    own('GET', '/api/admin/stats/leaderboard'),
    own('GET', '/api/admin/volunteers'),
    own('GET', '/api/admin/messages'),
    own('GET', '/api/admin/audit-log'),
    own('GET', '/api/admin/audit-log.csv'),
    own('GET', '/api/export/volunteers'),
    own('GET', '/api/export/hours'),
    own('GET', '/api/export/community-service'),
    own('GET', '/api/admin/reports/newsletter-audience.csv'),
    own('GET', '/api/admin/reports/newsletter-sync'),
    own('GET', '/api/public/opportunities'),
    own('GET', '/api/public/opportunities.ics'),
    own('GET', '/api/stats/me'),
    own('GET', '/api/stats/leaderboard'),
    own('GET', '/api/qualifications'),
    own('GET', '/api/custom-fields'),
    own('GET', '/api/waivers'),
    own('GET', '/api/documents/mine'),
    own('GET', '/api/tags'),
    own('GET', '/api/feedback/admin'),
    own('GET', '/api/feedback/my-past-shifts'),
    own('GET', '/api/volunteer-shift-notes/mine'),
    own('GET', '/api/group-bookings'),
    own('GET', '/api/animals'),
    own('GET', '/api/animals/me/helped'),
    own('GET', '/api/animals/care-gaps'),
    own('GET', '/api/animals/care-gaps?days=1'),
    own('GET', '/api/fosters/requests'),
    own('GET', '/api/fosters/placements'),
    own('GET', '/api/fosters/my-placements'),
    own('GET', '/api/transport'),
    own('GET', '/api/transport/legs/open'),
    own('GET', '/api/incidents'),
    own('GET', '/api/threads'),
    own('GET', '/api/threads/unread-count'),
    own('GET', '/api/vetting/admin/pipeline'),
    own('GET', '/api/vetting/admin/expiring'),
    own('GET', '/api/vetting/me/references'),
    own('GET', '/api/opportunity-templates'),
    own('GET', '/api/push/prefs'),
    own('GET', '/api/me/ical-feed'),

    deny('GET', '/api/opportunities/1'),
    deny('PUT', '/api/opportunities/1', { title: 'Changed', status: 'closed' }),
    deny('DELETE', '/api/opportunities/1'),
    deny('POST', '/api/opportunities/1/clone'),
    deny('POST', '/api/opportunities/1/urgent'),
    deny('GET', '/api/opportunities/1/notes'),
    deny('POST', '/api/opportunities/1/notes', { body: 'note' }),
    deny('DELETE', '/api/opportunities/1/notes/1'),
    deny('GET', '/api/applications/1/ics'),
    deny('PUT', '/api/applications/1', { status: 'rejected' }),
    deny('PATCH', '/api/applications/1/no-show'),
    deny('PATCH', '/api/applications/1/no-show/contacted', { send_email: false }),
    deny('POST', '/api/applications/1/check-in', { code: 'ABC123' }),
    deny('POST', '/api/applications/1/check-out', { code: 'ABC123' }),
    deny('DELETE', '/api/applications/1'),
    deny('POST', '/api/applications/1/swap'),
    deny('POST', '/api/applications/swaps/1/claim'),
    deny('DELETE', '/api/applications/swaps/1'),
    deny('POST', '/api/applications/swaps/claim-by-token', { token: 'marker-a-claim-token' }),
    deny('POST', '/api/applications', { opportunityId: 1 }),
    deny('PUT', '/api/hours/1/approve'),
    deny('POST', '/api/hours', { opportunityId: 1, date: '2020-01-01', hours: 1 }),
    deny('GET', '/api/admin/volunteers/2'),
    deny('GET', '/api/admin/volunteers/2/reliability'),
    deny('GET', '/api/admin/volunteers/2/milestones'),
    deny('POST', '/api/admin/volunteers/2/milestones/anniversary_1y/email', {}),
    deny('GET', '/api/admin/volunteers/2/staff-notes'),
    deny('POST', '/api/admin/volunteers/2/staff-notes', { body: 'cross shelter' }),
    deny('PUT', '/api/admin/volunteers/2/staff-notes/1', { body: 'cross shelter' }),
    deny('DELETE', '/api/admin/volunteers/2/staff-notes/1'),
    deny('POST', '/api/admin/expiry-dashboard/remind', {
      kind: 'document',
      id: 1,
      send_email: true,
    }),
    deny('GET', '/api/admin/volunteers/2/hours-statement?startDate=2026-01-01&endDate=2026-12-31'),
    deny('PUT', '/api/admin/volunteers/2/approval', { approved: false }),
    deny('PUT', '/api/admin/volunteers/2/foster-approval', { foster_approved: false }),
    deny('PUT', '/api/admin/volunteers/2/service-settings', { volunteer_type: 'regular' }),
    deny('GET', '/api/admin/volunteers/2/qualifications'),
    deny('POST', '/api/admin/volunteers/2/qualifications', { qualification_id: 1 }),
    deny('DELETE', '/api/admin/volunteers/2/qualifications/1'),
    deny('GET', '/api/admin/volunteers/2/custom-fields'),
    deny('GET', '/api/admin/volunteers/2/waivers'),
    deny('GET', '/api/admin/volunteers/2/documents'),
    deny('GET', '/api/admin/volunteers/2/shift-notes'),
    deny('GET', '/api/admin/opportunities/1/volunteer-notes'),
    deny('GET', '/api/admin/gdpr/volunteers/2/export'),
    deny('POST', '/api/admin/gdpr/volunteers/2/erase', { confirmation: 'DELETE' }),
    // SL-DAY-09: staff cannot pull another shelter's volunteer via admin GDPR export
    // (covered above). Self-export is exercised after volunteer login below.
    // SL-DAY-03: merge must not touch another shelter's volunteers.
    deny('POST', '/api/admin/volunteers/merge/preview', {
      keep_user_id: 2,
      duplicate_user_id: 4,
    }),
    deny('POST', '/api/admin/volunteers/merge', {
      keep_user_id: 2,
      duplicate_user_id: 4,
    }),
    deny('POST', '/api/admin/volunteers/merge/preview', {
      keep_user_id: 4,
      duplicate_user_id: 2,
    }),
    deny('POST', '/api/admin/volunteers/merge', {
      keep_user_id: 4,
      duplicate_user_id: 2,
    }),
    // Retention settings/preview/run are scoped to the caller's shelter (own),
    // not foreign ids. Cross-shelter checks run after the deny loop.
    { method: 'GET', urlPath: '/api/admin/settings/retention', expect: 'own' },
    {
      method: 'PUT',
      urlPath: '/api/admin/settings/retention',
      json: { retention_inactive_months: 12 },
      expect: 'own',
    },
    { method: 'GET', urlPath: '/api/admin/gdpr/retention/preview', expect: 'own' },
    deny('PUT', '/api/admin/users/2/role', { role: 'staff' }),
    deny('GET', '/api/qualifications/1'),
    deny('PUT', '/api/qualifications/1', { name: 'Changed' }),
    deny('DELETE', '/api/qualifications/1'),
    deny('PUT', '/api/custom-fields/1', { label: 'Changed' }),
    deny('DELETE', '/api/custom-fields/1'),
    deny('PUT', '/api/waivers/1', { title: 'Changed', body: 'Changed' }),
    deny('GET', '/api/documents/1/download'),
    deny('PUT', '/api/documents/1', { label: 'Changed' }),
    deny('DELETE', '/api/documents/1'),
    deny('GET', `/api/feedback?token=${encodeURIComponent(feedbackToken)}`),
    deny('POST', '/api/feedback', { token: feedbackToken, rating: 5, comment: 'no' }),
    deny('PATCH', '/api/feedback/admin/1/handled'),
    deny('GET', '/api/feedback/link/1'),
    deny('POST', '/api/group-bookings', {
      opportunity_id: 1,
      group_name: 'Other',
      contact_name: 'Pat',
      contact_email: 'pat@example.test',
      size: 1,
      started_at: Date.now() - 10000,
    }),
    deny('POST', '/api/group-bookings/1/confirm'),
    deny('POST', '/api/group-bookings/1/decline'),
    deny('GET', '/api/animals/1'),
    deny('PUT', '/api/animals/1', { name: 'Changed' }),
    deny('GET', '/api/animals/1/photo'),
    deny('POST', '/api/animals/1/activity', { application_id: 1, activity_type: 'walk' }),
    deny('GET', '/api/fosters/requests/1'),
    deny('PUT', '/api/fosters/requests/1', { description: 'Changed' }),
    deny('POST', '/api/fosters/requests/1/cancel'),
    deny('GET', '/api/fosters/requests/1/offers'),
    deny('POST', '/api/fosters/requests/1/offers', { note: 'no' }),
    deny('POST', '/api/fosters/offers/1/confirm'),
    deny('POST', '/api/fosters/placements/1/end'),
    deny('POST', '/api/fosters/placements/1/check-in', { note: 'no' }),
    deny('POST', '/api/fosters/requests', {
      animal_id: 1,
      needed_from: '2099-07-01',
      description: 'no',
    }),
    deny('GET', '/api/transport/1'),
    deny('PUT', '/api/transport/1/status', { status: 'cancelled' }),
    deny('POST', '/api/transport/1/chase'),
    deny('POST', '/api/transport/legs/1/claim'),
    deny('POST', '/api/transport/legs/1/complete'),
    deny('GET', '/api/incidents/1'),
    deny('PUT', '/api/incidents/1', { body: 'Changed' }),
    deny('POST', '/api/incidents/1/resolve'),
    deny('DELETE', '/api/incidents/1'),
    deny('POST', '/api/incidents', { animal_id: 1, opportunity_id: 1, body: 'no', severity: 'info' }),
    deny('GET', '/api/threads/1'),
    deny('POST', '/api/threads/1/messages', { body: 'no' }),
    deny('DELETE', '/api/threads/1/messages/1'),
    deny('POST', '/api/threads/1/read'),
    deny('POST', '/api/threads', {
      context_type: 'opportunity',
      context_id: 1,
      body: 'no',
    }),
    deny('POST', '/api/threads', {
      context_type: 'foster_placement',
      context_id: 1,
      body: 'no',
    }),
    deny('POST', '/api/threads', {
      context_type: 'transport_run',
      context_id: 1,
      body: 'no',
    }),
    deny('GET', '/api/vetting/volunteers/2/references'),
    deny('POST', '/api/vetting/volunteers/2/references', {
      referee_name: 'Other',
      referee_email: 'other@example.test',
    }),
    deny('GET', '/api/vetting/volunteers/2/background-checks'),
    deny('PUT', '/api/vetting/volunteers/2/background-checks/1', {
      check_type: 'accessni_basic',
      status: 'clear',
    }),
    deny('GET', `/api/public/references/${encodeURIComponent(REFERENCE_TOKEN)}`),
    deny('POST', `/api/public/references/${encodeURIComponent(REFERENCE_TOKEN)}`, {
      is_suitable: true,
      comments: 'no',
    }),
    deny('GET', '/api/public/verify-certificate/MARKERACODE1'),
    deny('GET', `/api/my-shifts.ics?token=${ICAL_A}`),
    deny('GET', '/api/opportunity-templates/1'),
    deny('DELETE', '/api/opportunity-templates/1'),
    // SL-LATER-30: closures are listed per shelter; foreign ids are 404.
    own('GET', '/api/admin/closures?include_past=true'),
    own('GET', '/api/opportunities/closures'),
    deny('GET', '/api/admin/closures/1/affected'),
    deny('DELETE', '/api/admin/closures/1'),
    { method: 'GET', urlPath: '/api/animals?shelter_id=1', expect: 'rejected' },
    { method: 'GET', urlPath: '/api/animals/care-gaps?shelter_id=1', expect: 'rejected' },
    { method: 'POST', urlPath: '/api/animals', json: { name: 'Dog', shelter_id: 1 }, expect: 'rejected' },
    { method: 'POST', urlPath: '/api/auth/forgot-password', json: { email: 'a.volunteer@example.test' }, expect: 'forgot' },
    {
      method: 'POST',
      urlPath: '/api/auth/reset-password',
      json: { token: RESET_TOKEN, password: 'Password2' },
      expect: 'reset',
    },
  ];
  return list;
}

async function main() {
  let admin;
  let httpServer;
  let closePool;
  try {
    if (USE_SERVICE) await resetServiceDatabase();
    else startCluster();
    admin = new Client({ connectionString: LOCAL });
    await admin.connect();
    await applySchema(admin);
    await seed(admin);
    await assertRls(admin);
    await assertAppRoleBlocked(admin);
    await assertPlatformLoginAndSession(admin);

    await admin.query(`
      CREATE TABLE IF NOT EXISTS "session" (
        "sid" varchar NOT NULL,
        "sess" json NOT NULL,
        "expire" timestamp(6) NOT NULL,
        PRIMARY KEY ("sid")
      )
    `);
    await admin.query('CREATE INDEX IF NOT EXISTS "IDX_session_expire" ON "session" ("expire")');
    await admin.query('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE session TO shelterlink_tenant');
    await admin.query('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO shelterlink_tenant');

    const started = require('../server');
    closePool = require('../config/database').closePool;

    httpServer = await new Promise((resolve) => {
      const server = started.app.listen(0, '127.0.0.1', () => resolve(server));
    });
    const port = httpServer.address().port;
    const { createFeedbackToken } = require('../utils/feedbackToken');
    const feedbackToken = createFeedbackToken(1);

    const login = await request(port, 'POST', '/api/auth/login', {
      json: { email: 'b.admin@example.test', password: 'Password1' },
    });
    if (login.status !== 200) {
      throw new Error(`Shelter B login failed ${login.status}: ${login.text}`);
    }
    const cookie = sessionCookie(login.setCookie);
    if (!cookie) throw new Error('Login did not set a session cookie');
    if (leaks(login.text)) throw new Error(`Login response leaked ${leaks(login.text)}`);

    // SL-DAY-09: shelter B volunteer self-export is 200 and never includes shelter A markers.
    const volLogin = await request(port, 'POST', '/api/auth/login', {
      json: { email: 'b.volunteer@example.test', password: 'Password1' },
    });
    if (volLogin.status !== 200) {
      throw new Error(`Shelter B volunteer login failed ${volLogin.status}: ${volLogin.text}`);
    }
    const volCookie = sessionCookie(volLogin.setCookie);
    if (!volCookie) throw new Error('Volunteer login did not set a session cookie');
    for (const exportPath of ['/api/volunteer/data-export', '/api/volunteer/data-export?format=zip']) {
      const selfExport = await request(port, 'GET', exportPath, { cookie: volCookie });
      if (selfExport.status !== 200 || leaks(selfExport.text)) {
        throw new Error(
          `self-export ${exportPath} -> ${selfExport.status} ${
            leaks(selfExport.text) ? `leaked ${leaks(selfExport.text)}` : selfExport.text.slice(0, 180)
          }`
        );
      }
      if (exportPath.includes('format=zip')) {
        // request() decodes as utf8; store-method ZIP still starts with ASCII "PK".
        const asBuf = Buffer.from(selfExport.text, 'latin1');
        if (asBuf.length < 4 || asBuf.readUInt32LE(0) !== 0x04034b50) {
          throw new Error(`self-export ZIP missing local header for ${exportPath}`);
        }
        if (asBuf.includes(Buffer.from('MarkerA')) || asBuf.includes(Buffer.from('a.volunteer@example.test'))) {
          throw new Error('self-export ZIP leaked shelter A data');
        }
      } else {
        const payload = JSON.parse(selfExport.text);
        if (Number(payload.user?.user_id) !== 4) {
          throw new Error(`self-export returned wrong user ${selfExport.text.slice(0, 180)}`);
        }
        if (JSON.stringify(payload).includes('MarkerA') || JSON.stringify(payload).includes('a.volunteer@example.test')) {
          throw new Error('self-export leaked shelter A data');
        }
      }
    }
    // Cross-tenant: shelter B admin still cannot export shelter A volunteer (also in cases()).
    const crossGdpr = await request(port, 'GET', '/api/admin/gdpr/volunteers/2/export', { cookie });
    if (![403, 404].includes(crossGdpr.status) || leaks(crossGdpr.text)) {
      throw new Error(`cross-tenant GDPR export -> ${crossGdpr.status} ${crossGdpr.text.slice(0, 180)}`);
    }

    const beforeCounts = await countsForShelter(admin);
    const beforeRow = await snapshot(admin);
    const failures = [];

    for (const item of cases(feedbackToken)) {
      const response = await request(port, item.method, item.urlPath, { json: item.json, cookie });
      const leak = leaks(response.text);
      let ok = false;
      if (item.expect === 'deny') ok = response.status === 403 || response.status === 404;
      else if (item.expect === 'own') ok = response.status === 200;
      else if (item.expect === 'rejected') ok = response.status === 400 && response.text.includes('shelter_id is not accepted');
      else if (item.expect === 'forgot') ok = response.status === 200;
      else if (item.expect === 'reset') ok = response.status === 400;
      if (!ok || leak) {
        failures.push(`${item.method} ${item.urlPath} -> ${response.status} ${leak ? `leaked ${leak}` : response.text.slice(0, 180)}`);
      }
      if (item.urlPath === '/api/admin/stats' && response.status === 200) {
        const stats = JSON.parse(response.text);
        if (Number(stats.totalVolunteers) !== 1 || Number(stats.activeOpportunities) !== 0 || Number(stats.totalApprovedVolunteers) !== 2) {
          failures.push(`stats leaked other shelter counts ${response.text}`);
        }
      }
    }

    // SL-LATER-34: shelter B sees only its own attendance counts.
    const bList = await request(port, 'GET', '/api/admin/volunteers', { cookie });
    if (bList.status === 200) {
      const rows = JSON.parse(bList.text);
      if (rows.some((r) => Number(r.user_id) === 2)) failures.push('volunteer list showed shelter A volunteer');
      if (rows.some((r) => Number(r.no_shows_12m) !== 0 || Number(r.attended_12m) !== 0)) {
        failures.push(`volunteer list leaked attendance counts ${bList.text.slice(0, 180)}`);
      }
    }
    const bOwn = await request(port, 'GET', '/api/admin/volunteers/4/reliability', { cookie });
    if (bOwn.status !== 200 || Number(JSON.parse(bOwn.text || '{}').no_shows) !== 0) {
      failures.push(`own reliability -> ${bOwn.status} ${bOwn.text.slice(0, 180)}`);
    }
    // Shelter A's own staff do see the A no-show: the query works on Postgres.
    const aLogin = await request(port, 'POST', '/api/auth/login', {
      json: { email: 'a.admin@example.test', password: 'Password1' },
    });
    const aCookie = sessionCookie(aLogin.setCookie);
    const aOwn = aCookie
      ? await request(port, 'GET', '/api/admin/volunteers/2/reliability', { cookie: aCookie })
      : { status: aLogin.status, text: aLogin.text };
    if (aOwn.status !== 200 || Number(JSON.parse(aOwn.text || '{}').no_shows) !== 1) {
      failures.push(`shelter A reliability -> ${aOwn.status} ${String(aOwn.text).slice(0, 180)}`);
    }

    const photo = Buffer.concat([
      Buffer.from('------ShelterLinkTenant\r\nContent-Disposition: form-data; name="photo"; filename="a.jpg"\r\nContent-Type: image/jpeg\r\n\r\n'),
      Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
      Buffer.from('\r\n------ShelterLinkTenant--\r\n'),
    ]);
    const uploaded = await request(port, 'POST', '/api/animals/1/photo', {
      raw: photo,
      type: 'multipart/form-data; boundary=----ShelterLinkTenant',
      cookie,
    });
    if (![403, 404].includes(uploaded.status) || leaks(uploaded.text)) {
      failures.push(`POST /api/animals/1/photo -> ${uploaded.status} ${uploaded.text.slice(0, 180)}`);
    }

    const kioskLogin = await request(port, 'POST', '/api/kiosk/unlock', {
      json: { email: 'b.admin@example.test', password: 'Password1' },
    });
    const kioskCookie = sessionCookie(kioskLogin.setCookie);
    if (kioskLogin.status !== 200 || !kioskCookie) {
      failures.push(`kiosk unlock -> ${kioskLogin.status} ${kioskLogin.text.slice(0, 180)}`);
    } else {
      const today = await request(port, 'GET', '/api/kiosk/shifts/today', { cookie: kioskCookie });
      const checkIn = await request(port, 'POST', '/api/kiosk/applications/1/check-in', {
        json: { code: 'ABC123' },
        cookie: kioskCookie,
      });
      const checkOut = await request(port, 'POST', '/api/kiosk/applications/1/check-out', {
        json: { code: 'ABC123' },
        cookie: kioskCookie,
      });
      if (today.status !== 200 || leaks(today.text)) {
        failures.push(`kiosk today -> ${today.status} ${today.text.slice(0, 180)}`);
      }
      for (const [label, response] of [['check-in', checkIn], ['check-out', checkOut]]) {
        if (![403, 404].includes(response.status) || leaks(response.text)) {
          failures.push(`kiosk ${label} -> ${response.status} ${response.text.slice(0, 180)}`);
        }
      }
    }

    const brandB = await request(port, 'GET', '/api/public/brand', { cookie });
    const brandPublic = await request(port, 'GET', '/api/public/brand');
    if (brandB.status !== 200 || !brandB.text.includes('Second Shelter') || leaks(brandB.text)) {
      failures.push(`logged-in brand -> ${brandB.status} ${brandB.text.slice(0, 180)}`);
    }
    if (brandPublic.status !== 200 || !brandPublic.text.includes('Assisi Animal Sanctuary') || leaks(brandPublic.text)) {
      failures.push(`public brand -> ${brandPublic.status} ${brandPublic.text.slice(0, 180)}`);
    }

    // SL-LATER-19: retention preview/run stay on shelter B; shelter A volunteer
    // must not appear or be anonymised.
    await admin.query(`
      UPDATE users
         SET last_login = '2010-01-01 00:00:00', created_at = '2010-01-01 00:00:00'
       WHERE user_id = 2
    `);
    const retentionPut = await request(port, 'PUT', '/api/admin/settings/retention', {
      json: { retention_inactive_months: 1, shelter_id: 1 },
      cookie,
    });
    if (retentionPut.status !== 400) {
      failures.push(`retention put with shelter_id -> ${retentionPut.status} ${retentionPut.text.slice(0, 180)}`);
    }
    const retentionSave = await request(port, 'PUT', '/api/admin/settings/retention', {
      json: { retention_inactive_months: 1 },
      cookie,
    });
    if (retentionSave.status !== 200 || !retentionSave.text.includes('"retention_inactive_months":1')) {
      failures.push(`retention save -> ${retentionSave.status} ${retentionSave.text.slice(0, 180)}`);
    }
    const retentionPreview = await request(port, 'GET', '/api/admin/gdpr/retention/preview', { cookie });
    if (retentionPreview.status !== 200 || leaks(retentionPreview.text)) {
      failures.push(`retention preview -> ${retentionPreview.status} ${retentionPreview.text.slice(0, 180)}`);
    } else {
      const previewBody = JSON.parse(retentionPreview.text);
      if (previewBody.shelter_id !== 2) {
        failures.push(`retention preview shelter_id ${previewBody.shelter_id}`);
      }
      if ((previewBody.candidates || []).some((c) => Number(c.user_id) === 2)) {
        failures.push('retention preview listed shelter A volunteer');
      }
    }
    const retentionRun = await request(port, 'POST', '/api/admin/gdpr/retention/run', {
      json: {},
      cookie,
    });
    if (retentionRun.status !== 200 || leaks(retentionRun.text)) {
      failures.push(`retention run -> ${retentionRun.status} ${retentionRun.text.slice(0, 180)}`);
    } else {
      const runBody = JSON.parse(retentionRun.text);
      if (runBody.shelter_id !== 2) {
        failures.push(`retention run shelter_id ${runBody.shelter_id}`);
      }
      if ((runBody.results || []).some((r) => Number(r.user_id) === 2)) {
        failures.push('retention run touched shelter A volunteer');
      }
    }
    const aVolunteer = await admin.query(
      `SELECT anonymised_at FROM users WHERE user_id = 2`
    );
    if (aVolunteer.rows[0]?.anonymised_at) {
      failures.push('shelter A volunteer was anonymised by shelter B retention');
    }

    const { createShelterWithAdmin } = require('../services/shelterProvision');
    const logo = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64'
    );
    const created = await createShelterWithAdmin({
      name: 'North Shelter',
      slug: 'north',
      adminName: 'Cora North',
      adminEmail: 'c.admin@example.test',
      adminPassword: 'NorthShelter1',
      logo,
      logoMime: 'image/png',
    });
    if (created.shelterId < 3) failures.push(`create shelter returned id ${created.shelterId}`);
    const northLogin = await request(port, 'POST', '/api/auth/login', {
      json: { email: 'c.admin@example.test', password: 'NorthShelter1' },
    });
    const northCookie = sessionCookie(northLogin.setCookie);
    if (northLogin.status !== 200 || !northCookie) {
      failures.push(`north login -> ${northLogin.status} ${northLogin.text.slice(0, 180)}`);
    } else {
      const northBrand = await request(port, 'GET', '/api/public/brand', { cookie: northCookie });
      const northLogo = await request(port, 'GET', '/api/public/brand/logo', { cookie: northCookie });
      const northAnimal = await request(port, 'GET', '/api/animals/1', { cookie: northCookie });
      if (northBrand.status !== 200 || !northBrand.text.includes('North Shelter') || leaks(northBrand.text) || northBrand.text.includes('Assisi')) {
        failures.push(`north brand -> ${northBrand.status} ${northBrand.text.slice(0, 180)}`);
      }
      if (northLogo.status !== 200 || !northLogo.text.includes('PNG')) {
        failures.push(`north logo -> ${northLogo.status}`);
      }
      if (![403, 404].includes(northAnimal.status) || leaks(northAnimal.text)) {
        failures.push(`north animal -> ${northAnimal.status} ${northAnimal.text.slice(0, 180)}`);
      }

      // SL-LATER-10: brand colour/logo settings stay on the logged-in shelter.
      const brandPut = await request(port, 'PUT', '/api/admin/settings/brand', {
        json: { primary_colour: '#115e59', shelter_id: 1 },
        cookie: northCookie,
      });
      if (brandPut.status !== 400) {
        failures.push(`north brand put with shelter_id -> ${brandPut.status} ${brandPut.text.slice(0, 180)}`);
      }
      const brandSave = await request(port, 'PUT', '/api/admin/settings/brand', {
        json: { primary_colour: '#115e59' },
        cookie: northCookie,
      });
      if (brandSave.status !== 200 || !brandSave.text.includes('#115e59')) {
        failures.push(`north brand save -> ${brandSave.status} ${brandSave.text.slice(0, 180)}`);
      }
      const northBrandColour = await request(port, 'GET', '/api/public/brand', { cookie: northCookie });
      const assisiBrandColour = await request(port, 'GET', '/api/public/brand');
      if (
        northBrandColour.status !== 200
        || !northBrandColour.text.includes('#115e59')
        || !northBrandColour.text.includes('North Shelter')
      ) {
        failures.push(`north brand colour -> ${northBrandColour.status} ${northBrandColour.text.slice(0, 180)}`);
      }
      if (
        assisiBrandColour.status !== 200
        || assisiBrandColour.text.includes('#115e59')
        || !assisiBrandColour.text.includes('Assisi Animal Sanctuary')
      ) {
        failures.push(`assisi brand after north colour -> ${assisiBrandColour.status} ${assisiBrandColour.text.slice(0, 180)}`);
      }
      const logoPng = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
        'base64'
      );
      const logoBody = Buffer.concat([
        Buffer.from('------ShelterLinkBrand\r\nContent-Disposition: form-data; name="logo"; filename="north.png"\r\nContent-Type: image/png\r\n\r\n'),
        logoPng,
        Buffer.from('\r\n------ShelterLinkBrand--\r\n'),
      ]);
      const logoUpload = await request(port, 'POST', '/api/admin/settings/brand/logo', {
        cookie: northCookie,
        raw: logoBody,
        type: 'multipart/form-data; boundary=----ShelterLinkBrand',
      });
      if (logoUpload.status !== 200 || !logoUpload.text.includes('"hasLogo":true')) {
        failures.push(`north logo upload -> ${logoUpload.status} ${logoUpload.text.slice(0, 180)}`);
      }
    }

    // Slug B (anonymous): public brand, opportunities, ICS, group booking and
    // register for shelter 'second' must never read or write shelter A.
    await admin.query(`
      INSERT INTO opportunities (
        opportunity_id, title, description, location, start_date, end_date, max_volunteers,
        status, created_by, check_in_code, shelter_id
      ) VALUES (
        900, 'Second open shift', 'Second', 'Barn', '2099-06-02 10:00:00', '2099-06-02 12:00:00', 4,
        'open', 3, 'SEC900', 2
      )
    `);
    const slugChecks = [];
    const slugCheck = (label, response, ok) => {
      slugChecks.push(label);
      if (!ok || leaks(response.text)) {
        failures.push(`slug ${label} -> ${response.status} ${leaks(response.text) ? `leaked ${leaks(response.text)}` : response.text.slice(0, 180)}`);
      }
    };

    const slugBrand = await request(port, 'GET', '/api/public/brand?shelter=second');
    slugCheck('brand', slugBrand, slugBrand.status === 200
      && slugBrand.text.includes('Second Shelter') && !slugBrand.text.includes('Assisi'));
    const slugLogo = await request(port, 'GET', '/api/public/brand/logo?shelter=second');
    slugCheck('logo', slugLogo, slugLogo.status === 404);
    const unknownBrand = await request(port, 'GET', '/api/public/brand?shelter=nowhere');
    slugCheck('unknown brand fail closed', unknownBrand, unknownBrand.status === 404
      && !unknownBrand.text.includes('Assisi Animal Sanctuary'));
    const unknownIcs = await request(port, 'GET', '/api/public/opportunities.ics?shelter=nowhere');
    slugCheck('unknown slug ICS is 404, never Assisi shifts', unknownIcs, unknownIcs.status === 404
      && !unknownIcs.text.includes('MarkerA'));

    // The logged-in shelter B request above already filled the 60s cache
    // entry for shelter 2 (before shift 900 existed), so this is a cache hit
    // on B's key. It must be a list with nothing from shelter A in it.
    const slugOpps = await request(port, 'GET', '/api/public/opportunities?shelter=second');
    let slugOppsList = null;
    try { slugOppsList = JSON.parse(slugOpps.text); } catch { slugOppsList = null; }
    slugCheck('opportunities', slugOpps, slugOpps.status === 200 && Array.isArray(slugOppsList)
      && !slugOpps.text.includes('MarkerA shift'));
    // The ICS feed is not cached, so it shows B's new shift and only that.
    const slugIcs = await request(port, 'GET', '/api/public/opportunities.ics?shelter=second');
    slugCheck('ics', slugIcs, slugIcs.status === 200 && slugIcs.text.includes('Second open shift'));
    // No slug and no session keeps the Assisi default. Shelter A's shift is
    // public there by design, so this one is checked by title, not leaks().
    const assisiOpps = await request(port, 'GET', '/api/public/opportunities');
    slugChecks.push('no slug -> Assisi');
    if (assisiOpps.status !== 200 || !assisiOpps.text.includes('MarkerA shift') || assisiOpps.text.includes('Second open shift')) {
      failures.push(`slug no slug -> Assisi -> ${assisiOpps.status} ${assisiOpps.text.slice(0, 180)}`);
    }

    const booking = (overrides) => ({
      group_name: 'Slug group',
      contact_name: 'Pat',
      size: 1,
      started_at: Date.now() - 10000,
      ...overrides,
    });
    const crossBooking = await request(port, 'POST', '/api/group-bookings', {
      json: booking({ opportunity_id: 1, shelter_slug: 'second', contact_email: 'slug1@example.test' }),
    });
    slugCheck('group booking of shelter A shift', crossBooking, [403, 404].includes(crossBooking.status));
    const ownBooking = await request(port, 'POST', '/api/group-bookings', {
      json: booking({ opportunity_id: 900, shelter_slug: 'second', contact_email: 'slug2@example.test' }),
    });
    slugCheck('group booking of shelter B shift', ownBooking, ownBooking.status === 201);
    const idBooking = await request(port, 'POST', '/api/group-bookings', {
      json: booking({ opportunity_id: 900, shelter_id: 1, contact_email: 'slug3@example.test' }),
    });
    slugCheck('group booking with shelter_id', idBooking, idBooking.status === 400
      && idBooking.text.includes('shelter_id is not accepted'));
    const bookings = await admin.query(
      `SELECT shelter_id FROM group_bookings WHERE contact_email LIKE 'slug%@example.test'`
    );
    if (bookings.rows.length !== 1 || Number(bookings.rows[0].shelter_id) !== 2) {
      failures.push(`slug group bookings landed in ${JSON.stringify(bookings.rows)}`);
    }

    const joiner = {
      first_name: 'Jo',
      last_name: 'Joiner',
      password: 'JoinerPassword1',
      privacy_notice: true,
    };
    const joined = await request(port, 'POST', '/api/auth/register', {
      json: { ...joiner, email: 'joiner.b@example.test', shelter_slug: 'second' },
    });
    slugCheck('register', joined, joined.status === 201);
    const unknownJoin = await request(port, 'POST', '/api/auth/register', {
      json: { ...joiner, email: 'joiner.none@example.test', shelter_slug: 'nowhere' },
    });
    slugCheck('register unknown slug', unknownJoin, unknownJoin.status === 404);
    const idJoin = await request(port, 'POST', '/api/auth/register', {
      json: { ...joiner, email: 'joiner.id@example.test', shelter_id: 1 },
    });
    slugCheck('register with shelter_id', idJoin, idJoin.status === 400
      && idJoin.text.includes('shelter_id is not accepted'));
    const joiners = await admin.query(
      `SELECT email, shelter_id FROM users WHERE email LIKE 'joiner.%@example.test' ORDER BY email`
    );
    if (joiners.rows.length !== 1 || joiners.rows[0].email !== 'joiner.b@example.test'
      || Number(joiners.rows[0].shelter_id) !== 2) {
      failures.push(`slug register rows ${JSON.stringify(joiners.rows)}`);
    }

    const pages = [
      ['/join/second', 200],
      ['/join/nowhere', 404],
      ['/register', 200],
      ['/s/second', 200],
      ['/s/second/opportunities', 200],
      ['/s/second/group-booking', 200],
    ];
    for (const [urlPath, status] of pages) {
      const page = await request(port, 'GET', urlPath);
      slugChecks.push(urlPath);
      if (page.status !== status) failures.push(`page ${urlPath} -> ${page.status}, expected ${status}`);
    }

    // Invite accept on real Postgres (PR6): the page check, a race of
    // parallel accepts on one token (exactly one wins), reuse refused, the
    // new account signs in on the invite's shelter, and two invites for the
    // same email racing on different shelters create only one account.
    {
      const { createInvite } = require('../services/shelterProvision');
      const { pool } = require('../config/database');
      const { runWithoutShelter } = require('../utils/shelterContext');
      const issue = (shelterId, email, role) => runWithoutShelter(
        () => createInvite(pool, { shelterId, email, role })
      );
      const acceptBody = (token) => ({
        token,
        first_name: 'Ivy',
        last_name: 'Invite',
        password: 'InvitedStaff1!',
        privacy_notice: true,
      });

      const invite = await issue(created.shelterId, 'ivy.staff@example.test', 'staff');
      const check = await request(port, 'POST', '/api/auth/invite/check', { json: { token: invite.token } });
      if (check.status !== 200 || !check.text.includes('"valid":true') || !check.text.includes('North Shelter')) {
        failures.push(`invite check -> ${check.status} ${check.text.slice(0, 180)}`);
      }

      const racers = await Promise.all(Array.from({ length: 5 }, () => request(
        port, 'POST', '/api/auth/accept-invite', { json: acceptBody(invite.token) }
      )));
      const wins = racers.filter((r) => r.status === 201);
      const losses = racers.filter((r) => r.status === 400 && /invite link is not valid/.test(r.text));
      if (wins.length !== 1 || losses.length !== 4) {
        failures.push(`invite race -> ${racers.map((r) => r.status).join(',')}`);
      }
      const ivy = await admin.query(
        `SELECT shelter_id, role, privacy_notice_version IS NOT NULL AS consent
         FROM users WHERE lower(email) = 'ivy.staff@example.test'`
      );
      if (ivy.rows.length !== 1 || Number(ivy.rows[0].shelter_id) !== created.shelterId
        || ivy.rows[0].role !== 'staff' || !ivy.rows[0].consent) {
        failures.push(`invite race users ${JSON.stringify(ivy.rows)}`);
      }
      const accepted = await admin.query(
        `SELECT count(*)::int AS n FROM audit_log
         WHERE action = 'invite.accepted' AND shelter_id = $1`,
        [created.shelterId]
      );
      if (accepted.rows[0].n !== 1) failures.push(`invite.accepted audit rows ${accepted.rows[0].n}`);
      const usedRow = await admin.query('SELECT used_at FROM admin_invites WHERE id = $1', [invite.inviteId]);
      if (!usedRow.rows[0] || !usedRow.rows[0].used_at) failures.push('invite not marked used');

      const recheck = await request(port, 'POST', '/api/auth/invite/check', { json: { token: invite.token } });
      if (recheck.status !== 200 || !recheck.text.includes('"valid":false')) {
        failures.push(`used invite check -> ${recheck.status} ${recheck.text.slice(0, 180)}`);
      }
      const ivyLogin = await request(port, 'POST', '/api/auth/login', {
        json: { email: 'ivy.staff@example.test', password: 'InvitedStaff1!' },
      });
      if (ivyLogin.status !== 200) failures.push(`invited login -> ${ivyLogin.status} ${ivyLogin.text.slice(0, 180)}`);

      // Same email invited to two shelters, accepted at the same moment: the
      // users email index lets one through and the other gets a 409, with
      // its invite left unused.
      const toNorth = await issue(created.shelterId, 'dual@example.test', 'admin');
      const toB = await issue(2, 'dual@example.test', 'staff');
      const dual = await Promise.all([toNorth, toB].map((inv) => request(
        port, 'POST', '/api/auth/accept-invite', { json: acceptBody(inv.token) }
      )));
      const dualStatuses = dual.map((r) => r.status).sort();
      if (JSON.stringify(dualStatuses) !== JSON.stringify([201, 409])) {
        failures.push(`dual-email race -> ${dual.map((r) => `${r.status} ${r.text.slice(0, 80)}`).join(' | ')}`);
      }
      const dualUsers = await admin.query(`SELECT count(*)::int AS n FROM users WHERE lower(email) = 'dual@example.test'`);
      if (dualUsers.rows[0].n !== 1) failures.push(`dual-email users ${dualUsers.rows[0].n}`);
      const dualUsed = await admin.query(
        `SELECT count(*)::int AS n FROM admin_invites WHERE lower(email) = 'dual@example.test' AND used_at IS NOT NULL`
      );
      if (dualUsed.rows[0].n !== 1) failures.push(`dual-email used invites ${dualUsed.rows[0].n} (the loser must be rolled back)`);
      slugChecks.push('invite accept', 'invite race', 'invite dual-email race');
    }

    // SL-LATER-32: volunteer CSV import. Shelter B uploads a file that names
    // shelter A's volunteer. B learns only "has a login", never A's name or
    // shelter; the import links that login to B by membership and leaves the
    // shelter A user row alone. New rows land on B with no usable password.
    {
      const csv = 'name,email,phone\nNew Person,new.b@example.test,07700 900123\nAnn Copy,a.volunteer@example.test,\n';
      const importPreview = await request(port, 'POST', '/api/admin/volunteers/import/preview', {
        raw: Buffer.from(csv), type: 'text/csv', cookie,
      });
      if (importPreview.status !== 200 || importPreview.text.includes(MARKER)) {
        failures.push(`import preview -> ${importPreview.status} ${importPreview.text.slice(0, 180)}`);
      } else {
        const outcomes = JSON.parse(importPreview.text).rows.map((r) => r.outcome).join(',');
        if (outcomes !== 'new,link') failures.push(`import preview outcomes ${outcomes}`);
      }
      const importRun = await request(port, 'POST', '/api/admin/volunteers/import', {
        raw: Buffer.from(csv), type: 'text/csv', cookie,
      });
      if (importRun.status !== 201 || importRun.text.includes(MARKER)) {
        failures.push(`import run -> ${importRun.status} ${importRun.text.slice(0, 180)}`);
      }
      const imported = await admin.query(
        `SELECT shelter_id, role, password FROM users WHERE email = 'new.b@example.test'`
      );
      if (imported.rows.length !== 1 || imported.rows[0].shelter_id !== 2 || imported.rows[0].role !== 'volunteer'
        || imported.rows[0].password !== '!imported:no-password') {
        failures.push(`imported row ${JSON.stringify(imported.rows)}`);
      }
      const linked = await admin.query(
        `SELECT shelter_id, role FROM memberships WHERE user_id = 2 AND shelter_id = 2`
      );
      if (JSON.stringify(linked.rows) !== JSON.stringify([{ shelter_id: 2, role: 'volunteer' }])) {
        failures.push(`import link memberships ${JSON.stringify(linked.rows)}`);
      }
      const importAudit = await admin.query(
        `SELECT shelter_id FROM audit_log WHERE action = 'volunteer.import'`
      );
      if (importAudit.rows.length !== 1 || importAudit.rows[0].shelter_id !== 2) {
        failures.push(`import audit ${JSON.stringify(importAudit.rows)}`);
      }
      const importedLogin = await request(port, 'POST', '/api/auth/login', {
        json: { email: 'new.b@example.test', password: '!imported:no-password' },
      });
      if (importedLogin.status !== 401) failures.push(`imported login with marker -> ${importedLogin.status}`);
      const crossInvite = await request(port, 'POST', '/api/admin/volunteers/invites', {
        json: { user_ids: [2] }, cookie,
      });
      if (crossInvite.status === 200 && !/"sent":0/.test(crossInvite.text)) {
        failures.push(`invite to shelter A volunteer -> ${crossInvite.text.slice(0, 180)}`);
      }
      slugChecks.push('volunteer import preview', 'volunteer import run', 'volunteer import invite');
    }

    const afterCounts = await countsForShelter(admin);
    const afterRow = await snapshot(admin);
    if (JSON.stringify(beforeCounts) !== JSON.stringify(afterCounts)) {
      failures.push(`shelter A row counts changed ${JSON.stringify(beforeCounts)} -> ${JSON.stringify(afterCounts)}`);
    }
    const same = ['animal_name', 'app_status', 'not_checked_in', 'hours_approved', 'volunteer_password', 'reset_token', 'last_name', 'placement_status', 'placement_open', 'incident_body', 'reference_status', 'user_count'];
    for (const key of same) {
      if (String(beforeRow[key]) !== String(afterRow[key])) {
        failures.push(`shelter A ${key} changed from ${beforeRow[key]} to ${afterRow[key]}`);
      }
    }
    if (afterRow.animal_name !== 'MarkerA dog' || afterRow.last_name !== 'MarkerA' || afterRow.user_count !== 2) {
      failures.push(`shelter A snapshot was not the fixture: ${JSON.stringify(afterRow)}`);
    }

    if (failures.length) {
      console.error(`Tenant isolation failed (${failures.length}):`);
      failures.slice(0, 40).forEach((line) => console.error(`  ${line}`));
      if (failures.length > 40) console.error(`  ... ${failures.length - 40} more`);
      process.exitCode = 1;
    } else {
      console.log(`Tenant isolation passed (${cases(feedbackToken).length + 3} requests, ${slugChecks.length} slug checks). Shelter A rows were unchanged.`);
    }
  } finally {
    if (httpServer) {
      await new Promise((resolve) => httpServer.close(() => resolve()));
    }
    if (closePool) {
      try { await closePool(); } catch (error) { console.error(error.message); }
    }
    if (admin) {
      try { await admin.end(); } catch { /* already closed */ }
    }
    if (USE_SERVICE) {
      try { await dropServiceDatabase(); } catch (error) { console.error(error.message); }
    }
    stopCluster();
  }
}

main().catch((error) => {
  console.error(error && error.stack ? error.stack : error);
  process.exitCode = 1;
  stopCluster();
}).finally(() => {
  process.exit(process.exitCode || 0);
});
