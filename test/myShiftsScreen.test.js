'use strict';

// SL-NEXT-12: Volunteer home as "My shifts" — view-model, one-tap actions,
// readable confirmation copy, Undo after cancel, and markup/CSS guardrails.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DASH_HTML = fs.readFileSync(
  path.join(ROOT, 'frontend/pages/volunteer/dashboard.html'),
  'utf8'
);
const DASH_JS = fs.readFileSync(
  path.join(ROOT, 'frontend/js/volunteer/dashboard.js'),
  'utf8'
);
const CSS = fs.readFileSync(
  path.join(ROOT, 'frontend/public/css/custom.css'),
  'utf8'
);

async function loadModel() {
  return import('../frontend/js/utils/myShiftsModel.js');
}

test('formatShortTime12h renders concise readable phone times', async () => {
  const { formatShortTime12h } = await loadModel();
  assert.equal(formatShortTime12h(new Date(2026, 11, 5, 9, 0)), '9am');
  assert.equal(formatShortTime12h(new Date(2026, 11, 5, 9, 30)), '9:30am');
  assert.equal(formatShortTime12h(new Date(2026, 11, 5, 12, 0)), '12pm');
  assert.equal(formatShortTime12h(new Date(2026, 11, 5, 13, 0)), '1pm');
  assert.equal(formatShortTime12h(new Date(2026, 11, 5, 0, 0)), '12am');
});

test('buildConfirmationCopy produces plain phone-readable messages', async () => {
  const { buildConfirmationCopy } = await loadModel();
  // Friday 4 Dec 2026 08:30 -> Saturday 5 Dec 2026 is Tomorrow; Sunday 6 Dec is Sunday
  const now = new Date(2026, 11, 4, 8, 30);
  const satShift = {
    opportunity_title: 'Kennel Care',
    opportunity_location: 'Main Kennels, Crosskennan Demo Shelter',
    opportunity_start_date: '2026-12-06 09:00:00',
  };
  const todayShift = {
    title: 'Morning Dog Walking',
    location: 'Main Kennels, Crosskennan Demo Shelter',
    start_date: '2026-12-04 09:00:00',
  };
  const tbaShift = {
    title: 'Kennels',
    location: 'Location TBA',
    start_date: '2026-12-07 09:00:00',
  };

  assert.equal(
    buildConfirmationCopy('claim', satShift, { status: 'accepted', now }),
    'You are booked for Sunday 9am, Main Kennels'
  );
  assert.equal(
    buildConfirmationCopy('claim', todayShift, { status: 'accepted', now }),
    'You are booked for Today 9am, Main Kennels'
  );
  assert.equal(
    buildConfirmationCopy('claim', tbaShift, { status: 'accepted', now }),
    'You are booked for Monday 9am, Kennels'
  );
  assert.equal(
    buildConfirmationCopy('claim', satShift, { status: 'pending', now }),
    'Request sent for Sunday 9am, Main Kennels. Staff will confirm.'
  );
  assert.equal(
    buildConfirmationCopy('claim', satShift, { status: 'waitlisted', now }),
    'Added to the waitlist for Sunday 9am, Main Kennels'
  );
  assert.equal(
    buildConfirmationCopy('check-in', todayShift, { now }),
    'Checked in for Today 9am, Main Kennels'
  );
  assert.equal(
    buildConfirmationCopy('check-out', todayShift, { now }),
    'Checked out of Today 9am, Main Kennels. Hours recorded.'
  );
  assert.equal(
    buildConfirmationCopy('cancel', satShift, { now }),
    'Cancelled Sunday 9am, Main Kennels.'
  );
  assert.equal(
    buildConfirmationCopy('undo-cancel', satShift, { now }),
    'Kept Sunday 9am, Main Kennels.'
  );
});

test('isWithinCheckInWindow mirrors backend normal and demo mode rules', async () => {
  const { isWithinCheckInWindow } = await loadModel();
  const shiftStart = '2026-12-04 09:00:00';

  // Normal mode: 07:30 is too early (> 1h before 09:00), 08:15 is open, 23:00 is open
  assert.equal(
    isWithinCheckInWindow(shiftStart, { now: new Date(2026, 11, 4, 7, 30), demoMode: false }),
    false
  );
  assert.equal(
    isWithinCheckInWindow(shiftStart, { now: new Date(2026, 11, 4, 8, 15), demoMode: false }),
    true
  );
  assert.equal(
    isWithinCheckInWindow(shiftStart, { now: new Date(2026, 11, 4, 23, 0), demoMode: false }),
    true
  );

  // Demo mode: open all day on the shift's calendar day
  assert.equal(
    isWithinCheckInWindow(shiftStart, { now: new Date(2026, 11, 4, 0, 30), demoMode: true }),
    true
  );
  assert.equal(
    isWithinCheckInWindow('2026-12-05 09:00:00', {
      now: new Date(2026, 11, 4, 12, 0),
      demoMode: true,
    }),
    false
  );
});

