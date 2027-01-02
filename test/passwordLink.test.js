'use strict';

const test = require('node:test');
const path = require('path');
const { spawnLiveRun } = require('./helpers/liveDb');

test('admin password links: who can make one, who for, one use, expiry, audit',
  { timeout: 120000 },
  (t) => spawnLiveRun(t, path.join(__dirname, 'passwordLink.run.js')));
