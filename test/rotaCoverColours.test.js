'use strict';

// SL-NEXT-13: Cover-coloured week rota (green covered, amber short, red
// uncovered or urgent, with number still needed written on every cell,
// shift type as a small neutral label).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { buildWeekCoverage } = require('../utils/weekCoverage');

const ROOT = path.join(__dirname, '..');
const WEEK_HTML = fs.readFileSync(
  path.join(ROOT, 'frontend/pages/admin/week-sheet.html'),
  'utf8'
);
const WEEK_JS = fs.readFileSync(
  path.join(ROOT, 'frontend/js/admin/week-sheet.js'),
  'utf8'
);
const DASH_JS = fs.readFileSync(
  path.join(ROOT, 'frontend/js/admin/dashboard.js'),
  'utf8'
);
const CSS = fs.readFileSync(
  path.join(ROOT, 'frontend/public/css/custom.css'),
  'utf8'
);

async function loadRotaModel() {
  return import('../frontend/js/utils/rotaCoverModel.js');
}

test('classifyShiftCover maps covered, short, uncovered and urgent with needed counts', async () => {
  const { classifyShiftCover } = await loadRotaModel();

  // Covered (green): 3/3 -> 0 needed
  const covered = classifyShiftCover({
    max_volunteers: 3,
    volunteers: [{ user_id: 1 }, { user_id: 2 }, { user_id: 3 }],
    is_urgent: false,
  });
  assert.equal(covered.state, 'covered');
  assert.equal(covered.tone, 'green');
  assert.equal(covered.label, 'Covered');
  assert.equal(covered.needed, 0);
  assert.equal(covered.neededText, '0 needed');
  assert.equal(covered.countText, '3/3');

  // Urgent flag on an already full shift still reads as Covered (0 needed)
  const fullUrgent = classifyShiftCover({
    max_volunteers: 2,
    volunteers: [{ user_id: 1 }, { user_id: 2 }],
    is_urgent: true,
  });
  assert.equal(fullUrgent.state, 'covered');
  assert.equal(fullUrgent.tone, 'green');
  assert.equal(fullUrgent.needed, 0);
  assert.equal(fullUrgent.neededText, '0 needed');

  // Short (amber): 2/3 -> 1 needed (not green!)
  const shortOne = classifyShiftCover({
    max_volunteers: 3,
    volunteers: [{ user_id: 1 }, { user_id: 2 }],
    is_urgent: false,
  });
  assert.equal(shortOne.state, 'short');
  assert.equal(shortOne.tone, 'amber');
  assert.equal(shortOne.label, 'Short');
  assert.equal(shortOne.needed, 1);
  assert.equal(shortOne.neededText, '1 needed');
  assert.equal(shortOne.countText, '2/3');

  // Short (amber): 1/4 non-urgent -> 3 needed
  const shortThree = classifyShiftCover({
    max_volunteers: 4,
    spots_filled: 1,
    is_urgent: false,
  });
  assert.equal(shortThree.state, 'short');
  assert.equal(shortThree.tone, 'amber');
  assert.equal(shortThree.needed, 3);
  assert.equal(shortThree.neededText, '3 needed');
  assert.equal(shortThree.countText, '1/4');

  // Uncovered (red): 0/3 -> 3 needed
  const uncovered = classifyShiftCover({
    max_volunteers: 3,
    volunteers: [],
    is_urgent: false,
  });
  assert.equal(uncovered.state, 'uncovered');
  assert.equal(uncovered.tone, 'red');
  assert.equal(uncovered.label, 'Uncovered');
  assert.equal(uncovered.needed, 3);
  assert.equal(uncovered.neededText, '3 needed');
  assert.equal(uncovered.countText, '0/3');

  // Urgent (red): 1/4 + is_urgent -> 3 needed
  const urgent = classifyShiftCover({
    max_volunteers: 4,
    volunteers: [{ user_id: 3 }],
    is_urgent: true,
  });
  assert.equal(urgent.state, 'urgent');
  assert.equal(urgent.tone, 'red');
  assert.equal(urgent.label, 'Urgent');
  assert.equal(urgent.needed, 3);
  assert.equal(urgent.neededText, '3 needed');
  assert.equal(urgent.countText, '1/4');

  // Uncapped shifts: 0 booked -> red, >=1 booked -> green, urgent -> red
  const uncappedEmpty = classifyShiftCover({ max_volunteers: null, volunteers: [] });
  assert.equal(uncappedEmpty.tone, 'red');
  assert.equal(uncappedEmpty.label, 'Uncovered');
  assert.equal(uncappedEmpty.neededText, 'Needs cover');

  const uncappedBooked = classifyShiftCover({
    max_volunteers: null,
    volunteers: [{ user_id: 1 }, { user_id: 2 }],
  });
  assert.equal(uncappedBooked.tone, 'green');
  assert.equal(uncappedBooked.label, 'Covered');
  assert.equal(uncappedBooked.neededText, '0 needed');
  assert.equal(uncappedBooked.countText, '2 booked');

  const uncappedUrgent = classifyShiftCover({
    max_volunteers: null,
    volunteers: [{ user_id: 1 }],
    is_urgent: true,
  });
  assert.equal(uncappedUrgent.tone, 'red');
  assert.equal(uncappedUrgent.label, 'Urgent');
  assert.equal(uncappedUrgent.neededText, 'Needs cover');
});