test('getShiftActions separates Check in, Check out, Cancel, and Offer swap cleanly', async () => {
  const { getShiftActions } = await loadModel();
  const now = new Date(2026, 11, 4, 8, 30);

  const todayBooked = {
    id: 1,
    status: 'accepted',
    opportunity_start_date: '2026-12-04 09:00:00',
    cancellation_cutoff_hours: 24,
  };
  const todayActions = getShiftActions(todayBooked, { now, demoMode: false });
  assert.equal(todayActions.canCheckIn, true);
  assert.equal(todayActions.canCheckOut, false);
  assert.equal(todayActions.canCancel, false);
  assert.equal(todayActions.canRequestSwap, true);

  const checkedInShift = {
    ...todayBooked,
    checked_in_at: '2026-12-04 08:55:00',
  };
  const inActions = getShiftActions(checkedInShift, { now, demoMode: false });
  assert.equal(inActions.canCheckIn, false);
  assert.equal(inActions.canCheckOut, true);
  assert.equal(inActions.canCancel, false);
  assert.equal(inActions.statusLabel, 'Checked in');

  const futureBooked = {
    id: 2,
    status: 'accepted',
    opportunity_start_date: '2026-12-07 09:00:00',
    cancellation_cutoff_hours: 24,
  };
  const futureActions = getShiftActions(futureBooked, { now, demoMode: false });
  assert.equal(futureActions.canCheckIn, false);
  assert.equal(futureActions.canCancel, true);
  assert.equal(futureActions.canRequestSwap, false);

  // Pending shift inside 24h can still be cancelled directly
  const pendingSoon = {
    id: 3,
    status: 'pending',
    opportunity_start_date: '2026-12-04 13:00:00',
    cancellation_cutoff_hours: 24,
  };
  const pendingActions = getShiftActions(pendingSoon, { now, demoMode: false });
  assert.equal(pendingActions.canCancel, true);
  assert.equal(pendingActions.canCheckIn, false);
});

test('buildMyShiftsViewModel puts next shift first, honours pending cancels, and filters open shifts', async () => {
  const { buildMyShiftsViewModel } = await loadModel();
  const now = new Date(2026, 11, 4, 8, 30);

  const applications = [
    {
      id: 10,
      opportunity_id: 6,
      status: 'accepted',
      opportunity_title: 'Cattery Care',
      opportunity_location: 'Cattery Block',
      opportunity_start_date: '2026-12-06 13:00:00',
      opportunity_end_date: '2026-12-06 16:00:00',
    },
    {
      id: 12,
      opportunity_id: 7,
      status: 'accepted',
      opportunity_title: 'Morning Dog Walking',
      opportunity_location: 'Main Kennels',
      opportunity_start_date: '2026-12-07 09:00:00',
      opportunity_end_date: '2026-12-07 12:00:00',
    },
    {
      id: 24,
      opportunity_id: 13,
      status: 'approved',
      opportunity_title: 'Past shift',
      opportunity_start_date: '2026-11-26 09:00:00',
      opportunity_end_date: '2026-11-26 12:00:00',
    },
  ];

  const opportunities = [
    {
      opportunity_id: 1,
      title: 'Today Dog Walking',
      location: 'Main Kennels',
      start_date: '2026-12-04 09:00:00',
      end_date: '2026-12-04 12:00:00',
      max_volunteers: 4,
      spots_filled: 1,
      status: 'open',
      is_urgent: 1,
      required_qualifications: [{ id: 1, name: 'Dog Walking Level 1' }],
    },
    {
      opportunity_id: 6,
      title: 'Cattery Care',
      start_date: '2026-12-06 13:00:00',
      end_date: '2026-12-06 16:00:00',
      max_volunteers: 3,
      spots_filled: 2,
      status: 'open',
    },
    {
      opportunity_id: 99,
      title: 'Full shift',
      start_date: '2026-12-05 09:00:00',
      end_date: '2026-12-05 12:00:00',
      max_volunteers: 2,
      spots_filled: 2,
      status: 'open',
    },
    {
      opportunity_id: 100,
      title: 'Closed day shift',
      start_date: '2026-12-05 13:00:00',
      end_date: '2026-12-05 16:00:00',
      max_volunteers: 3,
      spots_filled: 0,
      status: 'open',
      closed_reason: 'Bank holiday',
    },
    {
      opportunity_id: 101,
      title: 'Specialist Vet Assist',
      start_date: '2026-12-05 10:00:00',
      end_date: '2026-12-05 12:00:00',
      max_volunteers: 2,
      spots_filled: 0,
      status: 'open',
      required_qualifications: [{ id: 99, name: 'Vet Nursing' }],
    },
  ];

  const qualifications = [{ id: 1, qualification_id: 1, name: 'Dog Walking Level 1', status: 'valid' }];

  const vm = buildMyShiftsViewModel({
    applications,
    opportunities,
    qualifications,
    profileApproved: true,
    demoMode: true,
    now,
  });

  // Next shift is soonest upcoming confirmed shift (#10), past shift excluded
  assert.equal(vm.nextShift.id, 10);
  assert.equal(vm.otherShifts.length, 1);
  assert.equal(vm.otherShifts[0].id, 12);

  // Only #1 is claimable (#6 already held, #99 full, #100 closed, #101 missing qual)
  assert.equal(vm.openShifts.length, 1);
  assert.equal(vm.openShifts[0].opportunity_id, 1);
  assert.equal(vm.openShifts[0].placesLeft, 3);
  assert.equal(vm.openShifts[0].needsCover, true);

  // Pending cancel immediately removes #10 and promotes #12, without duplicating #6 in openShifts
  const vmCancelled = buildMyShiftsViewModel({
    applications,
    opportunities,
    qualifications,
    pendingCancelIds: [10],
    profileApproved: true,
    demoMode: true,
    now,
  });
  assert.equal(vmCancelled.nextShift.id, 12);
  assert.equal(vmCancelled.otherShifts.length, 0);
  assert.equal(
    vmCancelled.openShifts.some((o) => o.opportunity_id === 6),
    false
  );
});

