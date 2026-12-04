'use strict';

// SL-NEXT-11: Single manager "Today" screen reusing existing rota, week sheet,
// coverage heat map, and this-week data.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { buildWeekCoverage } = require('../utils/weekCoverage');

const ROOT = path.join(__dirname, '..');
const DASHBOARD_HTML = fs.readFileSync(
  path.join(ROOT, 'frontend/pages/admin/dashboard.html'),
  'utf8'
);
const DASHBOARD_JS = fs.readFileSync(
  path.join(ROOT, 'frontend/js/admin/dashboard.js'),
  'utf8'
);
const DAY_SHEET_JS = fs.readFileSync(
  path.join(ROOT, 'frontend/js/admin/day-sheet.js'),
  'utf8'
);
const CSS = fs.readFileSync(
  path.join(ROOT, 'frontend/public/css/custom.css'),
  'utf8'
);

test('todayModel: mondayOfIso and addDaysIso handle weekdays, Sundays and boundaries', async () => {
  const { mondayOfIso, addDaysIso } = await import(
    '../frontend/js/utils/todayModel.js'
  );
  assert.equal(mondayOfIso('2026-12-04'), '2026-11-30'); // Friday
  assert.equal(mondayOfIso('2026-12-06'), '2026-11-30'); // Sunday
  assert.equal(mondayOfIso('2026-11-30'), '2026-11-30'); // Monday
  assert.equal(mondayOfIso('bad'), '');
  assert.equal(addDaysIso('2026-11-30', 7), '2026-12-07');
  assert.equal(addDaysIso('2026-12-31', 1), '2027-01-01');
});

test('todayModel: shiftCover matches weekCoverage thresholds and formats cover numbers', async () => {
  const { shiftCover } = await import('../frontend/js/utils/todayModel.js');

  const empty = shiftCover({ max_volunteers: 3, volunteers: [] });
  assert.equal(empty.coverNumber, '0 / 3');
  assert.equal(empty.level, 'empty');
  assert.equal(empty.levelLabel, 'Unfilled');
  assert.equal(empty.isShort, true);
  assert.equal(empty.open, 3);

  const short = shiftCover({ max_volunteers: 4, volunteers: [{ user_id: 3 }] });
  assert.equal(short.coverNumber, '1 / 4');
  assert.equal(short.level, 'short');
  assert.equal(short.levelLabel, 'Short');
  assert.equal(short.isShort, true);
  assert.equal(short.open, 3);

  const partial = shiftCover({ max_volunteers: 3, volunteers: [{ user_id: 4 }, { user_id: 6 }] });
  assert.equal(partial.coverNumber, '2 / 3');
  assert.equal(partial.level, 'partial');
  assert.equal(partial.levelLabel, 'Partly filled');
  assert.equal(partial.isShort, false);
  assert.equal(partial.open, 1);

  const full = shiftCover({ max_volunteers: 2, volunteers: [{ user_id: 1 }, { user_id: 2 }] });
  assert.equal(full.coverNumber, '2 / 2');
  assert.equal(full.level, 'full');
  assert.equal(full.levelLabel, 'Full');
  assert.equal(full.isShort, false);
  assert.equal(full.needsCover, false);

  const uncapped = shiftCover({ max_volunteers: null, volunteers: [{ user_id: 1 }, { user_id: 2 }] });
  assert.equal(uncapped.coverNumber, '2 booked');
  assert.equal(uncapped.level, 'uncapped');
  assert.equal(uncapped.isShort, false);
});

