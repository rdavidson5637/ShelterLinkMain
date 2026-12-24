'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('a wide table gets a tab stop only when it scrolls and has nothing to focus', async () => {
  const { needsTabStop } = await import('../frontend/js/utils/scrollRegions.js');
  const wide = { scrollWidth: 600, clientWidth: 300, overflowX: 'auto', hasFocusable: false };
  assert.equal(needsTabStop(wide), true);
  assert.equal(needsTabStop({ ...wide, scrollWidth: 300 }), false);
  assert.equal(needsTabStop({ ...wide, overflowX: 'visible' }), false);
  assert.equal(needsTabStop({ ...wide, hasFocusable: true }), false);
});

test('every Approve hours tick box is named after the person and shift', () => {
  assert.match(read('frontend/js/admin/approve-hours.js'), /'aria-label',\s*`Select hours for \$\{fullName\}/);
});

test('the phone table rule does not collapse the calendar', () => {
  assert.match(read('frontend/public/css/custom.css'), /\.fc table \{\s*display: table;/);
});

test('activity notes give Postgres a type for each value', () => {
  const source = read('models/Opportunity.js');
  assert.match(source, /THEN \?::text\s+ELSE CONCAT\(activity_notes, '\\n', \?::text\)/);
});
