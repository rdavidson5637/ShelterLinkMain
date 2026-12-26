'use strict';

// SL-NEXT-16: Visible onboarding pipeline (Applied, Reference, Induction booked,
// Shadow shift, Ready) with plain-word next step, owner, and >3-day nudge flag.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

process.env.NODE_ENV = 'test';

const ROOT = path.join(__dirname, '..');
const mock = require('./helpers/mockDb');

const {
  NUDGE_THRESHOLD_DAYS,
  VISIBLE_PIPELINE_STAGES,
  evaluateApplicantPipeline,
  buildVisiblePipeline,
  toVolunteerSafePipeline,
} = require('../utils/onboardingPipeline');
const Vetting = require('../models/Vetting');
const vettingCtrl = require('../controllers/vettingController');
const emailService = require('../utils/emailService');
const { buildOnboardingNudgePayload } = require('../utils/pushPayloads');
const { bodies } = require('../validation/bodies');

const NOW = new Date('2026-12-04T12:00:00.000Z');
const daysAgo = (days, extraMinutes = 0) =>
  new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000 - extraMinutes * 60 * 1000).toISOString();

function makeRes() {
  const res = { statusCode: 200, body: undefined, locals: {} };
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.json = (body) => {
    res.body = body;
    return res;
  };
  return res;
}

test('VISIBLE_PIPELINE_STAGES defines the five required stages in order', () => {
  assert.deepEqual(
    VISIBLE_PIPELINE_STAGES.map((s) => s.label),
    ['Applied', 'Reference', 'Induction booked', 'Shadow shift', 'Ready']
  );
  assert.deepEqual(
    VISIBLE_PIPELINE_STAGES.map((s) => s.key),
    ['applied', 'reference', 'induction_booked', 'shadow_shift', 'ready']
  );
  assert.equal(NUDGE_THRESHOLD_DAYS, 3);
});

