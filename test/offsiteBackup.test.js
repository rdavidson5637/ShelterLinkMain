'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const zlib = require('zlib');
require('./helpers/mockDb');
const { spawnLiveRun } = require('./helpers/liveDb');
const { fetchLatest, missingSettings, slotsFor, storeBackup } = require('../utils/backupStore');
const { portableDump } = require('../utils/backupDump');
const { runOffsiteBackup } = require('../jobs/offsiteBackup');
const { localParts } = require('../scripts/backup-drill');

const KEY = 'offsite-test-key-not-real';
const ENV = {
  DATABASE_URL: 'postgresql://postgres@127.0.0.1:5432/none',
  BACKUP_STORAGE_ENDPOINT: 'https://storage.example.test',
  BACKUP_STORAGE_BUCKET: 'backups',
  BACKUP_STORAGE_ACCESS_KEY_ID: 'id',
  BACKUP_STORAGE_SECRET_ACCESS_KEY: 'not-real',
  BACKUP_ENCRYPTION_KEY: KEY,
};
const dumped = () => ({ gzipped: zlib.gzipSync('volunteer phone 07700 900111'), tables: { users: 3 } });

function fakeBucket() {
  const objects = new Map();
  return {
    objects,
    put: async (key, body) => { objects.set(key, Buffer.from(body)); },
    get: async (key) => objects.get(key) || null,
  };
}

test('a backup taken from the database restores with every row, on a real Postgres',
  { timeout: 120000 },
  (t) => spawnLiveRun(t, path.join(__dirname, 'offsiteBackup.run.js')));

test('changes only the lines that stop a restore, and never a row', async () => {
  const counts = {};
  const filter = portableDump(["o'dd"], counts);
  const out = [];
  filter.on('data', (chunk) => out.push(chunk));
  const rows = 'COPY public.notes (id, body) FROM stdin;\nSET transaction_timeout = 0;\nCREATE SCHEMA public;\n\\.\n';
  // One byte at a time: a line can be split across chunks anywhere.
  for (const byte of Buffer.from(`SET transaction_timeout = 0;\nCREATE SCHEMA public;\n${rows}ALTER DEFAULT PRIVILEGES FOR ROLE x;\nend`)) {
    filter.write(Buffer.from([byte]));
  }
  await new Promise((resolve) => { filter.on('end', resolve); filter.end(); });
  const [prelude, ...rest] = Buffer.concat(out).toString().split('\n');
  assert.match(prelude, /CREATE ROLE %I NOLOGIN', 'o''dd'/);
  assert.equal(rest.join('\n'), `CREATE SCHEMA IF NOT EXISTS public;\n${rows}end`);
  assert.deepEqual(counts, { notes: 2 });
});

test('off until every setting is there, and says which is missing', async () => {
  assert.deepEqual(missingSettings(ENV), []);
  assert.deepEqual(missingSettings({ ...ENV, BACKUP_ENCRYPTION_KEY: 'short' }), ['BACKUP_ENCRYPTION_KEY']);
  let dumps = 0;
  const detail = await runOffsiteBackup({
    env: { ...ENV, BACKUP_STORAGE_BUCKET: ' ' }, dump: async () => { dumps += 1; return dumped(); },
  });
  assert.match(detail, /^skipped: BACKUP_STORAGE_BUCKET not set$/);
  assert.equal(dumps, 0);
});

test('stores an encrypted copy that reads back, and never the plain text', async () => {
  const client = fakeBucket();
  await runOffsiteBackup({ env: ENV, client, dump: async () => dumped(), now: new Date('2027-01-06T02:40:00Z') });
  assert.deepEqual([...client.objects.keys()].sort(),
    ['shelterlink-backups/daily-wed.sql.gz.enc', 'shelterlink-backups/latest.json']);
  for (const body of client.objects.values()) {
    assert.ok(!body.includes('07700'));
    assert.ok(!body.includes(KEY));
  }
  const { gzipped } = await fetchLatest({ client, key: KEY });
  assert.equal(zlib.gunzipSync(gzipped).toString(), 'volunteer phone 07700 900111');
});

test('a failed or damaged upload is a failure, and the last good backup stays the latest', async () => {
  const client = fakeBucket();
  await storeBackup(dumped(), { client, key: KEY, now: new Date('2027-01-05T02:40:00Z') });
  const before = client.objects.get('shelterlink-backups/latest.json').toString();
  const damaged = { ...client, put: async (key, body) => client.put(key, Buffer.from(body).subarray(0, 40)) };
  await assert.rejects(
    runOffsiteBackup({ env: ENV, client: damaged, dump: async () => dumped(), now: new Date('2027-01-06T02:40:00Z') }),
    /does not match/
  );
  await assert.rejects(
    runOffsiteBackup({ env: ENV, client, dump: async () => { throw new Error('pg_dump exited with 1'); } }),
    /pg_dump exited/
  );
  assert.equal(client.objects.get('shelterlink-backups/latest.json').toString(), before);
});

test('keeps seven days and five weeks, and replaces the oldest', () => {
  const used = new Map();
  for (let i = 0; i < 400; i += 1) {
    const day = new Date(Date.UTC(2027, 0, 1 + i)).toISOString().slice(0, 10);
    for (const slot of slotsFor(day)) used.set(slot, day);
  }
  assert.equal(used.size, 12);
  const oldest = [...used.values()].sort()[0];
  const last = Date.UTC(2027, 0, 400);
  assert.ok((last - Date.parse(oldest)) / 86400000 <= 35, oldest);
});

test('the drill refuses a database that is not on this computer', () => {
  assert.throws(() => localParts('postgresql://postgres:x@aws-0-eu-west-1.pooler.supabase.com:5432/postgres'), /only runs on/);
  assert.equal(localParts('postgresql://postgres@127.0.0.1:5432/postgres').host, '127.0.0.1');
});
