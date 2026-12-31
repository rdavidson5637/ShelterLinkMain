'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { spawnLiveRun } = require('./helpers/liveDb');
const { hasFinished } = require('../models/Opportunity');

test('a finished shift cannot be booked, and volunteers are sent recent shifts and their own',
  { timeout: 120000 },
  (t) => spawnLiveRun(t, path.join(__dirname, 'finishedShifts.run.js')));

test('a shift is over at its end time, or at the end of the day when it has none', () => {
  const now = new Date('2027-07-10T11:00:00Z'); // 12:00 at the shelter
  assert.equal(hasFinished({ start_date: '2027-07-10 09:00:00', end_date: '2027-07-10 12:00:00' }, now), true);
  assert.equal(hasFinished({ start_date: '2027-07-10 09:00:00', end_date: '2027-07-10 12:01:00' }, now), false);
  assert.equal(hasFinished({ start_date: '2027-07-10 09:00:00', end_date: null }, now), false);
  assert.equal(hasFinished({ start_date: '2027-07-09 09:00:00' }, now), true);
  assert.equal(hasFinished({}, now), false);
  assert.equal(hasFinished(null, now), false);
});
