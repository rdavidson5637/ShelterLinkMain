'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  migrationFiles,
  findPendingMigrations,
  logPendingMigrations,
} = require('../utils/pendingMigrations');

function poolWith(filenames) {
  const queries = [];
  return {
    queries,
    async query(sql) {
      queries.push(sql);
      return { rows: filenames.map((filename) => ({ filename })) };
    },
  };
}

function capture() {
  const lines = [];
  const push = (level) => (...args) => lines.push(`${level} ${args.join(' ')}`);
  return { lines, log: push('log'), warn: push('warn'), error: push('error') };
}

test('names the migrations a database is missing, and only reads', async () => {
  const files = migrationFiles();
  const missing = files.at(-1);
  const pool = poolWith(files.slice(0, -1));
  assert.deepEqual(await findPendingMigrations(pool), { recorded: true, pending: [missing] });
  assert.ok(pool.queries.every((sql) => /^SELECT\b/.test(sql)));

  const log = capture();
  await logPendingMigrations(pool, log);
  assert.equal(log.lines.length, 1);
  assert.match(log.lines[0], /^error \[Schema\] 1 migration\(s\) not applied/);
  assert.ok(log.lines[0].includes(missing));
});

test('says so when everything is applied', async () => {
  const log = capture();
  await logPendingMigrations(poolWith(migrationFiles()), log);
  assert.deepEqual(log.lines, ['log [Schema] All migrations applied.']);
});

test('a fresh build with no history is not reported as behind', async () => {
  const pool = { async query() { throw Object.assign(new Error('missing'), { code: '42P01' }); } };
  assert.deepEqual(await findPendingMigrations(pool), { recorded: false, pending: [] });
});

test('a failed check never stops the server starting', async () => {
  const pool = { async query() { throw new Error('permission denied'); } };
  const log = capture();
  await logPendingMigrations(pool, log);
  assert.match(log.lines[0], /^warn \[Schema\] Could not check migrations: permission denied/);
});