test('classifyDayCover aggregates shifts by worst cover state and sums needed', async () => {
  const { classifyDayCover } = await loadRotaModel();

  const emptyDay = classifyDayCover({ date: '2026-12-01', opportunities: [] });
  assert.equal(emptyDay.state, 'none');
  assert.equal(emptyDay.tone, 'neutral');
  assert.equal(emptyDay.label, 'No shifts');

  const greenDay = classifyDayCover({
    date: '2026-12-02',
    opportunities: [
      { max_volunteers: 2, volunteers: [{}, {}] },
      { max_volunteers: 3, volunteers: [{}, {}, {}] },
    ],
  });
  assert.equal(greenDay.tone, 'green');
  assert.equal(greenDay.label, 'Covered');
  assert.equal(greenDay.needed, 0);
  assert.equal(greenDay.neededText, '0 needed');
  assert.equal(greenDay.countText, '5/5');

  const amberDay = classifyDayCover({
    date: '2026-12-03',
    opportunities: [
      { max_volunteers: 3, volunteers: [{}, {}, {}] },
      { max_volunteers: 3, volunteers: [{}, {}] },
    ],
  });
  assert.equal(amberDay.tone, 'amber');
  assert.equal(amberDay.label, 'Short');
  assert.equal(amberDay.needed, 1);
  assert.equal(amberDay.neededText, '1 needed');
  assert.equal(amberDay.countText, '5/6');

  const uncoveredDay = classifyDayCover({
    date: '2026-12-04',
    opportunities: [
      { max_volunteers: 3, volunteers: [{}, {}, {}] },
      { max_volunteers: 2, volunteers: [] },
    ],
  });
  assert.equal(uncoveredDay.tone, 'red');
  assert.equal(uncoveredDay.state, 'uncovered');
  assert.equal(uncoveredDay.needed, 2);
  assert.equal(uncoveredDay.neededText, '2 needed');

  const urgentDay = classifyDayCover({
    date: '2026-12-05',
    opportunities: [
      { max_volunteers: 4, volunteers: [{}], is_urgent: true },
      { max_volunteers: 3, volunteers: [{}, {}], is_urgent: false },
    ],
  });
  assert.equal(urgentDay.tone, 'red');
  assert.equal(urgentDay.state, 'urgent');
  assert.equal(urgentDay.label, 'Urgent');
  assert.equal(urgentDay.needed, 4);
  assert.equal(urgentDay.neededText, '4 needed');
  assert.equal(urgentDay.countText, '3/7');

  // Fallback when only weekCoverage totals are passed
  const fallbackPartial = classifyDayCover(null, {
    shift_count: 1,
    capped_shifts: 1,
    filled: 2,
    capacity: 3,
    open: 1,
    level: 'partial',
  });
  assert.equal(fallbackPartial.tone, 'amber');
  assert.equal(fallbackPartial.neededText, '1 needed');
});

test('formatShiftTimeRange and formatShiftTypeLabel stay compact and neutral', async () => {
  const { formatShiftTimeRange, formatShiftTypeLabel, formatShortLocation } =
    await loadRotaModel();

  assert.equal(
    formatShiftTimeRange('2026-12-04 09:00:00', '2026-12-04 12:00:00'),
    '09:00\u201312:00'
  );
  assert.equal(
    formatShiftTimeRange('2026-12-04T13:30:00Z', '2026-12-04T16:00:00Z'),
    '13:30\u201316:00'
  );
  assert.equal(formatShiftTimeRange('2026-12-04', '2026-12-04'), 'All day');
  assert.equal(formatShiftTypeLabel({ title: '  Cattery Care  ' }), 'Cattery Care');
  assert.equal(formatShiftTypeLabel({}), 'Shift');
  assert.equal(formatShortLocation('Main Kennels, Crosskennan Demo Shelter'), 'Main Kennels');
  assert.equal(formatShortLocation('Location TBA'), '');
});

