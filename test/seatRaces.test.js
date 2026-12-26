'use strict';

const test = require('node:test');
const path = require('path');
const { spawnLiveRun } = require('./helpers/liveDb');

test('two people acting at the same moment cannot overfill a shift or double up',
  { timeout: 120000 },
  (t) => spawnLiveRun(t, path.join(__dirname, 'seatRaces.run.js')));
