'use strict';

// SL-NEXT-18: four-item staff navigation and empty states that name the next
// action and show its button.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('emptyStateHtml puts the next action first and renders a button for each action', async () => {
  const { emptyStateHtml } = await import('../frontend/js/utils/listState.js');
  const html = emptyStateHtml({
    title: 'No <things> yet. Add one.',
    actions: [
      { label: 'Add a thing', href: '#thingForm' },
      { label: 'Do other', id: 'otherButton' },
      { label: 'Ignored, no target' },
    ],
  });
  assert.match(html, /^<div class="empty-state"><p class="empty-state-title">No &lt;things&gt; yet\. Add one\.<\/p>/);
  assert.match(html, /<a href="#thingForm" role="button">Add a thing<\/a>/);
  assert.match(html, /<button type="button" id="otherButton" class="secondary">Do other<\/button>/);
  assert.doesNotMatch(html, /Ignored/);
});

test('empty shift list says what to do and offers Add a shift and Copy last week', async () => {
  const { NO_SHIFTS_THIS_WEEK, shiftsEmptyState, shiftsEmptyStateHtml, COPY_LAST_WEEK_HREF } =
    await import('../frontend/js/utils/emptyStates.js');
  assert.equal(
    NO_SHIFTS_THIS_WEEK.title,
    "No open shifts this week. Add a shift, or copy last week's rota."
  );
  assert.deepEqual(
    NO_SHIFTS_THIS_WEEK.actions.map((a) => a.label),
    ['Add a shift', "Copy last week's rota"]
  );
  assert.equal(shiftsEmptyState(''), NO_SHIFTS_THIS_WEEK);
  assert.equal(shiftsEmptyState('open'), NO_SHIFTS_THIS_WEEK);
  assert.match(shiftsEmptyState('closed').title, /^No closed shifts\./);
  assert.match(shiftsEmptyStateHtml(''), /href="\/pages\/admin\/create-opportunity\.html" role="button">Add a shift</);
  assert.match(COPY_LAST_WEEK_HREF, /week-sheet\.html\?copy=last#weekCopySection$/);

  const weekSheet = read('frontend/js/admin/week-sheet.js');
  assert.match(weekSheet, /params\.get\('copy'\) === 'last'/);
  assert.match(weekSheet, /copyPreviousWeekButton/);
  assert.match(read('frontend/pages/admin/week-sheet.html'), /id="weekCopySection"/);
});

test('empty volunteer list invites the first volunteer with the invite panel open', async () => {
  const { NO_VOLUNTEERS_YET, volunteersEmptyState } = await import(
    '../frontend/js/utils/emptyStates.js'
  );
  assert.equal(NO_VOLUNTEERS_YET.title, 'No volunteers yet. Invite your first volunteer.');
  assert.equal(NO_VOLUNTEERS_YET.actions[0].label, 'Invite a volunteer');
  assert.equal(volunteersEmptyState({ hasVolunteers: false }), NO_VOLUNTEERS_YET);
  const filtered = volunteersEmptyState({ hasVolunteers: true });
  assert.match(filtered.title, /match these filters/);
  assert.equal(filtered.actions[0].id, 'clearVolunteerFilters');

  const html = read('frontend/pages/admin/volunteers.html');
  assert.match(html, /<details class="invite-panel" id="addVolunteerSection">/);
  assert.match(html, /id="volunteerSignupLink"/);
  assert.match(html, /id="copySignupLinkButton"/);
  const js = read('frontend/js/admin/volunteers.js');
  assert.match(js, /if \(!hasVolunteers\) openInvitePanel/);
  assert.match(js, /params\.get\('invite'\) === '1'/);
  assert.match(js, /\/join\/\$\{encodeURIComponent\(brand\.slug\)\}/);
});

test('no bare "No shifts" or placeholder empty copy is left on list pages', () => {
  const files = [
    'frontend/js/admin/opportunities.js',
    'frontend/js/admin/volunteers.js',
    'frontend/js/admin/dashboard.js',
    'frontend/js/admin/day-sheet.js',
    'frontend/js/admin/sign-in-sheet.js',
    'frontend/js/admin/animals.js',
    'frontend/js/admin/announcements.js',
    'frontend/js/admin/custom-fields.js',
    'frontend/js/admin/events.js',
    'frontend/js/admin/induction.js',
    'frontend/js/admin/qualifications.js',
    'frontend/js/admin/resources.js',
    'frontend/js/admin/training.js',
    'frontend/js/admin/waivers.js',
    'frontend/js/admin/wishlist.js',
    'frontend/js/admin/transport.js',
    'frontend/js/admin/group-bookings.js',
    'frontend/js/admin/approve-hours.js',
    'frontend/js/admin/approve-mileage.js',
    'frontend/js/admin/closures.js',
    'frontend/js/admin/shift-patterns.js',
    'frontend/js/admin/messages.js',
    'frontend/js/admin/no-shows.js',
    'frontend/js/admin/fosters.js',
    'frontend/js/admin/care-gaps.js',
    'frontend/js/admin/urgent-cover.js',
    'frontend/js/admin/reports.js',
    'frontend/js/admin/review-applications.js',
    'frontend/js/volunteer/browse-shifts.js',
    'frontend/js/volunteer/log-hours.js',
    'frontend/js/volunteer/mileage.js',
    'frontend/js/volunteer/events.js',
    'frontend/js/volunteer/transport.js',
    'frontend/js/volunteer/training.js',
    'frontend/js/volunteer/resources.js',
  ];
  const bare = [
    /['"`>]No shifts\.?['"`<]/,
    /No opportunities found/,
    /No volunteers found/,
    /Check back soon/,
    /No pending hours to approve/,
    /No group bookings</,
    /No messages sent yet</,
    /['"`>]No (animals|notices|events|resources|waivers|training modules|wishlist items|custom fields|induction items|mileage claims) yet\.['"`<]/,
  ];
  for (const file of files) {
    const src = read(file);
    for (const pattern of bare) {
      assert.doesNotMatch(src, pattern, `${file} still has bare empty copy ${pattern}`);
    }
    assert.match(src, /emptyState(Html|Node)|setEmptyNoShifts|EmptyStateHtml/, `${file} uses the shared empty state`);
  }
});

test('staff nav renders four group links with a toggle for the pages under each', () => {
  const src = read('frontend/js/components/adminNav.js');
  assert.match(src, /navGroupsForRole\(role\)/);
  assert.match(src, /nav-group-link/);
  assert.match(src, /aria-controls/);
  assert.match(src, /More in \$\{group\.label\}/);
  assert.doesNotMatch(src, /ADMIN_PRIMARY|ADMIN_MANAGE|ADMIN_INSIGHT|'Manage'|'Insight'/);
});

test('SL-NEXT-18 CSS keeps flat tokens with no gradients, glow, or emoji', () => {
  const css = read('frontend/public/css/custom.css');
  const start = css.indexOf('/* SL-NEXT-18:');
  assert.ok(start > 0, 'SL-NEXT-18 CSS section present');
  const block = css.slice(start);
  assert.match(block, /\.nav-group-head\s*\{/);
  assert.match(block, /\.sidebar-nav \.nav-group-toggle\s*\{[^}]*min-height:\s*44px/s);
  assert.match(block, /\.empty-state \.empty-state-actions > a,[^{]*\{[^}]*min-height:\s*44px/s);
  assert.doesNotMatch(block, /linear-gradient|radial-gradient|blur\(|glow|box-shadow:\s*0 \d/);
});
