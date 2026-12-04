'use strict';

// SL-NEXT-15: Landing page shelter photo status (permission-only, credited)
// and 3-step "Try it in 5 minutes" guide matching the real demo flow.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..');
const INDEX_HTML = path.join(ROOT, 'frontend/index.html');
const BRAND_JS = path.join(ROOT, 'frontend/js/brand.js');
const CUSTOM_CSS = path.join(ROOT, 'frontend/public/css/custom.css');
const MODEL_PATH = path.join(ROOT, 'frontend/js/utils/landingPageModel.js');

const { DEMO_PHOTO_PLACEHOLDER } = require('../utils/demoMode');

async function loadModel() {
  return import(pathToFileURL(MODEL_PATH).href);
}

const BANNED_COPY = [
  /\bseamless\b/i,
  /\belevate\b/i,
  /\bunlock\b/i,
  /\bpassionate\b/i,
  /\bjourney\b/i,
  /\bcrafting experiences\b/i,
  /\bleverage\b/i,
  /\bsynergy\b/i,
  /\bwe take pride\b/i,
  /\blook no further\b/i,
  /\bsecond to none\b/i,
  /\bwelcome to\b/i,
  /\u2014/, // em dash banned by DESIGN-BRIEF.md
];

test('landing page removes "Shelter photo to come" and empty placeholder box', () => {
  const html = fs.readFileSync(INDEX_HTML, 'utf8');
  const css = fs.readFileSync(CUSTOM_CSS, 'utf8');

  assert.doesNotMatch(html, /Shelter photo to come/i);
  assert.doesNotMatch(html, /hero-media-placeholder/);
  assert.doesNotMatch(html, /role="img"\s+aria-label="Shelter photograph placeholder"/);
  assert.match(html, /id="heroPhotoRegion"/);
  assert.match(html, /id="heroPhotoNote"/);
  assert.match(html, /written permission/i);
  assert.match(html, /Q1 2027/);
  assert.match(html, /No stock photos/i);

  // .hero-media must NOT be a giant empty 4:3 placeholder box by default
  const mediaRule = css.match(/\.hero-media\s*\{([^}]*)\}/);
  assert.ok(mediaRule, '.hero-media rule present');
  assert.match(mediaRule[1], /max-width:\s*100%/);
  assert.doesNotMatch(mediaRule[1], /aspect-ratio:\s*4\s*\/\s*3/);
  assert.doesNotMatch(mediaRule[1], /min-height:\s*14rem/);

  // Real photo state still frames at 4:3 with credit caption
  assert.match(css, /\.hero-media-img\s*\{[^}]*aspect-ratio:\s*4\s*\/\s*3/s);
  assert.match(css, /\.hero-media-credit\s*\{/);
  assert.match(css, /\.try-guide-action\s+\.text-link\s*\{[^}]*min-height:\s*44px/s);
});

