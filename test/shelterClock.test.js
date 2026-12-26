'use strict';

// Shift times are the shelter's wall clock; the server runs in UTC. These
// cover British Summer Time, where the two are an hour apart.
process.env.TZ = 'UTC';
process.env.NODE_ENV = 'test';
delete process.env.DEMO_MODE;

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');
const mock = require('./helpers/mockDb');
const { shiftInstant, isCheckInOpen, SHELTER_NOW_SQL } = require('../utils/shelterTime');
const { isWithinCancellationCutoff } = require('../utils/cancellationRules');
const { isUpcoming } = require('../models/Opportunity');
const { isUpcomingShift } = require('../utils/urgentCover');
const kiosk = require('../controllers/kioskController');
const applications = require('../controllers/applicationController');

const iso = (value) => shiftInstant(value).toISOString();
const at = (value) => new Date(value);

test('a shift time means the shelter clock, in summer and winter', () => {
  assert.equal(iso('2027-07-10 09:00:00'), '2027-07-10T08:00:00.000Z');
  assert.equal(iso('2027-01-10 09:00:00'), '2027-01-10T09:00:00.000Z');
  assert.equal(iso('2027-07-10'), '2027-07-09T23:00:00.000Z');
  // The days the clocks change (28 March and 31 October 2027).
  assert.equal(iso('2027-03-28 00:30:00'), '2027-03-28T00:30:00.000Z');
  assert.equal(iso('2027-03-28 09:00:00'), '2027-03-28T08:00:00.000Z');
  assert.equal(iso('2027-10-31 09:00:00'), '2027-10-31T09:00:00.000Z');
});

test('a time with a zone, or a Date, is left alone, and junk is null', () => {
  assert.equal(iso('2027-07-10T09:00:00Z'), '2027-07-10T09:00:00.000Z');
  assert.equal(iso('2027-07-10T09:00:00+02:00'), '2027-07-10T07:00:00.000Z');
  assert.equal(iso(at('2027-07-10T09:00:00Z')), '2027-07-10T09:00:00.000Z');
  for (const bad of [null, '', 'soon', new Date('x')]) assert.equal(shiftInstant(bad), null);
});

test('summer check-in opens an hour before the shift, not when it starts', () => {
  const shift = '2027-07-10 09:00:00';
  for (const open of [applications.isWithinCheckInWindow, kiosk.isWithinCheckInWindow]) {
    assert.equal(open(shift, at('2027-07-10T06:59:00Z')), false, '07:59 at the shelter');
    assert.equal(open(shift, at('2027-07-10T07:00:00Z')), true, '08:00 at the shelter');
    assert.equal(open(shift, at('2027-07-10T22:59:00Z')), true, '23:59 at the shelter');
    assert.equal(open(shift, at('2027-07-10T23:00:00Z')), false, 'the next day');
  }
});

test('a shift just after midnight opens the evening before', () => {
  assert.equal(isCheckInOpen('2027-07-10 00:15:00', at('2027-07-09T22:20:00Z')), true);
  assert.equal(isCheckInOpen('2027-07-10 00:15:00', at('2027-07-09T22:10:00Z')), false);
});

test('the cancellation cutoff and "still to come" use the shelter clock', () => {
  const shift = '2027-07-10 09:00:00';
  assert.equal(isWithinCancellationCutoff(shift, 24, at('2027-07-09T07:59:00Z')), false);
  assert.equal(isWithinCancellationCutoff(shift, 24, at('2027-07-09T08:00:00Z')), true);
  const ended = { start_date: shift, end_date: '2027-07-10 12:00:00' };
  for (const upcoming of [isUpcoming, isUpcomingShift]) {
    assert.equal(upcoming(ended, at('2027-07-10T12:00:00Z')), true, 'an hour of grace');
    assert.equal(upcoming(ended, at('2027-07-10T12:01:00Z')), false);
  }
});

test('the kiosk lists today at the shelter', async () => {
  mock.resetCalls();
  mock.setHandler(async () => [[]]);
  const res = { status() { return this; }, json() { return this; } };
  const { runWithShelter } = require('../utils/shelterContext');
  const { todayIso } = require('../utils/shelterTime');
  await runWithShelter(1, () => kiosk.listTodayShifts({ session: { kioskMode: true } }, res));
  const today = todayIso();
  assert.deepEqual(mock.calls[0].params, [`${today} 00:00:00`, `${today} 23:59:59`]);
});

test('SQL compares shift times with the shelter clock', () => {
  assert.equal(SHELTER_NOW_SQL, "(CURRENT_TIMESTAMP AT TIME ZONE 'Europe/London')");
});

test('the browser reads server stamps as UTC and shift times as written', async () => {
  const file = path.join(__dirname, '../frontend/js/utils/dateFormat.js');
  const { parseStamp, formatStamp } = await import(pathToFileURL(file));
  assert.equal(parseStamp('2027-07-10 08:55:00').toISOString(), '2027-07-10T08:55:00.000Z');
  assert.equal(parseStamp('2027-07-10 08:55:00.123456').toISOString(), '2027-07-10T08:55:00.123Z');
  assert.equal(parseStamp('2027-07-10T08:55:00Z').toISOString(), '2027-07-10T08:55:00.000Z');
  assert.equal(parseStamp('2027-07-10 08:55:00+00').toISOString(), '2027-07-10T08:55:00.000Z');
  assert.equal(parseStamp(''), null);
  process.env.TZ = 'Europe/London';
  assert.equal(formatStamp('2027-07-10 08:55:00', at('2027-07-10T10:00:00Z')), '10 Jul, 09:55');
  process.env.TZ = 'UTC';
});