test('todayModel: buildTodayViewModel answers who is on, short shifts, urgent items, and week cover', async () => {
  const { buildTodayViewModel } = await import('../frontend/js/utils/todayModel.js');

  const days = [
    {
      date: '2026-12-03', // Yesterday — must NOT appear in short/urgent
      opportunities: [
        {
          opportunity_id: 99,
          title: 'Yesterday shift',
          start_date: '2026-12-03 09:00:00',
          end_date: '2026-12-03 12:00:00',
          max_volunteers: 4,
          status: 'open',
          is_urgent: true,
          volunteers: [],
        },
      ],
    },
    {
      date: '2026-12-04', // Today (Friday)
      opportunities: [
        {
          opportunity_id: 1,
          title: 'Morning Dog Walking',
          location: 'Main Kennels',
          start_date: '2026-12-04 09:00:00',
          end_date: '2026-12-04 12:00:00',
          check_in_code: 'DWK42A',
          max_volunteers: 4,
          status: 'open',
          is_urgent: true,
          waitlist_count: 0,
          animals: [{ id: 1, name: 'Rusty' }],
          volunteers: [
            { user_id: 3, name: 'Hannah Reid', check_in_status: 'checked_in' },
          ],
        },
        {
          opportunity_id: 2,
          title: 'Cattery Care & Socialisation',
          location: 'Cattery Block',
          start_date: '2026-12-04 13:00:00',
          end_date: '2026-12-04 16:00:00',
          check_in_code: 'CAT73B',
          max_volunteers: 3,
          status: 'open',
          is_urgent: false,
          waitlist_count: 1,
          animals: [],
          volunteers: [
            { user_id: 4, name: 'Callum Boyd', check_in_status: 'not_checked_in' },
            { user_id: 6, name: 'Owen Gallagher', check_in_status: 'not_checked_in' },
          ],
        },
      ],
    },
    {
      date: '2026-12-05', // Tomorrow (Saturday)
      opportunities: [
        {
          opportunity_id: 3,
          title: 'Kennel Care & Cleaning',
          location: 'Main Kennels',
          start_date: '2026-12-05 09:00:00',
          end_date: '2026-12-05 12:00:00',
          max_volunteers: 4,
          status: 'open',
          is_urgent: true,
          volunteers: [
            { user_id: 5, name: 'Priya Patel', check_in_status: 'not_checked_in' },
          ],
        },
      ],
    },
  ];

  const weekSheet = {
    week_start: '2026-11-30',
    week_end: '2026-12-06',
    days,
    coverage: buildWeekCoverage(days),
  };

  const vm = buildTodayViewModel({
    weekSheet,
    thisWeek: {
      pending_bookings: [{ id: 'p1', title: 'Sam', detail: 'Dog walk' }],
      waitlist_offers: [],
      training_expiring: [
        {
          id: 't1',
          title: 'Tessa Morgan',
          detail: 'Dog Walking Level 1 expires 22 Dec 2026',
          href: '/pages/admin/volunteers.html?user=7',
        },
      ],
    },
    stats: { pendingApplications: 2 },
    pendingHours: [{ id: 10 }, { id: 11 }],
    todayIso: '2026-12-04',
  });

  // Who is on today
  assert.equal(vm.todayShifts.length, 2);
  assert.equal(vm.todayShifts[0].cover.coverNumber, '1 / 4');
  assert.equal(vm.todayShifts[0].volunteers[0].name, 'Hannah Reid');
  assert.equal(vm.todayShifts[0].volunteers[0].statusLabel, 'Checked in');
  assert.equal(vm.todayShifts[1].cover.coverNumber, '2 / 3');
  assert.equal(vm.todayTotals.volunteerCount, 3);
  assert.equal(vm.todayTotals.checkedInCount, 1);
  assert.equal(vm.todayTotals.coverNumber, '3 / 7');
  assert.equal(vm.todayTotals.open, 4);

  // Short shifts (yesterday excluded; today's shift ranked first)
  assert.deepEqual(
    vm.shortShifts.map((s) => s.opportunity_id),
    [1, 3]
  );
  assert.equal(vm.shortShifts[0].cover.coverNumber, '1 / 4');
  assert.equal(vm.partialShiftsCount, 1);

  // Urgent items: 2 urgent shifts + pending bookings (2) + pending hours (2) + expiring training (1)
  assert.deepEqual(
    vm.urgentItems.map((i) => i.kind),
    ['shift', 'shift', 'pending_bookings', 'pending_hours', 'training_expiring']
  );
  assert.equal(vm.urgentItems[0].cover.coverNumber, '1 / 4');
  assert.match(vm.urgentItems[2].title, /2 pending bookings/);
  assert.match(vm.urgentItems[3].title, /2 hour submissions/);
  assert.match(vm.urgentItems[4].title, /Tessa Morgan/);

  // Heat map links & cover numbers
  const todayHeat = vm.heatDays.find((d) => d.date === '2026-12-04');
  assert.ok(todayHeat);
  assert.equal(todayHeat.isToday, true);
  assert.equal(todayHeat.coverNumber, '3 / 7');
  assert.equal(todayHeat.level, 'short');
  assert.equal(todayHeat.href, '/pages/admin/day-sheet.html?date=2026-12-04');
});