test('evaluateApplicantPipeline walks Applied -> Reference -> Induction booked -> Shadow shift -> Ready with next step and owner', () => {
  // 1a. Applied: no profile yet -> Applicant owns
  const noProfile = evaluateApplicantPipeline(
    {
      user_id: 101,
      first_name: 'Nora',
      last_name: 'Hayes',
      email: 'nora.hayes@example.com',
      created_at: daysAgo(5),
      profile_id: null,
      approved: 0,
    },
    { now: NOW }
  );
  assert.equal(noProfile.visible_stage, 'applied');
  assert.equal(noProfile.visible_stage_label, 'Applied');
  assert.equal(noProfile.owner, 'Applicant');
  assert.equal(noProfile.owner_role, 'applicant');
  assert.match(noProfile.next_step, /profile/i);
  assert.equal(noProfile.needs_nudge, true);
  assert.equal(noProfile.days_in_stage, 5);
  assert.equal(noProfile.can_send_nudge, true);

  // 1b. Applied: profile submitted, waiting for staff approval -> Staff owns
  const awaitingApproval = evaluateApplicantPipeline(
    {
      user_id: 102,
      first_name: 'Liam',
      last_name: 'Doyle',
      email: 'liam.doyle@example.com',
      created_at: daysAgo(6),
      profile_id: 22,
      profile_created_at: daysAgo(4),
      approved: 0,
    },
    { now: NOW }
  );
  assert.equal(awaitingApproval.visible_stage, 'applied');
  assert.equal(awaitingApproval.owner, 'Staff');
  assert.equal(awaitingApproval.owner_role, 'staff');
  assert.match(awaitingApproval.next_step, /approve/i);
  assert.equal(awaitingApproval.needs_nudge, true);
  assert.equal(awaitingApproval.days_in_stage, 4);
  assert.equal(awaitingApproval.can_send_nudge, false);

  // 2a. Reference: nominated referee not yet sent -> Staff owns
  const refPending = evaluateApplicantPipeline(
    {
      user_id: 103,
      first_name: 'Cara',
      last_name: 'Bell',
      email: 'cara.bell@example.com',
      created_at: daysAgo(8),
      profile_id: 23,
      profile_created_at: daysAgo(7),
      approved: 1,
      references_pending: 1,
      reference_pending_since: daysAgo(4),
    },
    { now: NOW }
  );
  assert.equal(refPending.visible_stage, 'reference');
  assert.equal(refPending.visible_stage_label, 'Reference');
  assert.equal(refPending.owner, 'Staff');
  assert.match(refPending.next_step, /send reference request/i);
  assert.equal(refPending.needs_nudge, true);

  // 2b. Reference: email sent, awaiting referee reply -> Referee owns
  const refRequested = evaluateApplicantPipeline(
    {
      user_id: 104,
      first_name: 'Ewan',
      last_name: 'Shaw',
      email: 'ewan.shaw@example.com',
      created_at: daysAgo(10),
      profile_id: 24,
      approved: 1,
      references_requested: 1,
      requested_referee_name: 'Dr Pat Byrne',
      reference_requested_since: daysAgo(5),
    },
    { now: NOW }
  );
  assert.equal(refRequested.visible_stage, 'reference');
  assert.equal(refRequested.owner, 'Referee (Dr Pat Byrne)');
  assert.equal(refRequested.owner_role, 'referee');
  assert.match(refRequested.next_step, /Dr Pat Byrne/);
  assert.equal(refRequested.needs_nudge, true);

  // 2c. Reference flagged unsuitable -> stays in Reference with urgent_review, never Ready
  const refFlagged = evaluateApplicantPipeline(
    {
      user_id: 105,
      first_name: 'Gavin',
      last_name: 'Kerr',
      email: 'gavin.kerr@example.com',
      created_at: daysAgo(10),
      profile_id: 25,
      approved: 1,
      references_received: 1,
      references_suitable: 0,
      references_flagged: 1,
      reference_flagged_since: daysAgo(1),
      clear_checks: 1,
      completed_shifts_count: 1,
    },
    { now: NOW }
  );
  assert.equal(refFlagged.visible_stage, 'reference');
  assert.equal(refFlagged.owner, 'Staff');
  assert.equal(refFlagged.urgent_review, true);
  assert.match(refFlagged.next_step, /flagged reference/i);

  // Volunteer-safe view must NOT leak the confidential suitability flag
  const safeView = toVolunteerSafePipeline(refFlagged);
  assert.equal(safeView.owner, 'Staff');
  assert.doesNotMatch(safeView.next_step, /not suitable|flagged/i);

  // 3a. Induction booked: training gate incomplete -> Applicant owns
  const needsTraining = evaluateApplicantPipeline(
    {
      user_id: 106,
      first_name: 'Mina',
      last_name: 'Cho',
      email: 'mina.cho@example.com',
      created_at: daysAgo(12),
      profile_id: 26,
      approved: 1,
      references_received: 1,
      references_suitable: 1,
      reference_received_at: daysAgo(4),
      training_modules_total: 2,
      training_modules_passed: 1,
    },
    { now: NOW }
  );
  assert.equal(needsTraining.visible_stage, 'induction_booked');
  assert.equal(needsTraining.visible_stage_label, 'Induction booked');
  assert.equal(needsTraining.owner, 'Applicant');
  assert.match(needsTraining.next_step, /1 of 2 passed/i);
  assert.equal(needsTraining.needs_nudge, true);
  assert.equal(needsTraining.can_send_nudge, true);

  // 3b. Induction booked: non-shadow induction checklist open -> Staff owns
  const needsInduction = evaluateApplicantPipeline(
    {
      user_id: 107,
      first_name: 'Rory',
      last_name: 'Quinn',
      email: 'rory.quinn@example.com',
      created_at: daysAgo(12),
      profile_id: 27,
      approved: 1,
      references_received: 1,
      references_suitable: 1,
      reference_received_at: daysAgo(2),
      clear_checks: 1,
      induction_total: 4,
      induction_done: 1,
      induction_non_shadow_total: 3,
      induction_non_shadow_done: 1,
      shadow_checklist_total: 1,
      shadow_checklist_done: 0,
      next_induction_item_title: 'Site tour',
    },
    { now: NOW }
  );
  assert.equal(needsInduction.visible_stage, 'induction_booked');
  assert.equal(needsInduction.owner, 'Staff');
  assert.match(needsInduction.next_step, /Site tour/);
  assert.equal(needsInduction.needs_nudge, false);

  // 4. Shadow shift: induction complete, buddy paired, shadow item unticked -> Buddy owns
  const needsShadow = evaluateApplicantPipeline(
    {
      user_id: 108,
      first_name: 'Sian',
      last_name: 'Walsh',
      email: 'sian.walsh@example.com',
      created_at: daysAgo(15),
      profile_id: 28,
      approved: 1,
      references_received: 1,
      references_suitable: 1,
      clear_checks: 1,
      induction_total: 4,
      induction_done: 3,
      induction_non_shadow_total: 3,
      induction_non_shadow_done: 3,
      shadow_checklist_total: 1,
      shadow_checklist_done: 0,
      buddy_user_id: 3,
      buddy_name: 'Hannah Reid',
      buddy_assigned_at: daysAgo(5),
    },
    { now: NOW }
  );
  assert.equal(needsShadow.visible_stage, 'shadow_shift');
  assert.equal(needsShadow.visible_stage_label, 'Shadow shift');
  assert.equal(needsShadow.owner, 'Buddy (Hannah Reid)');
  assert.equal(needsShadow.owner_role, 'buddy');
  assert.match(needsShadow.next_step, /shadow shift with Hannah Reid/i);
  assert.equal(needsShadow.needs_nudge, true);
  assert.equal(needsShadow.can_send_nudge, true);

  // 5. Ready: all steps done -> Ready, never flagged for nudge
  const readyVol = evaluateApplicantPipeline(
    {
      user_id: 109,
      first_name: 'Sam',
      last_name: 'Brooks',
      email: 'sam.brooks@example.com',
      created_at: daysAgo(80),
      profile_id: 29,
      approved: 1,
      references_received: 1,
      references_suitable: 1,
      clear_checks: 1,
      induction_total: 4,
      induction_done: 4,
      induction_non_shadow_total: 3,
      induction_non_shadow_done: 3,
      shadow_checklist_total: 1,
      shadow_checklist_done: 1,
    },
    { now: NOW }
  );
  assert.equal(readyVol.visible_stage, 'ready');
  assert.equal(readyVol.visible_stage_label, 'Ready');
  assert.equal(readyVol.owner, 'Volunteer');
  assert.equal(readyVol.needs_nudge, false);
  assert.equal(readyVol.can_send_nudge, false);
});