test('buildWeekRotaModel builds 7 days with cover-coloured cells, needed counts, and summary', async () => {
  const { buildWeekRotaModel } = await loadRotaModel();

  const days = [
    { date: '2026-11-30', opportunities: [] },
    {
      date: '2026-12-01',
      opportunities: [
        {
          opportunity_id: 101,
          title: 'Morning Dog Walking',
          location: 'Main Kennels, Demo Shelter',
          start_date: '2026-12-01 09:00:00',
          end_date: '2026-12-01 12:00:00',
          max_volunteers: 3,
          is_urgent: false,
          volunteers: [{ user_id: 1 }, { user_id: 2 }, { user_id: 3 }],
        },
      ],
    },
    {
      date: '2026-12-02',
      opportunities: [
        {
          opportunity_id: 102,
          title: 'Cattery Care',
          location: 'Cattery Block',
          start_date: '2026-12-02 13:00:00',
          end_date: '2026-12-02 16:00:00',
          max_volunteers: 3,
          is_urgent: false,
          volunteers: [{ user_id: 1 }, { user_id: 2 }],
        },
      ],
    },
    {
      date: '2026-12-03',
      opportunities: [
        {
          opportunity_id: 103,
          title: 'Kennel Care',
          location: 'Main Kennels',
          start_date: '2026-12-03 09:00:00',
          end_date: '2026-12-03 12:00:00',
          max_volunteers: 2,
          is_urgent: false,
          volunteers: [],
        },
      ],
    },
    {
      date: '2026-12-04',
      opportunities: [
        {
          opportunity_id: 104,
          title: 'Morning Dog Walking',
          location: 'Main Kennels',
          start_date: '2026-12-04 09:00:00',
          end_date: '2026-12-04 12:00:00',
          max_volunteers: 4,
          is_urgent: true,
          volunteers: [{ user_id: 3 }],
        },
      ],
    },
    { date: '2026-12-05', opportunities: [] },
    { date: '2026-12-06', opportunities: [] },
  ];

  const sheet = {
    week_start: '2026-11-30',
    week_end: '2026-12-06',
    days,
    coverage: buildWeekCoverage(days),
  };

  const rota = buildWeekRotaModel(sheet, { todayIso: '2026-12-04' });

  assert.equal(rota.days.length, 7);
  assert.equal(rota.days[0].cover.tone, 'neutral');
  assert.equal(rota.days[1].cells[0].cover.tone, 'green');
  assert.equal(rota.days[1].cells[0].cover.neededText, '0 needed');
  assert.equal(rota.days[1].cells[0].shiftType, 'Morning Dog Walking');

  assert.equal(rota.days[2].cells[0].cover.tone, 'amber');
  assert.equal(rota.days[2].cells[0].cover.neededText, '1 needed');
  assert.match(rota.days[2].cells[0].ariaLabel, /Cattery Care.*Short, 1 needed.*2 of 3 filled/);

  assert.equal(rota.days[3].cells[0].cover.tone, 'red');
  assert.equal(rota.days[3].cells[0].cover.state, 'uncovered');
  assert.equal(rota.days[3].cells[0].cover.neededText, '2 needed');

  assert.equal(rota.days[4].isToday, true);
  assert.equal(rota.days[4].cells[0].cover.tone, 'red');
  assert.equal(rota.days[4].cells[0].cover.state, 'urgent');
  assert.equal(rota.days[4].cells[0].cover.neededText, '3 needed');
  assert.equal(rota.days[4].cells[0].anchorId, 'shift-104');

  assert.equal(rota.summary.totalShifts, 4);
  assert.equal(rota.summary.greenCount, 1);
  assert.equal(rota.summary.amberCount, 1);
  assert.equal(rota.summary.redCount, 2);
  assert.equal(rota.summary.totalNeeded, 6);
  assert.match(rota.summary.headline, /2 urgent or uncovered/);
  assert.match(rota.summary.headline, /1 short/);
  assert.match(rota.summary.headline, /1 covered/);
  assert.match(rota.summary.headline, /6 people still needed/);
});

