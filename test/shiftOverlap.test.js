'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const mock = require('./helpers/mockDb');
const { spawnLiveRun } = require('./helpers/liveDb');
const { overlapWarning } = require('../utils/shiftOverlap');

test('overlapping shifts warn on sign-up, accept, cover and waitlist claim; clean ones pass',
  { timeout: 120000 },
  (t) => spawnLiveRun(t, path.join(__dirname, 'shiftOverlap.run.js')));

test('a failed overlap check never stops a booking', async () => {
  mock.setOverlapHandler(async () => { throw new Error('database blip'); });
  assert.equal(await overlapWarning({ userId: 2, opportunityId: 1 }), null);
});

test('a confirmed request skips the check', async () => {
  mock.resetCalls();
  assert.equal(await overlapWarning({ userId: 2, opportunityId: 1, confirmed: true }), null);
  assert.equal(mock.calls.length, 0);
});
