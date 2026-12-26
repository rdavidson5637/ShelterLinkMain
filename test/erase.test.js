'use strict';

const test = require('node:test');
const path = require('path');
const { spawnLiveRun } = require('./helpers/liveDb');

test('erase leaves nothing behind, and retention spares people who are still around',
  { timeout: 120000 },
  (t) => spawnLiveRun(t, path.join(__dirname, 'erase.run.js')));
