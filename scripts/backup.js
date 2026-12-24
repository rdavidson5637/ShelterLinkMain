#!/usr/bin/env node
/**
 * ShelterLink — encrypted Postgres backup
 * ---------------------------------------------------------------------------
 * Dumps DATABASE_URL (or DB_* local settings) to
 * backups/shelterlink-YYYY-MM-DD.sql.gz.enc and deletes dumps older than 14 days.
 *
 * The file is gzipped, then encrypted with AES-256-GCM. The key comes from
 * BACKUP_ENCRYPTION_KEY. This script refuses to write a plaintext dump.
 *
 * Usage:
 *   BACKUP_ENCRYPTION_KEY='long random secret' npm run backup
 *
 * Check without backing up (reads versions only, writes no dump):
 *   npm run backup -- --check
 *
 * Cron on the host (example, 02:30 daily):
 *   30 2 * * * cd /app && npm run backup
 *
 * Restore steps: docs/BACKUP-RESTORE.md
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const os = require('os');
const { spawn, spawnSync } = require('child_process');
const { Writable } = require('stream');
const { pipeline } = require('stream/promises');
require('dotenv').config();
const { encryptBuffer } = require('../utils/backupCrypto');

const MAX_AGE_DAYS = 14;
const BACKUP_DIR = path.join(__dirname, '..', 'backups');
const DUMP_NAME = /^shelterlink-\d{4}-\d{2}-\d{2}(-\d{6})?\.sql\.gz(\.enc)?$/;

function connectionParts() {
  if (process.env.DATABASE_URL) {
    const url = new URL(process.env.DATABASE_URL);
    return {
      host: url.hostname,
      port: url.port || '5432',
      user: decodeURIComponent(url.username || ''),
      password: decodeURIComponent(url.password || ''),
      database: decodeURIComponent(url.pathname.replace(/^\//, '')),
    };
  }
  return {
    host: process.env.DB_HOST || 'localhost',
    port: String(process.env.DB_PORT || '5432'),
    user: process.env.DB_USER || 'postgres',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'shelterlink',
  };
}

function pgpassLine(parts) {
  const escape = (value) => String(value).replace(/\\/g, '\\\\').replace(/:/g, '\\:');
  return [parts.host, parts.port, '*', parts.user, parts.password].map(escape).join(':');
}

function pruneOld(dir) {
  const cutoff = Date.now() - MAX_AGE_DAYS * 24 * 60 * 60 * 1000;
  for (const name of fs.readdirSync(dir)) {
    if (!DUMP_NAME.test(name)) continue;
    const full = path.join(dir, name);
    const stat = fs.statSync(full);
    if (stat.mtimeMs < cutoff) {
      fs.unlinkSync(full);
      console.log(`  pruned ${name}`);
    }
  }
}

async function dumpGzip(parts) {
  const passfile = path.join(os.tmpdir(), `sl-pgpass-${process.pid}-${Date.now()}`);
  fs.writeFileSync(passfile, `${pgpassLine(parts)}\n`, { mode: 0o600 });
  const env = {
    ...process.env,
    PGHOST: parts.host,
    PGPORT: String(parts.port),
    PGUSER: parts.user,
    PGDATABASE: parts.database,
    PGPASSFILE: passfile,
  };
  delete env.PGPASSWORD;
  const child = spawn('pg_dump', [], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env,
  });
  const chunks = [];
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString();
  });
  const sink = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(chunk);
      callback();
    },
  });
  try {
    try {
      await pipeline(child.stdout, zlib.createGzip(), sink);
    } catch (error) {
      throw new Error(stderr.trim() || error.message);
    }
    const code = await new Promise((resolve) => {
      if (child.exitCode != null) return resolve(child.exitCode);
      child.on('close', resolve);
    });
    if (code !== 0) {
      throw new Error(`pg_dump exited with ${code}${stderr.trim() ? `: ${stderr.trim()}` : ''}`);
    }
    return Buffer.concat(chunks);
  } finally {
    try {
      fs.unlinkSync(passfile);
    } catch (_) {
      // already gone
    }
  }
}

/** Major version from "pg_dump (PostgreSQL) 16.4" or "17.2 (Debian ...)". */
function majorVersion(text) {
  const match = String(text || '').match(/(\d+)(?:\.\d+)?/);
  return match ? Number(match[1]) : null;
}