test('3-day nudge threshold only flags steps sitting for strictly more than three days', () => {
  const base = {
    user_id: 201,
    first_name: 'Alex',
    last_name: 'Grant',
    email: 'alex.grant@example.com',
    profile_id: null,
    approved: 0,
  };

  const twoDays = evaluateApplicantPipeline({ ...base, created_at: daysAgo(2) }, { now: NOW });
  assert.equal(twoDays.needs_nudge, false);
  assert.equal(twoDays.waiting_label, '2 days');

  const exactlyThreeDays = evaluateApplicantPipeline({ ...base, created_at: daysAgo(3, 0) }, { now: NOW });
  assert.equal(exactlyThreeDays.needs_nudge, false);
  assert.equal(exactlyThreeDays.waiting_label, '3 days');

  const overThreeDays = evaluateApplicantPipeline({ ...base, created_at: daysAgo(3, 5) }, { now: NOW });
  assert.equal(overThreeDays.needs_nudge, true);
  assert.equal(overThreeDays.waiting_label, 'Over 3 days');

  const sixDays = evaluateApplicantPipeline({ ...base, created_at: daysAgo(6) }, { now: NOW });
  assert.equal(sixDays.needs_nudge, true);
  assert.equal(sixDays.waiting_label, '6 days');
});

