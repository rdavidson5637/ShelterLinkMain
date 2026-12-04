'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

test('staff navigation has exactly four items: Today, Shifts, Volunteers, Settings', async () => {
  const { ADMIN_NAV, navGroupsForRole } = await import('../frontend/js/components/navConfig.js');
  assert.deepEqual(
    ADMIN_NAV.map((group) => group.label),
    ['Today', 'Shifts', 'Volunteers', 'Settings']
  );
  assert.deepEqual(
    navGroupsForRole('admin').map((group) => group.label),
    ['Today', 'Shifts', 'Volunteers', 'Settings']
  );
  assert.deepEqual(
    navGroupsForRole('staff').map((group) => group.label),
    ['Today', 'Shifts', 'Volunteers', 'Settings']
  );
  assert.deepEqual(navGroupsForRole('volunteer'), []);
  const homes = Object.fromEntries(navGroupsForRole('admin').map((g) => [g.id, g.href]));
  assert.equal(homes.today, '/pages/admin/dashboard.html');
  assert.equal(homes.shifts, '/pages/admin/opportunities.html');
  assert.equal(homes.people, '/pages/admin/volunteers.html');
  assert.equal(homes.settings, '/pages/admin/security.html');
});

test('every staff page that used to be in the nav is still under one of the four items', async () => {
  const { ADMIN_NAV_ITEMS } = await import('../frontend/js/components/navConfig.js');
  const hrefs = new Set(ADMIN_NAV_ITEMS.map((item) => item.href));
  const expected = [
    'dashboard', 'opportunities', 'shift-patterns', 'day-sheet', 'sign-in-sheet', 'week-sheet',
    'urgent-cover', 'animals', 'care-gaps', 'fosters', 'transport', 'review-applications',
    'no-shows', 'approve-hours', 'approve-mileage', 'volunteers', 'onboarding', 'induction',
    'expiry-dashboard', 'resources', 'announcements', 'wishlist', 'events', 'qualifications',
    'training', 'custom-fields', 'waivers', 'branding', 'closures', 'email-previews',
    'group-bookings', 'threads', 'reports', 'impact-report', 'hours-report', 'feedback',
    'staff-guide', 'team', 'security', 'audit-log', 'privacy',
  ];
  for (const name of expected) {
    assert.ok(hrefs.has(`/pages/admin/${name}.html`), `${name} reachable from staff nav`);
  }
  assert.ok(hrefs.has('/pages/admin/help/index.html'));
  const ids = ADMIN_NAV_ITEMS.map((item) => item.id);
  assert.equal(new Set(ids).size, ids.length, 'nav ids are unique');
});

test('filterNavForRole hides admin-only destinations from staff', async () => {
  const { ADMIN_NAV_ITEMS, filterNavForRole, navGroupsForRole } = await import(
    '../frontend/js/components/navConfig.js'
  );
  assert.equal(filterNavForRole(ADMIN_NAV_ITEMS, 'admin').length, ADMIN_NAV_ITEMS.length);
  const staffIds = navGroupsForRole('staff').flatMap((group) => group.items.map((i) => i.id));
  for (const hidden of ['training', 'custom-fields', 'waivers', 'branding', 'email-previews', 'reports', 'audit', 'privacy', 'team']) {
    assert.ok(!staffIds.includes(hidden), `${hidden} hidden from staff`);
  }
  for (const shown of ['qualifications', 'staff-help', 'security', 'wishlist', 'hours-report', 'volunteer-checkins']) {
    assert.ok(staffIds.includes(shown), `${shown} visible to staff`);
  }
  const groupHomesAreVisible = navGroupsForRole('staff').every((group) =>
    group.items.some((item) => item.href === group.href)
  );
  assert.ok(groupHomesAreVisible, 'each group home is a page the role can open');
});

test('filterNavForRole hides admin navigation from volunteers', async () => {
  const { ADMIN_NAV_ITEMS, VOLUNTEER_NAV, filterNavForRole } = await import(
    '../frontend/js/components/navConfig.js'
  );
  assert.deepEqual(filterNavForRole(ADMIN_NAV_ITEMS, 'volunteer'), []);
  assert.equal(VOLUNTEER_NAV.length, 15);
  const applications = VOLUNTEER_NAV.find((item) => item.id === 'applications');
  assert.equal(applications.href, '/pages/volunteer/my-applications.html');
});

test('volunteer nav keeps daily items primary and tucks the rest under More', async () => {
  const { VOLUNTEER_MORE, VOLUNTEER_NAV, VOLUNTEER_PRIMARY } = await import(
    '../frontend/js/components/navConfig.js'
  );
  assert.deepEqual(
    VOLUNTEER_PRIMARY.map((item) => item.label),
    ['My shifts', 'Find shifts', 'Calendar', 'Messages']
  );
  assert.deepEqual(
    VOLUNTEER_MORE.map((item) => item.label),
    [
      'Applications',
      'Events',
      'Hours',
      'My impact',
      'Mileage',
      'Training',
      'My gates',
      'Resources',
      'Foster',
      'Transport',
      'Profile',
    ]
  );
  assert.deepEqual(
    VOLUNTEER_NAV.map((item) => item.id),
    [
      'dashboard',
      'browse',
      'calendar',
      'messages',
      'applications',
      'events',
      'hours',
      'impact',
      'mileage',
      'training',
      'training-gates',
      'resources',
      'foster',
      'transport',
      'profile',
    ]
  );
});

test('isCurrentPath treats hours subpages as Hours, and More detects those paths', async () => {
  const { isCurrentPath, volunteerMoreContainsPath } = await import(
    '../frontend/js/components/navConfig.js'
  );
  const hours = '/pages/volunteer/my-hours.html';
  assert.equal(isCurrentPath(hours, '/pages/volunteer/my-hours.html'), true);
  assert.equal(isCurrentPath(hours, '/pages/volunteer/log-hours.html'), true);
  assert.equal(isCurrentPath(hours, '/pages/volunteer/certificate.html'), true);
  assert.equal(isCurrentPath(hours, '/pages/volunteer/calendar.html'), false);
  assert.equal(volunteerMoreContainsPath('/pages/volunteer/foster.html'), true);
  assert.equal(volunteerMoreContainsPath('/pages/volunteer/log-hours.html'), true);
  assert.equal(volunteerMoreContainsPath('/pages/volunteer/dashboard.html'), false);
});

test('isCurrentPath treats create-opportunity as Shifts; the Shifts group holds it', async () => {
  const { ADMIN_NAV, groupContainsPath, isCurrentPath } = await import(
    '../frontend/js/components/navConfig.js'
  );
  assert.equal(
    isCurrentPath('/pages/admin/opportunities.html', '/pages/admin/create-opportunity.html'),
    true
  );
  const shifts = ADMIN_NAV.find((group) => group.id === 'shifts');
  assert.equal(groupContainsPath(shifts, '/pages/admin/create-opportunity.html'), true);
  assert.equal(groupContainsPath(shifts, '/pages/admin/volunteers.html'), false);
});
