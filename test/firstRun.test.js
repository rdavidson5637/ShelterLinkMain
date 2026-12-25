'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('a new volunteer is told their account is ready and what to do next', () => {
  assert.match(read('frontend/js/register.js'), /\/login\.html\?registered=1/);
  assert.match(read('frontend/js/login.js'), /get\('registered'\) === '1'[\s\S]*fill in your profile/);
});

test('search stays in view on a phone and the other filters fold away', () => {
  const html = read('frontend/pages/volunteer/browse-shifts.html');
  const fold = html.slice(html.indexOf('id="moreFilters"'), html.indexOf('</details>'));
  assert.ok(html.indexOf('id="filter_search"') < html.indexOf('id="moreFilters"'));
  for (const id of ['filter_from', 'filter_to', 'filter_hours', 'filter_tag', 'filter_show_ineligible']) {
    assert.ok(fold.includes(`id="${id}"`), id);
  }
});