test('landing page includes the 3-step "Try it in 5 minutes" guide with plain copy', () => {
  const html = fs.readFileSync(INDEX_HTML, 'utf8');
  const section = html.match(/<section id="tryInFive"[\s\S]*?<\/section>/);
  assert.ok(section, '#tryInFive section present');

  const block = section[0];
  assert.match(block, /<h2 id="tryInFiveHeading">Try it in 5 minutes<\/h2>/);

  const steps = [...block.matchAll(/<li\b[^>]*data-try-step="([^"]+)"[\s\S]*?<\/li>/g)];
  assert.equal(steps.length, 3, 'guide has exactly 3 steps');
  assert.deepEqual(
    steps.map((m) => m[1]),
    ['cover', 'claim', 'checkin']
  );

  assert.match(steps[0][0], /See today's cover/);
  assert.match(steps[0][0], /Today/);
  assert.match(steps[0][0], /Week sheet/);
  assert.match(steps[1][0], /Claim a shift/);
  assert.match(steps[1][0], /My shifts/);
  assert.match(steps[1][0], /Claim/);
  assert.match(steps[2][0], /Check in/);
  assert.match(steps[2][0], /Your next shift/);
  assert.match(block, /href="\/login\.html"/);

  for (const pattern of BANNED_COPY) {
    assert.doesNotMatch(block, pattern, `banned copy matched: ${pattern}`);
  }

  // Try it in 5 minutes appears right after hero, before How a shift works
  const heroEnd = html.indexOf('</section>');
  const tryIdx = html.indexOf('id="tryInFive"');
  const howIdx = html.indexOf('<h2>How a shift works</h2>');
  assert.ok(tryIdx > heroEnd && tryIdx < howIdx, 'Try it in 5 minutes sits between hero and How a shift works');
});

test('resolveHeroPhotoState only renders a photo when permitted, credited, and local', async () => {
  const { resolveHeroPhotoState, isSafeLocalImageUrl } = await loadModel();

  assert.equal(isSafeLocalImageUrl('/public/images/assisi-kennels.jpg'), true);
  assert.equal(isSafeLocalImageUrl('/api/public/brand/photo?shelter=assisi'), true);
  assert.equal(isSafeLocalImageUrl('https://images.unsplash.com/photo-123.jpg'), false);
  assert.equal(isSafeLocalImageUrl('/public/images/../secrets.jpg'), false);
  assert.equal(isSafeLocalImageUrl('javascript:alert(1)'), false);

  // Permitted + credited local photo -> renders photo mode
  const permitted = resolveHeroPhotoState({
    name: 'Assisi Animal Sanctuary',
    heroPhoto: {
      permissionGranted: true,
      src: '/public/images/assisi-grounds.jpg',
      alt: 'Volunteers walking dogs across the morning paddock',
      credit: 'Assisi Animal Sanctuary (used with written permission)',
    },
  });
  assert.equal(permitted.mode, 'photo');
  assert.equal(permitted.src, '/public/images/assisi-grounds.jpg');
  assert.equal(permitted.credit, 'Assisi Animal Sanctuary (used with written permission)');

  // Missing permission -> refuses photo and falls back to note
  const noPermission = resolveHeroPhotoState({
    name: 'Assisi Animal Sanctuary',
    heroPhoto: {
      permissionGranted: false,
      src: '/public/images/assisi-grounds.jpg',
      alt: 'Dogs',
      credit: 'Assisi',
    },
  });
  assert.equal(noPermission.mode, 'note');
  assert.match(noPermission.body, /Assisi Animal Sanctuary/);
  assert.match(noPermission.body, /Q1 2027/);

  // Missing credit -> refuses photo
  const noCredit = resolveHeroPhotoState({
    name: 'Assisi Animal Sanctuary',
    heroPhoto: {
      permissionGranted: true,
      src: '/public/images/assisi-grounds.jpg',
      alt: 'Dogs',
      credit: '',
    },
  });
  assert.equal(noCredit.mode, 'note');

  // External stock URL -> refuses photo
  const stockUrl = resolveHeroPhotoState({
    name: 'Assisi Animal Sanctuary',
    heroPhoto: {
      permissionGranted: true,
      src: 'https://images.unsplash.com/photo-dog.jpg',
      alt: 'Stock dog',
      credit: 'Unsplash',
    },
  });
  assert.equal(stockUrl.mode, 'note');

  // Demo mode note names partner sanctuary and Q1 2027, no placeholder box copy
  const demoNote = resolveHeroPhotoState({
    name: 'Crosskennan Demo Shelter',
    demoMode: true,
    demoPhotoPlaceholder: DEMO_PHOTO_PLACEHOLDER,
  });
  assert.equal(demoNote.mode, 'note');
  assert.equal(demoNote.permissionStatus, 'pending_written_permission');
  assert.doesNotMatch(demoNote.heading, /placeholder/i);
  assert.doesNotMatch(demoNote.body, /replace this box/i);
  assert.match(demoNote.body, /partner sanctuary/i);
  assert.match(demoNote.body, /Q1 2027/);
  assert.match(demoNote.body, /no stock photos/i);
});

test('buildTryInFiveGuide matches live and Crosskennan demo flows without banned copy', async () => {
  const { buildTryInFiveGuide } = await loadModel();

  const live = buildTryInFiveGuide({ name: 'Assisi Animal Sanctuary', demoMode: false });
  assert.equal(live.heading, 'Try it in 5 minutes');
  assert.equal(live.steps.length, 3);
  assert.deepEqual(live.steps.map((s) => s.title), [
    "See today's cover",
    'Claim a shift',
    'Check in',
  ]);
  assert.doesNotMatch(JSON.stringify(live), /Log in as demo manager/);
  assert.equal(live.ctaHref, '/login.html');

  const demo = buildTryInFiveGuide({ name: 'Crosskennan Demo Shelter', demoMode: true });
  assert.equal(demo.heading, 'Try it in 5 minutes');
  assert.equal(demo.steps.length, 3);
  assert.match(demo.intro, /Crosskennan Demo Shelter/);
  assert.match(demo.steps[0].body, /Log in as demo manager/);
  assert.match(demo.steps[0].body, /Week sheet/);
  assert.match(demo.steps[1].body, /Log in as demo volunteer/);
  assert.match(demo.steps[1].body, /Morning Dog Walking/);
  assert.match(demo.steps[2].body, /Check in/);
  assert.match(demo.steps[2].body, /DWK42A/);
  assert.equal(demo.ctaLabel, 'Open demo logins');
  assert.equal(demo.ctaHref, '/login.html');

  for (const payload of [JSON.stringify(live), JSON.stringify(demo)]) {
    for (const pattern of BANNED_COPY) {
      assert.doesNotMatch(payload, pattern, `banned copy in guide: ${pattern}`);
    }
  }
});

test('brand.js wires resolveHeroPhotoState and buildTryInFiveGuide safely without innerHTML', () => {
  const src = fs.readFileSync(BRAND_JS, 'utf8');
  assert.match(src, /resolveHeroPhotoState/);
  assert.match(src, /buildTryInFiveGuide/);
  assert.match(src, /hero-media-figure/);
  assert.match(src, /hero-media-credit/);
  assert.doesNotMatch(src, /innerHTML/);
});