test('buildVisiblePipeline groups all 5 stages and sorts stuck/flagged applicants first', () => {
  const result = buildVisiblePipeline(
    [
      {
        user_id: 1,
        first_name: 'Fresh',
        last_name: 'Applicant',
        email: 'fresh@example.com',
        created_at: daysAgo(1),
        profile_id: null,
        approved: 0,
      },
      {
        user_id: 2,
        first_name: 'Stuck',
        last_name: 'Applicant',
        email: 'stuck@example.com',
        created_at: daysAgo(7),
        profile_id: null,
        approved: 0,
      },
      {
        user_id: 3,
        first_name: 'Active',
        last_name: 'Volunteer',
        email: 'active@example.com',
        created_at: daysAgo(60),
        profile_id: 10,
        approved: 1,
        approved_hours_count: 2,
      },
    ],
    { now: NOW }
  );

  assert.equal(result.visible_counts.applied, 2);
  assert.equal(result.visible_counts.ready, 1);
  assert.equal(result.nudges_needed, 1);
  assert.equal(result.in_progress_count, 2);
  assert.equal(result.visible_pipeline.applied[0].user_id, 2, 'stuck applicant sorts ahead of fresh');
});

test('sendOnboardingNudge enforces auth, refuses ready/staff-owned/duplicate nudges, and sends email+push only with SMS skipped', async () => {
  // Unauthenticated -> 401
  const res401 = makeRes();
  await vettingCtrl.sendOnboardingNudge({ params: { userId: '10' }, session: {} }, res401);
  assert.equal(res401.statusCode, 401);

  // Volunteer role -> 403
  const res403 = makeRes();
  await vettingCtrl.sendOnboardingNudge(
    { params: { userId: '10' }, session: { userId: 2, role: 'volunteer' } },
    res403
  );
  assert.equal(res403.statusCode, 403);

  // Applicant-owned overdue step -> 200, audited, SMS disabled/skipped
  const audited = [];
  mock.resetCalls();
  mock.setHandler(async (sql, params) => {
    if (/FROM users u/i.test(sql) && /LEFT JOIN volunteer_profiles/i.test(sql)) {
      return [
        [
          {
            user_id: 10,
            email: 'nora.hayes@example.com',
            first_name: 'Nora',
            last_name: 'Hayes',
            created_at: daysAgo(5),
            profile_id: null,
            approved: 0,
          },
        ],
      ];
    }
    if (/FROM waivers/i.test(sql) || /waiver_acceptances/i.test(sql)) return [[]];
    if (/FROM users\s+WHERE user_id/i.test(sql)) {
      return [
        [
          {
            user_id: 10,
            first_name: 'Nora',
            last_name: 'Hayes',
            email: 'nora.hayes@example.com',
            role: 'volunteer',
          },
        ],
      ];
    }
    if (/FROM push_subscriptions/i.test(sql)) return [[]];
    if (/INSERT INTO audit_log/i.test(sql)) {
      audited.push(params);
      return [{ insertId: 1, affectedRows: 1 }];
    }
    return [[]];
  });

  const resOk = makeRes();
  await vettingCtrl.sendOnboardingNudge(
    { params: { userId: '10' }, body: {}, session: { userId: 1, role: 'admin' } },
    resOk
  );
  assert.equal(resOk.statusCode, 200);
  assert.equal(resOk.body.nudged, true);
  assert.equal(resOk.body.stage, 'applied');
  assert.equal(resOk.body.recipient_role, 'applicant');
  assert.equal(resOk.body.channels.sms.enabled, false);
  assert.equal(resOk.body.channels.sms.skipped, 1);
  assert.equal(audited.length, 1);
  assert.equal(audited[0][1], 'onboarding.pipeline.nudge');

  // Recently nudged within 24h -> 409
  mock.setHandler(async (sql) => {
    if (/FROM users u/i.test(sql) && /LEFT JOIN volunteer_profiles/i.test(sql)) {
      return [
        [
          {
            user_id: 10,
            email: 'nora.hayes@example.com',
            first_name: 'Nora',
            last_name: 'Hayes',
            created_at: daysAgo(5),
            profile_id: null,
            approved: 0,
            last_nudged_at: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
          },
        ],
      ];
    }
    if (/FROM waivers/i.test(sql) || /waiver_acceptances/i.test(sql)) return [[]];
    return [[]];
  });
  const res409 = makeRes();
  await vettingCtrl.sendOnboardingNudge(
    { params: { userId: '10' }, body: {}, session: { userId: 1, role: 'admin' } },
    res409
  );
  assert.equal(res409.statusCode, 409);

  // Ready volunteer -> 400
  mock.setHandler(async (sql) => {
    if (/FROM users u/i.test(sql) && /LEFT JOIN volunteer_profiles/i.test(sql)) {
      return [
        [
          {
            user_id: 11,
            email: 'ready@example.com',
            first_name: 'Sam',
            last_name: 'Brooks',
            created_at: daysAgo(30),
            profile_id: 1,
            approved: 1,
            references_received: 1,
            references_suitable: 1,
            clear_checks: 1,
          },
        ],
      ];
    }
    if (/FROM waivers/i.test(sql) || /waiver_acceptances/i.test(sql)) return [[]];
    return [[]];
  });
  const res400 = makeRes();
  await vettingCtrl.sendOnboardingNudge(
    { params: { userId: '11' }, body: {}, session: { userId: 1, role: 'admin' } },
    res400
  );
  assert.equal(res400.statusCode, 400);
});