/**
 * Turn what we found into lines to print. Pure, so it can be tested.
 * Never prints the key, the password or the connection string.
 */
function checkReport({ key, dumpVersion, serverVersion, serverError, dirWritable, onRailway }) {
  const lines = [];
  const add = (ok, text) => lines.push({ ok, text });
  const keyOk = String(key || '').length >= 16;
  add(keyOk, keyOk
    ? 'BACKUP_ENCRYPTION_KEY is set'
    : 'BACKUP_ENCRYPTION_KEY is missing or shorter than 16 characters. No backup can be taken until it is set');
  add(dumpVersion != null, dumpVersion != null ? `pg_dump ${dumpVersion} found` : 'pg_dump is not installed here');
  add(serverVersion != null, serverVersion != null
    ? `Database answers, Postgres ${serverVersion}`
    : `Database did not answer: ${serverError || 'unknown error'}`);
  if (dumpVersion != null && serverVersion != null && dumpVersion < serverVersion) {
    add(false, `pg_dump ${dumpVersion} is older than the database (${serverVersion}) and will refuse to dump it`);
  }
  add(dirWritable, dirWritable ? 'backups/ can be written to' : 'backups/ cannot be written to');
  if (onRailway) {
    add(false, 'This is Railway: files written here are lost on the next deploy. Run the backup somewhere else, or copy the file off straight away');
  }
  return { ok: lines.every((line) => line.ok), lines };
}

async function check() {
  const { Client } = require('pg');
  const dump = spawnSync('pg_dump', ['--version'], { encoding: 'utf8' });
  const parts = connectionParts();
  const local = ['localhost', '127.0.0.1', '::1'].includes(parts.host);
  const client = new Client({
    ...parts,
    port: Number(parts.port),
    ssl: local ? false : { rejectUnauthorized: false },
    connectionTimeoutMillis: 10000,
  });
  let serverVersion = null;
  let serverError = '';
  try {
    await client.connect();
    serverVersion = majorVersion((await client.query('SHOW server_version')).rows[0].server_version);
  } catch (error) {
    serverError = error.code || error.message;
  } finally {
    await client.end().catch(() => {});
  }
  let dirWritable = true;
  try {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    fs.accessSync(BACKUP_DIR, fs.constants.W_OK);
  } catch (_) {
    dirWritable = false;
  }
  const report = checkReport({
    key: process.env.BACKUP_ENCRYPTION_KEY,
    dumpVersion: dump.status === 0 ? majorVersion(dump.stdout) : null,
    serverVersion,
    serverError,
    dirWritable,
    onRailway: Boolean(process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_ENVIRONMENT_NAME),
  });
  console.log('ShelterLink backup check. No backup is taken.');
  report.lines.forEach((line) => console.log(`${line.ok ? '✓' : '✗'} ${line.text}`));
  console.log(report.ok ? 'Ready to back up.' : 'Not ready. Fix the lines marked ✗.');
  process.exitCode = report.ok ? 0 : 1;
}

async function run() {
  const passphrase = process.env.BACKUP_ENCRYPTION_KEY;
  if (!passphrase || String(passphrase).length < 16) {
    console.error('✗ BACKUP_ENCRYPTION_KEY is missing or shorter than 16 characters.');
    console.error('  Refusing to write an unencrypted backup. Set the key, then re-run.');
    process.exit(1);
  }

  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const stamp = new Date().toISOString().slice(0, 10);
  const outFile = path.join(BACKUP_DIR, `shelterlink-${stamp}.sql.gz.enc`);
  const parts = connectionParts();

  console.log(`ShelterLink backup → ${outFile}`);

  let gzipped;
  try {
    gzipped = await dumpGzip(parts);
  } catch (err) {
    console.error('✗ Backup failed:', err.message);
    process.exit(1);
  }

  if (!gzipped.length) {
    console.error('✗ pg_dump produced an empty file');
    process.exit(1);
  }

  fs.writeFileSync(outFile, encryptBuffer(gzipped, passphrase));
  pruneOld(BACKUP_DIR);
  console.log('✓ Encrypted backup complete.');
}

if (require.main === module) {
  if (process.argv.includes('--check')) check();
  else run();
}

module.exports = { majorVersion, checkReport };
