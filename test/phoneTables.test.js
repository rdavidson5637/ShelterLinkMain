'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const PAGES = path.join(__dirname, '..', 'frontend', 'pages', 'admin');
const count = (html, name) => (html.match(new RegExp(`class="[^"]*\\b${name}\\b`, 'g')) || []).length;

test('a table hidden on phones always has a card list to replace it', () => {
  for (const file of fs.readdirSync(PAGES).filter((name) => name.endsWith('.html'))) {
    const html = fs.readFileSync(path.join(PAGES, file), 'utf8');
    assert.ok(
      count(html, 'directory-cards') >= count(html, 'directory-table'),
      `${file} hides a table on phones with nothing in its place`
    );
  }
});

test('the shift list and shift patterns stay visible on phones', () => {
  for (const file of ['opportunities.html', 'shift-patterns.html']) {
    const html = fs.readFileSync(path.join(PAGES, file), 'utf8');
    assert.equal(count(html, 'directory-table'), 0, file);
    assert.ok(count(html, 'stacked-table') > 0, file);
  }
});