test('onboarding nudge email and push payloads escape HTML and use safe same-origin URLs', () => {
  const parts = emailService.buildOnboardingNudge(
    {
      recipientName: '<b>Nora</b>',
      stageLabel: 'Applied',
      nextStep: 'Complete your volunteer profile',
      link: 'https://demo.example.com/pages/volunteer/complete-profile.html',
    },
    { name: 'Crosskennan Demo Shelter', namePlain: 'Crosskennan Demo Shelter', signoff: 'Crosskennan Demo Shelter' }
  );
  assert.match(parts.subject, /Applied/);
  assert.match(parts.html, /&lt;b&gt;Nora&lt;\/b&gt;/);
  assert.doesNotMatch(parts.html, /<b>Nora<\/b>/);
  assert.doesNotMatch(parts.text, /\u2014/); // No em dashes per DESIGN-BRIEF

  const push = buildOnboardingNudgePayload({
    userId: 10,
    stageLabel: 'Shadow shift',
    nextStep: 'Arrange and complete shadow shift with Hannah Reid',
    url: '//evil.example/phish',
  });
  assert.equal(push.url, '/launch', 'protocol-relative URLs must be rejected');
  assert.equal(push.type, 'onboarding_nudge');

  assert.equal(bodies.empty.safeParse({}).success, true);
  assert.equal(bodies.empty.safeParse({ extra: 1 }).success, false);
});

test('frontend onboardingPipelineModel normalises, filters, and builds step bars cleanly', async () => {
  const {
    PIPELINE_STAGES,
    normalisePipelineResponse,
    filterPipelineApplicants,
    buildStageSteps,
    buildEvidenceFacts,
  } = await import('../frontend/js/utils/onboardingPipelineModel.js');

  assert.deepEqual(
    PIPELINE_STAGES.map((s) => s.label),
    ['Applied', 'Reference', 'Induction booked', 'Shadow shift', 'Ready']
  );

  const raw = buildVisiblePipeline(
    [
      {
        user_id: 1,
        first_name: 'Nora',
        last_name: 'Hayes',
        email: 'nora@example.com',
        created_at: daysAgo(5),
        profile_id: null,
        approved: 0,
      },
      {
        user_id: 2,
        first_name: 'Rory',
        last_name: 'Quinn',
        email: 'rory@example.com',
        created_at: daysAgo(8),
        profile_id: 2,
        approved: 1,
        references_pending: 1,
        reference_pending_since: daysAgo(2),
      },
    ],
    { now: NOW }
  );

  const model = normalisePipelineResponse(raw);
  assert.equal(model.summary.total, 2);
  assert.equal(model.summary.nudgesNeeded, 1);
  assert.equal(model.summary.waitingOnStaff, 1);
  assert.equal(model.stuckApplicants.length, 1);
  assert.equal(model.stuckApplicants[0].user_id, 1);

  assert.equal(filterPipelineApplicants(model.applicants, { nudgeOnly: true }).length, 1);
  assert.equal(filterPipelineApplicants(model.applicants, { owner: 'staff' }).length, 1);
  assert.equal(filterPipelineApplicants(model.applicants, { stage: 'reference' }).length, 1);
  assert.equal(filterPipelineApplicants(model.applicants, { query: 'nora' }).length, 1);

  const steps = buildStageSteps(2, 'induction_booked');
  assert.deepEqual(
    steps.map((s) => s.state),
    ['done', 'done', 'current', 'upcoming', 'upcoming']
  );

  const facts = buildEvidenceFacts(model.applicants[1]);
  assert.ok(facts.some((f) => /1 referee ready to send/i.test(f)));
});

