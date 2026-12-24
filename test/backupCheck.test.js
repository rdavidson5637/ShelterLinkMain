'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { checkReport, majorVersion } = require('../scripts/backup');

const good = { key: 'a-long-enough-test-key', dumpVersion: 17, serverVersion: 17, dirWritable: true, onRailway: false };
const failed = (report) => report.lines.filter((line) => !line.ok).map((line) => line.text).join(' | ');

test('reads major versions from pg_dump and the server', () => {
  assert.equal(majorVersion('pg_dump (PostgreSQL) 16.4'), 16);
  assert.equal(majorVersion('17.2 (Debian 17.2-1)'), 17);
  assert.equal(majorVersion(''), null);
});

test('ready only when everything is in place', () => {
  assert.equal(checkReport(good).ok, true);
  assert.match(failed(checkReport({ ...good, key: '' })), /BACKUP_ENCRYPTION_KEY is missing/);
  assert.match(failed(checkReport({ ...good, key: 'short' })), /shorter than 16/);
  assert.match(failed(checkReport({ ...good, dumpVersion: 16 })), /older than the database/);
  assert.match(failed(checkReport({ ...good, dumpVersion: null })), /not installed/);
  assert.match(failed(checkReport({ ...good, serverVersion: null, serverError: 'ECONNREFUSED' })), /did not answer: ECONNREFUSED/);
  assert.match(failed(checkReport({ ...good, onRailway: true })), /lost on the next deploy/);
});

test('never prints the key', () => {
  for (const key of ['a-long-enough-test-key', 'short']) {
    assert.ok(!JSON.stringify(checkReport({ ...good, key })).includes(key));
  }
});
