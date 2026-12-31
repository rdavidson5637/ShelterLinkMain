'use strict';

/**
 * Off-site backups in an S3-compatible bucket.
 *
 * Its own BACKUP_STORAGE_* settings, not OBJECT_STORAGE_*: setting those moves
 * volunteers' uploads, and backups should not share a bucket or key with them.
 *
 * Names are reused, so old copies are replaced and nothing has to be deleted:
 * one per weekday and five weekly ones from Sundays. The oldest copy is about
 * five weeks old, which is also how long an erased volunteer can remain in one.
 */

const { createHash } = require('crypto');
const { createS3Client } = require('./objectStorage/s3');
const { encryptBuffer, decryptBuffer } = require('./backupCrypto');
const { todayIso } = require('./shelterTime');

const REQUIRED = [
  'BACKUP_STORAGE_ENDPOINT',
  'BACKUP_STORAGE_BUCKET',
  'BACKUP_STORAGE_ACCESS_KEY_ID',
  'BACKUP_STORAGE_SECRET_ACCESS_KEY',
];
const PREFIX = 'shelterlink-backups';
const LATEST = `${PREFIX}/latest.json`;
const DAY_MS = 24 * 60 * 60 * 1000;

const setting = (env, name) => String(env[name] || '').trim();

/** Names of settings still missing. Empty means backups will run. */
function missingSettings(env = process.env) {
  const missing = REQUIRED.filter((name) => !setting(env, name));
  if (setting(env, 'BACKUP_ENCRYPTION_KEY').length < 16) missing.push('BACKUP_ENCRYPTION_KEY');
  return missing;
}

function backupClient(env = process.env) {
  return createS3Client({
    endpoint: setting(env, 'BACKUP_STORAGE_ENDPOINT'),
    bucket: setting(env, 'BACKUP_STORAGE_BUCKET'),
    accessKeyId: setting(env, 'BACKUP_STORAGE_ACCESS_KEY_ID'),
    secretAccessKey: setting(env, 'BACKUP_STORAGE_SECRET_ACCESS_KEY'),
    region: setting(env, 'BACKUP_STORAGE_REGION') || 'auto',
    forcePathStyle: setting(env, 'BACKUP_STORAGE_FORCE_PATH_STYLE').toLowerCase() !== 'false',
  });
}

/** Where a backup taken on this day goes. Sundays fill a weekly slot as well. */
function slotsFor(isoDay) {
  const days = Math.floor(Date.parse(`${isoDay}T00:00:00Z`) / DAY_MS);
  const weekday = new Date(days * DAY_MS).getUTCDay();
  const names = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  const slots = [`${PREFIX}/daily-${names[weekday]}.sql.gz.enc`];
  if (weekday === 0) {
    const week = Math.floor((days + 4) / 7); // counts Sundays, 1 January 1970 was a Thursday
    slots.push(`${PREFIX}/weekly-${(week % 5) + 1}.sql.gz.enc`);
  }
  return slots;
}

const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');

/** Encrypt, upload, read it back, then point latest.json at it. */
async function storeBackup({ gzipped, tables }, { client, key, now = new Date() }) {
  const encrypted = encryptBuffer(gzipped, key);
  const day = todayIso(now);
  const slots = slotsFor(day);
  for (const slot of slots) {
    await client.put(slot, encrypted, 'application/octet-stream');
  }
  const digest = sha256(encrypted);
  const back = await client.get(slots[0]);
  if (!back || sha256(back) !== digest) throw new Error('The stored backup does not match what was sent');
  if (!decryptBuffer(back, key).equals(gzipped)) throw new Error('The stored backup does not decrypt');
  const latest = { key: slots[0], taken_at: now.toISOString(), bytes: encrypted.length, sha256: digest, tables };
  await client.put(LATEST, Buffer.from(JSON.stringify(latest)), 'application/json');
  return latest;
}

/** The newest backup, checked and decrypted. */
async function fetchLatest({ client, key }) {
  const raw = await client.get(LATEST);
  if (!raw) throw new Error('No backup has been stored yet');
  const latest = JSON.parse(raw.toString('utf8'));
  const encrypted = await client.get(latest.key);
  if (!encrypted) throw new Error('latest.json points at a backup that is not there');
  if (sha256(encrypted) !== latest.sha256) throw new Error('The stored backup has changed since it was taken');
  return { latest, encrypted, gzipped: decryptBuffer(encrypted, key) };
}

module.exports = { REQUIRED, backupClient, fetchLatest, missingSettings, slotsFor, storeBackup };
