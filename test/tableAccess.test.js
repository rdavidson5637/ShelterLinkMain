'use strict';

const test = require('node:test');
const path = require('path');
const { spawnLiveRun } = require('./helpers/liveDb');

test('no table can be reached around the app, and the platform owner pages still work',
  { timeout: 120000 },
  (t) => spawnLiveRun(t, path.join(__dirname, 'tableAccess.run.js')));
