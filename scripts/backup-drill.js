#!/usr/bin/env node
'use strict';

/**
 * Restore drill. Proves the newest off-site backup can be loaded.
 *
 *   npm run backup:drill                       newest backup in the bucket
 *   npm run backup:drill -- backups/file.enc   a file you already have
 *
 * Loads it into a new database on YOUR machine, checks every table has the
 * number of rows the backup holds, then drops that database. It never connects
 * to the live database: DATABASE_URL is ignored, and only a Postgres on this
 * computer is accepted. Set DRILL_DATABASE_URL if yours is not the default.
 */

const fs = require('fs');
const zlib = require('zlib');
const { spawnSync } = require('child_process');
const { Client } = require('pg');
require('dotenv').config({ quiet: true });
const { connectionParts, portableDump, withPgEnv } = require('../utils/backupDump');
const { backupClient, fetchLatest, missingSettings } = require('../utils/backupStore');
const { decryptBuffer } = require('../utils/backupCrypto');

const DEFAULT_URL = 'postgresql://postgres@127.0.0.1:5432/postgres';

function localParts(url) {
  const parts = connectionParts({ DATABASE_URL: url });
  if (!['localhost', '127.0.0.1', '[::1]', '::1'].includes(parts.host)) {
    throw new Error('The drill only runs on a Postgres on this computer. Check DRILL_DATABASE_URL.');
  }
  return parts;
}

/** Rows per table, read from the dump itself. */
async function countRows(sql) {
  const counts = {};
  const reader = portableDump([], counts);
  reader.resume();
  await new Promise((resolve, reject) => {
    reader.on('end', resolve);
    reader.on('error', reject);
    reader.end(sql);
  });
  return counts;
}

async function drill({ gzipped, url = DEFAULT_URL, log = console.log }) {
  const parts = localParts(url);
  const sql = zlib.gunzipSync(gzipped);
  const expected = await countRows(sql);
  const scratch = `shelterlink_drill_${Date.now()}`;
  const connect = async (database) => {
    const client = new Client({ ...parts, port: Number(parts.port), database });
    await client.connect();
    return client;
  };
  const maintenance = await connect(parts.database);
  try {
    await maintenance.query(`CREATE DATABASE ${scratch}`);
    const started = Date.now();
    await withPgEnv({ ...parts, database: scratch }, async (env) => {
      const result = spawnSync('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-f', '-'], {
        env, input: sql, encoding: 'utf8', stdio: ['pipe', 'ignore', 'pipe'],
      });
      // psql stopping early also breaks the pipe, so say what psql said first.
      if (result.status !== 0 && result.stderr) {
        throw new Error(`Restore stopped: ${result.stderr.trim().slice(0, 1000)}`);
      }
      if (result.error) {
        throw result.error.code === 'ENOENT' ? new Error('psql is not installed here') : result.error;
      }
      if (result.status !== 0) throw new Error(`Restore stopped: psql exited with ${result.status}`);
    });
    const seconds = Math.round((Date.now() - started) / 100) / 10;
    const wrong = [];
    const restored = await connect(scratch);
    try {
      for (const [table, rows] of Object.entries(expected)) {
        const { rows: [found] } = await restored.query(
          `SELECT COUNT(*)::int AS n FROM public.${restored.escapeIdentifier(table)}`
        );
        if (found.n !== rows) wrong.push(`${table}: backup has ${rows}, restored ${found.n}`);
      }
    } finally {
      await restored.end();
    }
    if (wrong.length) throw new Error(`Row counts do not match. ${wrong.join('; ')}`);
    const total = Object.values(expected).reduce((sum, n) => sum + n, 0);
    log(`✓ Restored in ${seconds}s. ${Object.keys(expected).length} tables, ${total} rows, all match.`);
    return { seconds, tables: Object.keys(expected).length, rows: total };
  } finally {
    await maintenance.query(`DROP DATABASE IF EXISTS ${scratch} WITH (FORCE)`).catch((error) => {
      console.error(`✗ Could not drop ${scratch}. It holds real data, so drop it by hand: ${error.message}`);
    });
    await maintenance.end();
  }
}

async function main() {
  const key = process.env.BACKUP_ENCRYPTION_KEY;
  const file = process.argv[2];
  let gzipped;
  if (file) {
    gzipped = decryptBuffer(fs.readFileSync(file), key);
    console.log(`Backup: ${file}`);
  } else {
    const missing = missingSettings();
    if (missing.length) throw new Error(`Set these first: ${missing.join(', ')}`);
    const found = await fetchLatest({ client: backupClient(), key });
    gzipped = found.gzipped;
    console.log(`Backup: ${found.latest.key}, taken ${found.latest.taken_at}`);
  }
  await drill({ gzipped, url: process.env.DRILL_DATABASE_URL || DEFAULT_URL });
  console.log('Write the date in docs/BACKUP-RESTORE.md.');
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`✗ ${error.message}`);
    process.exit(1);
  });
}

module.exports = { drill, localParts };
