'use strict';

const { recordJobRun } = require('../utils/jobLog');
const { connectionParts, dumpGzip } = require('../utils/backupDump');
const { backupClient, missingSettings, storeBackup } = require('../utils/backupStore');

const JOB_NAME = 'offsiteBackup';

/**
 * Nightly: dump the database, encrypt it and put it in the backup bucket.
 * Does nothing until the bucket and the key are set. A failure is logged as an
 * error every night until it is fixed.
 */
async function runOffsiteBackup({ env = process.env, client, dump = dumpGzip, now = new Date() } = {}) {
  const missing = missingSettings(env);
  if (missing.length) {
    const detail = `skipped: ${missing.join(', ')} not set`;
    console.warn(`[Job:${JOB_NAME}] ${detail}`);
    await recordJobRun(JOB_NAME, 'ok', detail);
    return detail;
  }
  try {
    const latest = await storeBackup(await dump(connectionParts(env)), {
      client: client || backupClient(env),
      key: env.BACKUP_ENCRYPTION_KEY,
      now,
    });
    const rows = Object.values(latest.tables).reduce((sum, n) => sum + n, 0);
    const detail = `stored ${latest.key}, ${latest.bytes} bytes, ${rows} rows in ${Object.keys(latest.tables).length} tables`;
    console.log(`[Job:${JOB_NAME}] ${detail}`);
    await recordJobRun(JOB_NAME, 'ok', detail);
    return detail;
  } catch (error) {
    // The database may be what is broken, so do not let this hide the cause.
    await recordJobRun(JOB_NAME, 'error', error.message).catch(() => {});
    throw error;
  }
}

module.exports = { runOffsiteBackup };