test('todayModel: handles empty shelter with zero shifts safely', async () => {
  const { buildTodayViewModel } = await import('../frontend/js/utils/todayModel.js');
  const vm = buildTodayViewModel({ todayIso: '2026-12-04' });
  assert.equal(vm.todayShifts.length, 0);
  assert.equal(vm.todayTotals.coverNumber, '0 shifts');
  assert.equal(vm.shortShifts.length, 0);
  assert.equal(vm.urgentItems.length, 0);
  assert.equal(vm.heatDays.length, 0);
});

test('manager home page leads with Today screen and keeps secondary overview collapsed', () => {
  assert.match(DASHBOARD_HTML, /<title>Today - ShelterLink<\/title>/);
  assert.match(DASHBOARD_HTML, /<h1>Today<\/h1>/);
  assert.match(DASHBOARD_HTML, /id="todayGlance"/);
  assert.match(DASHBOARD_HTML, /id="todayRosterSection"/);
  assert.match(DASHBOARD_HTML, /id="todayUrgentSection"/);
  assert.match(DASHBOARD_HTML, /id="todayShortSection"/);
  assert.match(DASHBOARD_HTML, /id="todayHeatmapSection"/);
  assert.match(DASHBOARD_HTML, /<details class="today-more" id="moreOverview">/);

  // Today sections appear BEFORE the collapsed secondary overview.
  const rosterIdx = DASHBOARD_HTML.indexOf('id="todayRosterSection"');
  const urgentIdx = DASHBOARD_HTML.indexOf('id="todayUrgentSection"');
  const shortIdx = DASHBOARD_HTML.indexOf('id="todayShortSection"');
  const heatIdx = DASHBOARD_HTML.indexOf('id="todayHeatmapSection"');
  const moreIdx = DASHBOARD_HTML.indexOf('id="moreOverview"');
  const statsIdx = DASHBOARD_HTML.indexOf('id="statsGrid"');
  assert.ok(rosterIdx > 0 && urgentIdx > 0 && shortIdx > 0 && heatIdx > 0);
  assert.ok(moreIdx > heatIdx, 'secondary overview sits below Today screen');
  assert.ok(statsIdx > moreIdx, 'totals sit inside the collapsed secondary overview');

  // Reuses existing rota / week-sheet API; does not invent a parallel rota endpoint.
  assert.match(DASHBOARD_JS, /\/admin\/week-sheet\?week_start=/);
  assert.match(DASHBOARD_JS, /buildTodayViewModel/);
  assert.match(DASHBOARD_JS, /createCoverBadge/);

  // Day sheet accepts ?date=YYYY-MM-DD deep links from Today.
  assert.match(DAY_SHEET_JS, /params\.get\('date'\)/);
});

test('navConfig labels manager home as Today and keeps /pages/admin/dashboard.html', async () => {
  const { ADMIN_PRIMARY } = await import('../frontend/js/components/navConfig.js');
  assert.equal(ADMIN_PRIMARY[0].id, 'dashboard');
  assert.equal(ADMIN_PRIMARY[0].label, 'Today');
  assert.equal(ADMIN_PRIMARY[0].href, '/pages/admin/dashboard.html');
});

test('SL-NEXT-11 CSS keeps flat tokens with no gradients, glow, emojis, or accent-on-light text', () => {
  const start = CSS.indexOf('/* SL-NEXT-11:');
  assert.ok(start > 0, 'SL-NEXT-11 CSS section present');
  const block = CSS.slice(start);
  assert.match(block, /\.today-board\s*\{/);
  assert.match(block, /\.cover-badge--short\s*\{/);
  assert.doesNotMatch(block, /linear-gradient|radial-gradient|blur\(|glow|✅|🔥|🎉/);
  assert.doesNotMatch(block, /(?:^|[^-])color:\s*var\(--accent\)\s*;/m);
});