test('onboarding page markup, Today quick link, and CSS follow DESIGN-BRIEF guardrails', () => {
  const html = fs.readFileSync(path.join(ROOT, 'frontend/pages/admin/onboarding.html'), 'utf8');
  const dashboardHtml = fs.readFileSync(path.join(ROOT, 'frontend/pages/admin/dashboard.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'frontend/public/css/custom.css'), 'utf8');

  assert.match(html, /<body class="staff-app">/);
  assert.match(html, /Applied, Reference, Induction booked, Shadow shift, and Ready/);
  assert.match(html, /id="nudgePanel"/);
  assert.match(html, /id="stageStrip"/);
  assert.match(html, /id="pipelineSections"/);
  assert.match(dashboardHtml, /href="\/pages\/admin\/onboarding\.html"/);

  const onboardingCssStart = css.indexOf('Visible Onboarding Pipeline (SL-NEXT-16)');
  assert.ok(onboardingCssStart > 0, 'expected onboarding pipeline CSS block');
  const onboardingCss = css.slice(onboardingCssStart);
  assert.doesNotMatch(onboardingCss, /linear-gradient|radial-gradient|box-shadow:\s*0\s+0\s+\d+px/i);
});

test('getOnboardingPipeline returns enriched visible pipeline alongside legacy stages', async () => {
  mock.resetCalls();
  mock.setHandler(async (sql) => {
    if (/FROM users u/i.test(sql) && /LEFT JOIN volunteer_profiles/i.test(sql)) {
      return [
        [
          {
            user_id: 31,
            email: 'stuck@example.com',
            first_name: 'Tara',
            last_name: 'Nolan',
            phone: null,
            created_at: daysAgo(6),
            profile_id: 31,
            profile_created_at: daysAgo(5),
            approved: 0,
          },
          {
            user_id: 32,
            email: 'ready@example.com',
            first_name: 'Sam',
            last_name: 'Brooks',
            phone: null,
            created_at: daysAgo(40),
            profile_id: 32,
            approved: 1,
            references_received: 1,
            references_suitable: 1,
            clear_checks: 1,
          },
        ],
      ];
    }
    if (/FROM waivers/i.test(sql) || /waiver_acceptances/i.test(sql)) return [[]];
    return [[]];
  });

  mock.resetCalls();
  const result = await Vetting.getOnboardingPipeline({ now: NOW });
  assert.equal(mock.calls.filter((c) => /FROM waivers w/.test(c.sql)).length, 1, 'waivers are counted in one query, not one a person');
  assert.equal(result.visible_stages.length, 5);
  assert.equal(result.visible_counts.applied, 1);
  assert.equal(result.visible_counts.ready, 1);
  assert.equal(result.nudges_needed, 1);
  assert.equal(result.applicants.find((a) => a.user_id === 31).needs_nudge, true);
  assert.equal(result.applicants.find((a) => a.user_id === 31).owner, 'Staff');
  assert.equal(result.applicants.find((a) => a.user_id === 32).visible_stage, 'ready');
});