test('volunteer dashboard HTML and JS implement My shifts with one-tap actions and Undo', () => {
  assert.match(DASH_HTML, /<title>My shifts - ShelterLink<\/title>/);
  assert.match(DASH_HTML, /<h1>My shifts<\/h1>/);
  assert.match(DASH_HTML, /id="nextShiftCard"/);
  assert.match(DASH_HTML, /id="upcomingShiftsSection"/);
  assert.match(DASH_HTML, /id="openShiftsSection"/);
  assert.match(DASH_HTML, /id="shiftFeedback"[^>]*role="status"/);
  assert.match(DASH_HTML, /id="shiftFeedbackUndo"/);
  assert.match(DASH_HTML, /<details[^>]*id="moreVolunteerInfo"/);

  // Next shift comes before Coming up, Open shifts, and secondary More section
  const nextIdx = DASH_HTML.indexOf('id="nextShiftCard"');
  const upcomingIdx = DASH_HTML.indexOf('id="upcomingShiftsSection"');
  const openIdx = DASH_HTML.indexOf('id="openShiftsSection"');
  const moreIdx = DASH_HTML.indexOf('id="moreVolunteerInfo"');
  assert.ok(nextIdx > 0 && nextIdx < upcomingIdx && upcomingIdx < openIdx && openIdx < moreIdx);

  // Reuses existing booking, check-in, check-out, cancel and swap endpoints
  assert.match(DASH_JS, /requestWithOverlapCheck\('\/applications',\s*\{\s*method:\s*'POST'/s);
  assert.match(DASH_JS, /apiRequest\(`\/applications\/\$\{app\.id\}\/check-in`/);
  assert.match(DASH_JS, /apiRequest\(`\/applications\/\$\{app\.id\}\/check-out`/);
  assert.match(DASH_JS, /apiRequest\(`\/applications\/\$\{appId\}`,\s*\{\s*method:\s*'DELETE'/s);
  assert.match(DASH_JS, /apiRequest\('\/opportunities'/);
  assert.match(DASH_JS, /UNDO_CANCEL_WINDOW_MS/);

  // No window.confirm or modal confirmation for Cancel/Claim/Check in
  assert.doesNotMatch(DASH_JS, /window\.confirm/);
  assert.doesNotMatch(DASH_JS, /Cancel this shift\?/);
});

test('custom.css gives My shifts thumb-sized buttons without gradients or glow', () => {
  const start = CSS.indexOf('SL-NEXT-12:');
  assert.ok(start > 0, 'SL-NEXT-12 CSS block present');
  const block = CSS.slice(start);
  assert.match(block, /\.my-shift-btn\s*\{[^}]*min-height:\s*48px/s);
  assert.match(block, /\.my-shift-actions--hero\s+\.my-shift-btn\s*\{[^}]*min-height:\s*52px/s);
  assert.match(block, /\.shift-feedback-undo\s*\{[^}]*min-height:\s*44px/s);
  assert.doesNotMatch(block, /linear-gradient|radial-gradient|box-shadow:\s*0\s+0\s+\d+px/i);
  assert.doesNotMatch(block, /color:\s*var\(--accent\)\s*;/);
});

test('navConfig labels volunteer home as My shifts on /pages/volunteer/dashboard.html', async () => {
  const { VOLUNTEER_PRIMARY } = await import('../frontend/js/components/navConfig.js');
  assert.equal(VOLUNTEER_PRIMARY[0].id, 'dashboard');
  assert.equal(VOLUNTEER_PRIMARY[0].label, 'My shifts');
  assert.equal(VOLUNTEER_PRIMARY[0].href, '/pages/volunteer/dashboard.html');
});
