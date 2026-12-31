'use strict';

const test = require('node:test');
const path = require('path');
const { spawnLiveRun } = require('./helpers/liveDb');

test('hours waiting for approval say when the same shift is already down, on a real Postgres',
  { timeout: 120000 },
  (t) => spawnLiveRun(t, path.join(__dirname, 'doubleHours.run.js')));
