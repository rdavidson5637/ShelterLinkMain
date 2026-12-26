'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { spawnLiveRun } = require('./helpers/liveDb');
const { validateBody, validateQuery, isRealDate, valueProblems } = require('../middleware/validate');
const { sanitizeInput } = require('../middleware/sanitize');

test('bad input gets a plain answer, and a shift note saves',
  { timeout: 120000 },
  (t) => spawnLiveRun(t, path.join(__dirname, 'badInput.run.js')));

test('a route with no rules stops the app starting', () => {
  assert.throws(() => validateBody(undefined), /needs a schema/);
  assert.throws(() => validateQuery(undefined), /needs a schema/);
});

test('only dates that exist pass', () => {
  for (const good of ['2028-02-29', '2027-03-01 09:00', '2027-03-01T09:00:00', '2027-03-01T09:00:00.000Z', '2027-03-01T09:00+01:00']) {
    assert.equal(isRealDate(good), true, good);
  }
  for (const bad of ['2027-02-29', '2027-13-01', '0000-00-00', '01/03/2027', '2027-03-01 25:00', '2027-03-01x', '99999-01-01']) {
    assert.equal(isRealDate(bad), false, bad);
  }
});

test('ids and dates are checked wherever they sit, and other text is left alone', () => {
  assert.deepEqual(valueProblems({ legs: [{ depart_at: 'soon', from: 'Larne', to: 'Belfast' }], tag_ids: [1, 99999999999] }), {
    'legs.0.depart_at': 'Enter a real date',
    'tag_ids.1': 'Not a valid id',
  });
  assert.deepEqual(valueProblems({ started_at: '1798300000000', end_date: '', animal_id: null, notes: '2027-02-31' }), {});
});

test('text is kept as typed unless it could open a tag', () => {
  const clean = (note) => {
    const req = { body: { note }, query: {}, params: {} };
    sanitizeInput(req, {}, () => {});
    return req.body.note;
  };
  for (const text of ['I <3 dogs', 'under < 5kg & > 2', 'age <= 4', 'Tom & Jo']) assert.equal(clean(text), text);
  assert.equal(clean('a\u0000b'), 'ab');
  for (const text of ['<img src=x onerror=alert(1)>', '<svg/onload=alert(1)>', '<3 <script>alert(1)</script>', 'x<', '</p>', '<!--']) {
    assert.doesNotMatch(clean(text), /<[^>]*on\w+=|<script|<svg|<!--|<$/i);
  }
});