test('todayModel exposes rotaCover on heatDays aligned with rotaCoverModel', async () => {
  const { buildTodayViewModel } = await import('../frontend/js/utils/todayModel.js');
  const days = [
    {
      date: '2026-12-04',
      opportunities: [
        {
          opportunity_id: 1,
          title: 'Morning Dog Walking',
          start_date: '2026-12-04 09:00:00',
          max_volunteers: 4,
          is_urgent: true,
          volunteers: [{ user_id: 3 }],
        },
        {
          opportunity_id: 2,
          title: 'Cattery Care',
          start_date: '2026-12-04 13:00:00',
          max_volunteers: 3,
          is_urgent: false,
          volunteers: [{ user_id: 4 }, { user_id: 6 }],
        },
      ],
    },
  ];
  const vm = buildTodayViewModel({
    weekSheet: {
      week_start: '2026-11-30',
      week_end: '2026-12-06',
      days,
      coverage: buildWeekCoverage(days),
    },
    todayIso: '2026-12-04',
  });

  assert.equal(vm.heatDays[0].rotaCover.tone, 'red');
  assert.equal(vm.heatDays[0].rotaCover.state, 'urgent');
  assert.equal(vm.heatDays[0].rotaCover.needed, 4);
  assert.equal(vm.heatDays[0].rotaCover.neededText, '4 needed');
});

test('week-sheet page and JS render cover-coloured rota cells first and reuse week-sheet API', () => {
  // Week sheet content appears before Copy a week so the rota is first on screen
  const contentIdx = WEEK_HTML.indexOf('id="weekSheetContent"');
  const copyIdx = WEEK_HTML.indexOf('id="weekCopySection"');
  assert.ok(contentIdx > 0 && copyIdx > contentIdx, 'rota content renders before copy section');
  assert.match(WEEK_HTML, /id="prevWeekButton"/);
  assert.match(WEEK_HTML, /id="thisWeekButton"/);
  assert.match(WEEK_HTML, /id="nextWeekButton"/);
  assert.doesNotMatch(WEEK_HTML, /\u2014/, 'no em dashes in week-sheet.html');

  // Reuses existing /admin/week-sheet endpoint and rotaCoverModel
  assert.match(WEEK_JS, /from '\.\.\/utils\/rotaCoverModel\.js'/);
  assert.match(WEEK_JS, /\/admin\/week-sheet\?week_start=/);
  assert.match(WEEK_JS, /class="rota-grid"/);
  assert.match(WEEK_JS, /class="rota-cell is-cover-/);
  assert.match(WEEK_JS, /class="rota-cell-state"/);
  assert.match(WEEK_JS, /class="rota-cell-needed"/);
  assert.match(WEEK_JS, /class="rota-cell-type"/);
  assert.match(WEEK_JS, /data-cover-state=/);
  assert.match(WEEK_JS, /data-cover-tone=/);
  assert.match(WEEK_JS, /aria-label=/);

  // Today heatmap uses rotaCover tone and neededText
  assert.match(DASH_JS, /day\.rotaCover/);
  assert.match(DASH_JS, /is-cover-\$\{cover\.tone\}/);
});

test('SL-NEXT-13 CSS defines cover-state tokens, responsive breakpoints, and avoids AI slop', () => {
  assert.match(CSS, /--cover-green-bg:/);
  assert.match(CSS, /--cover-amber-bg:/);
  assert.match(CSS, /--cover-red-bg:/);

  const start = CSS.indexOf('SL-NEXT-13:');
  assert.ok(start > 0, 'SL-NEXT-13 CSS block present');
  const block = CSS.slice(start);
  assert.match(block, /\.rota-grid\s*\{/);
  assert.match(block, /\.rota-cell\.is-cover-green\s*\{/);
  assert.match(block, /\.rota-cell\.is-cover-amber\s*\{/);
  assert.match(block, /\.rota-cell\.is-cover-red\s*\{/);
  assert.match(block, /\.rota-cell-type\s*\{/);
  assert.match(block, /@media \(max-width: 64rem\)/);
  assert.match(block, /@media \(max-width: 40rem\)/);
  assert.doesNotMatch(block, /gradient|blur\(|glow|✅|🔥|🎉|😀/i);
  assert.doesNotMatch(block, /(?:^|[^-])color:\s*var\(--accent\)\s*;/m);
});
