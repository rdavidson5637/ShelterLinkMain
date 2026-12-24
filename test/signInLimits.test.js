'use strict';

const test = require('node:test');
const path = require('path');
const { spawnLiveRun } = require('./helpers/liveDb');

test('sign-in and limits: shared wifi, 25 dashboard loads, wrong password, signed out, volunteer on staff endpoint, logout, expiry',
  { timeout: 180000 },
  (t) => spawnLiveRun(t, path.join(__dirname, 'signInLimits.run.js')));
