'use strict';

const { schemeName } = require('./vettingScheme');

/**
 * Visible onboarding pipeline (SL-NEXT-16).
 *
 * Reuses existing application/profile, waiver, reference, background check,
 * induction checklist, induction/shadow shift & event booking, buddy pairing,
 * and training-gate records without rebuilding the underlying onboarding tables.
 *
 * Five visible stages in order:
 *   1. applied          ("Applied")
 *   2. reference        ("Reference")
 *   3. induction_booked ("Induction booked")
 *   4. shadow_shift     ("Shadow shift")
 *   5. ready            ("Ready")
 *
 * Any non-ready step sitting for more than 3 days (> 72 hours) is flagged
 * for a nudge (`needs_nudge = true`).
 */

const NUDGE_THRESHOLD_DAYS = 3;
const DAY_MS = 24 * 60 * 60 * 1000;
const NUDGE_THRESHOLD_MS = NUDGE_THRESHOLD_DAYS * DAY_MS;
const NUDGE_COOLDOWN_HOURS = 24;
const NUDGE_COOLDOWN_MS = NUDGE_COOLDOWN_HOURS * 60 * 60 * 1000;

const VISIBLE_PIPELINE_STAGES = Object.freeze([
  Object.freeze({
    key: 'applied',
    label: 'Applied',
    description: 'Signed up or waiting for profile review.',
  }),
  Object.freeze({
    key: 'reference',
    label: 'Reference',
    description: 'Referee nomination, request, or staff review.',
  }),
  Object.freeze({
    key: 'induction_booked',
    label: 'Induction booked',
    description: 'Waiver, training gate, background check, or site induction.',
  }),
  Object.freeze({
    key: 'shadow_shift',
    label: 'Shadow shift',
    description: 'Buddy pairing or supervised first shift.',
  }),
  Object.freeze({
    key: 'ready',
    label: 'Ready',
    description: 'Cleared to claim open shifts.',
  }),
]);

const VISIBLE_STAGE_KEYS = Object.freeze(VISIBLE_PIPELINE_STAGES.map((s) => s.key));
const STAGE_MAP = new Map(VISIBLE_PIPELINE_STAGES.map((s, index) => [s.key, { ...s, index }]));

function toTimestampMs(value) {
  if (!value) return null;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  const str = String(value).trim();
  if (!str) return null;
  // Normalise plain Postgres timestamps ("YYYY-MM-DD HH:MM:SS") as UTC when no zone given
  const normalised = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(str)
    ? `${str.replace(' ', 'T')}Z`
    : /^\d{4}-\d{2}-\d{2}$/.test(str)
      ? `${str}T00:00:00Z`
      : str;
  const ms = Date.parse(normalised);
  return Number.isFinite(ms) ? ms : null;
}

function toIsoOrNull(value) {
  const ms = toTimestampMs(value);
  return ms == null ? null : new Date(ms).toISOString();
}

function firstValidTimestamp(...candidates) {
  for (const candidate of candidates) {
    const iso = toIsoOrNull(candidate);
    if (iso) return iso;
  }
  return null;
}

function formatShortDate(value) {
  const iso = toIsoOrNull(value);
  if (!iso) return '';
  const dt = new Date(iso);
  return dt.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
}

function computeWaiting(stageSinceIso, now, isReady) {
  if (isReady || !stageSinceIso) {
    return {
      stage_since: stageSinceIso || null,
      days_in_stage: 0,
      hours_in_stage: 0,
      needs_nudge: false,
      waiting_label: isReady ? 'Complete' : 'Just started',
    };
  }
  const nowMs = now instanceof Date ? now.getTime() : toTimestampMs(now) || Date.now();
  const sinceMs = toTimestampMs(stageSinceIso);
  if (sinceMs == null) {
    return {
      stage_since: null,
      days_in_stage: 0,
      hours_in_stage: 0,
      needs_nudge: false,
      waiting_label: 'Just started',
    };
  }
  const ageMs = Math.max(0, nowMs - sinceMs);
  const hours = Math.floor(ageMs / (60 * 60 * 1000));
  const days = Math.floor(ageMs / DAY_MS);
  const needsNudge = ageMs > NUDGE_THRESHOLD_MS;

  let waitingLabel;
  if (days === 0) {
    waitingLabel = hours < 1 ? 'Today' : `${hours}h`;
  } else if (days === 1) {
    waitingLabel = '1 day';
  } else if (needsNudge && days === NUDGE_THRESHOLD_DAYS) {
    waitingLabel = 'Over 3 days';
  } else {
    waitingLabel = `${days} days`;
  }

  return {
    stage_since: stageSinceIso,
    days_in_stage: days,
    hours_in_stage: hours,
    needs_nudge: needsNudge,
    waiting_label: waitingLabel,
  };
}

function buildDisplayName(row) {
  const full = `${row.first_name || ''} ${row.last_name || ''}`.trim();
  return full || row.name || row.email || `Volunteer #${row.user_id}`;
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Classify a single volunteer into one of the 5 visible onboarding stages,
 * determine the plain-word next step, owner, reason, waiting duration, and
 * whether the step has sat for more than three days (`needs_nudge`).
 */
function evaluateApplicantPipeline(raw = {}, { now = new Date(), vettingScheme = 'either' } = {}) {
  // Scheme name follows the shelter's location (SL-NEXT-20); labels only.
  const scheme = schemeName(vettingScheme);
  const nowDate = now instanceof Date ? now : new Date(now);
  const nowMs = nowDate.getTime();

  const userId = Number(raw.user_id);
  const hasProfile = raw.has_profile != null ? Boolean(raw.has_profile) : raw.profile_id != null;
  const approved = raw.approved === true || Number(raw.approved) === 1;

  const pendingWaiverCount = num(raw.pending_waiver_count);

  const refsPending = num(raw.references_pending);
  const refsRequested = num(raw.references_requested);
  const refsReceived = num(raw.references_received);
  const refsFlagged = num(raw.references_flagged);
  const refsSuitable =
    raw.references_suitable != null
      ? num(raw.references_suitable)
      : Math.max(0, refsReceived - refsFlagged);
  const refsDeclined = num(raw.references_declined);
  const refsExpired = num(raw.references_expired);
  const refsTotal = refsPending + refsRequested + refsReceived + refsDeclined + refsExpired;
  const requestedRefereeName = raw.requested_referee_name
    ? String(raw.requested_referee_name).trim()
    : null;

  const clearChecks = num(raw.clear_checks != null ? raw.clear_checks : raw.has_clear_background_check ? 1 : 0);
  const pendingChecks = num(raw.pending_checks);
  const flaggedChecks = num(raw.flagged_checks);

  const inductionTotal = num(raw.induction_total);
  const inductionDone = num(raw.induction_done);
  const inductionNonShadowTotal =
    raw.induction_non_shadow_total != null ? num(raw.induction_non_shadow_total) : inductionTotal;
  const inductionNonShadowDone =
    raw.induction_non_shadow_done != null ? num(raw.induction_non_shadow_done) : inductionDone;
  const shadowChecklistTotal = num(raw.shadow_checklist_total);
  const shadowChecklistDone = num(raw.shadow_checklist_done);
  const nextInductionItemTitle = raw.next_induction_item_title
    ? String(raw.next_induction_item_title).trim()
    : null;

  const inductionEventBooked = Boolean(raw.induction_event_booked);
  const inductionShiftBooked = Boolean(raw.induction_shift_booked);
  const inductionShiftCompleted = Boolean(raw.induction_shift_completed);
  const inductionDateIso = firstValidTimestamp(raw.induction_event_date, raw.induction_shift_date);
  const inductionBookedAt = firstValidTimestamp(
    raw.induction_event_signed_up_at,
    raw.induction_shift_applied_at
  );

  const shadowShiftBooked = Boolean(raw.shadow_shift_booked);
  const shadowShiftCompleted = Boolean(raw.shadow_shift_completed);
  const shadowShiftDateIso = toIsoOrNull(raw.shadow_shift_date);
  const shadowShiftAppliedAt = toIsoOrNull(raw.shadow_shift_applied_at);

  const completedShiftsCount = num(raw.completed_shifts_count);
  const approvedHoursCount = num(raw.approved_hours_count);

  const buddyUserId = raw.buddy_user_id != null ? Number(raw.buddy_user_id) : null;
  const buddyName = raw.buddy_name ? String(raw.buddy_name).trim() : null;
  const buddyAssignedAt = toIsoOrNull(raw.buddy_assigned_at);

  const trainingTotal = num(raw.training_modules_total);
  const trainingPassed = num(raw.training_modules_passed);
  const activeQualificationsCount = num(raw.active_qualifications_count);

  const createdAt = toIsoOrNull(raw.created_at);
  const profileCreatedAt = toIsoOrNull(raw.profile_created_at);
  const refPendingSince = toIsoOrNull(raw.reference_pending_since);
  const refRequestedSince = toIsoOrNull(raw.reference_requested_since);
  const refFlaggedSince = toIsoOrNull(raw.reference_flagged_since);
  const refReceivedAt = toIsoOrNull(raw.reference_received_at);
  const latestRefAt = toIsoOrNull(raw.latest_reference_at);
  const latestCheckAt = toIsoOrNull(raw.latest_check_at);
  const latestInductionAt = toIsoOrNull(raw.latest_induction_at);
  const latestNonShadowInductionAt = toIsoOrNull(raw.latest_non_shadow_induction_at);
  const latestTrainingAt = toIsoOrNull(raw.latest_training_at);
  const lastNudgedAt = toIsoOrNull(raw.last_nudged_at);

  const lastNudgeMs = toTimestampMs(lastNudgedAt);
  const recentlyNudged =
    lastNudgeMs != null && nowMs - lastNudgeMs >= 0 && nowMs - lastNudgeMs < NUDGE_COOLDOWN_MS;

  // Established active volunteers (approved, already worked shifts or logged approved
  // hours, and with no flagged/pending/requested references) are treated as having
  // cleared historic vetting unless an active induction checklist or training gate
  // is still incomplete.
  const isEstablishedActive =
    hasProfile &&
    approved &&
    refsFlagged === 0 &&
    refsPending === 0 &&
    refsRequested === 0 &&
    flaggedChecks === 0 &&
    (completedShiftsCount > 0 || approvedHoursCount > 0);

  const volunteerHref = `/pages/admin/volunteers.html?user=${encodeURIComponent(userId)}`;

  let visibleStage = 'ready';
  let nextStep = 'Cleared to claim open shifts';
  let volunteerNextStep = 'You are cleared to claim open shifts';
  let owner = 'Volunteer';
  let ownerRole = 'volunteer';
  let reason = 'All onboarding steps complete';
  let stageSince = firstValidTimestamp(
    latestInductionAt,
    latestTrainingAt,
    latestCheckAt,
    refReceivedAt,
    profileCreatedAt,
    createdAt
  );
  let actionLabel = 'Open volunteer';
  let actionHref = volunteerHref;
  let urgentReview = false;
  let nudgeTargetPath = '/pages/volunteer/dashboard.html';

  // ---------------------------------------------------------------------------
  // Stage 1: Applied
  // ---------------------------------------------------------------------------
  if (!hasProfile) {
    visibleStage = 'applied';
    nextStep = 'Complete volunteer profile and emergency contact';
    volunteerNextStep = 'Complete your volunteer profile and emergency contact details';
    owner = 'Applicant';
    ownerRole = 'applicant';
    reason = 'Account created, volunteer profile not yet submitted';
    stageSince = createdAt;
    actionLabel = 'Open volunteer';
    nudgeTargetPath = '/pages/volunteer/complete-profile.html';
  } else if (!approved) {
    visibleStage = 'applied';
    nextStep = 'Review application and approve volunteer profile';
    volunteerNextStep = 'Staff are reviewing your volunteer application';
    owner = 'Staff';
    ownerRole = 'staff';
    reason = 'Profile submitted, waiting for staff approval';
    stageSince = firstValidTimestamp(profileCreatedAt, createdAt);
    actionLabel = 'Review profile';
  }
  // ---------------------------------------------------------------------------
  // Stage 2: Reference
  // ---------------------------------------------------------------------------
  else if (refsFlagged > 0) {
    visibleStage = 'reference';
    nextStep = 'Review flagged reference before clearing applicant';
    // Never leak confidential referee suitability flags to the applicant
    volunteerNextStep = 'Staff are reviewing your reference';
    owner = 'Staff';
    ownerRole = 'staff';
    reason = 'A referee marked the applicant as not suitable';
    stageSince = firstValidTimestamp(refFlaggedSince, latestRefAt, profileCreatedAt, createdAt);
    actionLabel = 'Review reference';
    urgentReview = true;
  } else if (refsSuitable === 0 && !isEstablishedActive) {
    visibleStage = 'reference';
    if (refsPending > 0) {
      nextStep =
        refsPending === 1
          ? 'Send reference request to nominated referee'
          : `Send reference requests to ${refsPending} nominated referees`;
      volunteerNextStep = 'Staff will send your reference request soon';
      owner = 'Staff';
      ownerRole = 'staff';
      reason =
        refsPending === 1
          ? '1 referee nominated, email request not sent yet'
          : `${refsPending} referees nominated, email requests not sent yet`;
      stageSince = firstValidTimestamp(refPendingSince, latestRefAt, profileCreatedAt, createdAt);
      actionLabel = 'Send reference';
    } else if (refsRequested > 0) {
      const refLabel = requestedRefereeName ? ` (${requestedRefereeName})` : '';
      nextStep = requestedRefereeName
        ? `Chase ${requestedRefereeName} for confidential reference response`
        : 'Wait for referee response or follow up if overdue';
      volunteerNextStep = 'Waiting for your referee to reply to the reference email';
      owner = `Referee${refLabel}`;
      ownerRole = 'referee';
      reason =
        refsRequested === 1
          ? 'Reference email sent, awaiting referee reply'
          : `${refsRequested} reference emails sent, awaiting reply`;
      stageSince = firstValidTimestamp(refRequestedSince, latestRefAt, profileCreatedAt, createdAt);
      actionLabel = 'Open references';
    } else if (refsDeclined > 0 || refsExpired > 0) {
      nextStep =
        refsDeclined > 0
          ? 'Ask applicant to nominate an alternative referee'
          : 'Resend expired reference request or ask for another referee';
      volunteerNextStep = 'Please add another referee on your profile page';
      owner = refsDeclined > 0 ? 'Applicant' : 'Staff';
      ownerRole = refsDeclined > 0 ? 'applicant' : 'staff';
      reason =
        refsDeclined > 0
          ? 'Previous referee declined to provide a reference'
          : 'Reference request link expired before a reply was received';
      stageSince = firstValidTimestamp(latestRefAt, profileCreatedAt, createdAt);
      actionLabel = 'Open references';
      nudgeTargetPath = '/pages/volunteer/complete-profile.html';
    } else {
      nextStep = 'Add referee contact details on volunteer profile';
      volunteerNextStep = 'Add a referee name and email on your profile page';
      owner = 'Applicant';
      ownerRole = 'applicant';
      reason = refsTotal === 0 ? 'No referee nominated yet' : 'Reference still needed';
      stageSince = firstValidTimestamp(profileCreatedAt, createdAt);
      actionLabel = 'Open references';
      nudgeTargetPath = '/pages/volunteer/complete-profile.html';
    }
  }
  // ---------------------------------------------------------------------------
  // Stage 3: Induction booked (waiver, training gate, background check, induction)
  // ---------------------------------------------------------------------------
  else if (pendingWaiverCount > 0) {
    visibleStage = 'induction_booked';
    nextStep =
      pendingWaiverCount === 1
        ? 'Sign required shelter waiver'
        : `Sign ${pendingWaiverCount} required shelter waivers`;
    volunteerNextStep = nextStep;
    owner = 'Applicant';
    ownerRole = 'applicant';
    reason = 'Required shelter waiver not yet signed';
    stageSince = firstValidTimestamp(refReceivedAt, profileCreatedAt, createdAt);
    actionLabel = 'Open volunteer';
    nudgeTargetPath = '/pages/volunteer/dashboard.html';
  } else if (flaggedChecks > 0) {
    visibleStage = 'induction_booked';
    nextStep = `Review flagged ${scheme} check`;
    volunteerNextStep = 'Staff are reviewing your background check';
    owner = 'Staff';
    ownerRole = 'staff';
    reason = 'Background check flagged for staff review';
    stageSince = firstValidTimestamp(latestCheckAt, refReceivedAt, profileCreatedAt, createdAt);
    actionLabel = 'Review check';
    urgentReview = true;
  } else if (trainingTotal > 0 && trainingPassed < trainingTotal) {
    const remaining = trainingTotal - trainingPassed;
    visibleStage = 'induction_booked';
    nextStep = `Complete required online training (${trainingPassed} of ${trainingTotal} passed)`;
    volunteerNextStep = `Complete ${remaining} remaining training module${remaining === 1 ? '' : 's'}`;
    owner = 'Applicant';
    ownerRole = 'applicant';
    reason = `Training gate incomplete (${trainingPassed}/${trainingTotal} passed)`;
    stageSince = firstValidTimestamp(latestTrainingAt, refReceivedAt, profileCreatedAt, createdAt);
    actionLabel = 'Open volunteer';
    nudgeTargetPath = '/pages/volunteer/training.html';
  } else if (
    (inductionEventBooked || (inductionShiftBooked && !inductionShiftCompleted)) &&
    (inductionNonShadowTotal === 0 || inductionNonShadowDone < inductionNonShadowTotal)
  ) {
    visibleStage = 'induction_booked';
    const dateText = formatShortDate(inductionDateIso);
    const inductionDateMs = toTimestampMs(inductionDateIso);
    const sessionPassed = inductionDateMs != null && inductionDateMs < nowMs;
    if (sessionPassed) {
      nextStep = 'Record induction attendance and tick off checklist items';
      volunteerNextStep = 'Staff are recording your induction completion';
      owner = 'Staff';
      ownerRole = 'staff';
      reason = dateText
        ? `Induction session on ${dateText} has passed, checklist not ticked`
        : 'Induction session passed, checklist not yet ticked';
      stageSince = firstValidTimestamp(inductionDateIso, inductionBookedAt, refReceivedAt, createdAt);
      actionLabel = 'Tick induction';
    } else {
      nextStep = dateText
        ? `Attend booked induction on ${dateText}`
        : 'Attend booked induction session';
      volunteerNextStep = nextStep;
      owner = 'Applicant';
      ownerRole = 'applicant';
      reason = dateText ? `Induction booked for ${dateText}` : 'Induction session booked';
      stageSince = firstValidTimestamp(inductionBookedAt, refReceivedAt, profileCreatedAt, createdAt);
      actionLabel = 'Tick induction';
      nudgeTargetPath = '/pages/volunteer/dashboard.html';
    }
  } else if (inductionNonShadowTotal > 0 && inductionNonShadowDone < inductionNonShadowTotal) {
    const remaining = inductionNonShadowTotal - inductionNonShadowDone;
    visibleStage = 'induction_booked';
    nextStep = nextInductionItemTitle
      ? `Book induction and complete "${nextInductionItemTitle}"`
      : `Book induction and tick off ${remaining} checklist item${remaining === 1 ? '' : 's'}`;
    volunteerNextStep = 'Staff will arrange your shelter induction session';
    owner = 'Staff';
    ownerRole = 'staff';
    reason = `Induction checklist ${inductionNonShadowDone} of ${inductionNonShadowTotal} complete`;
    stageSince = firstValidTimestamp(
      latestNonShadowInductionAt,
      latestTrainingAt,
      refReceivedAt,
      profileCreatedAt,
      createdAt
    );
    actionLabel = 'Tick induction';
  } else if (pendingChecks > 0 && clearChecks === 0) {
    visibleStage = 'induction_booked';
    nextStep = `Record ${scheme} check outcome once received`;
    volunteerNextStep = `Waiting for your ${scheme} check to clear`;
    owner = 'Staff';
    ownerRole = 'staff';
    reason = 'Background check requested or pending';
    stageSince = firstValidTimestamp(latestCheckAt, refReceivedAt, profileCreatedAt, createdAt);
    actionLabel = 'Update check';
  } else if (clearChecks === 0 && !isEstablishedActive && !shadowShiftBooked && !buddyUserId) {
    visibleStage = 'induction_booked';
    nextStep = `Book induction and record clear ${scheme} check`;
    volunteerNextStep = 'Staff will arrange your induction and background check';
    owner = 'Staff';
    ownerRole = 'staff';
    reason = 'Reference received; induction and background check not recorded yet';
    stageSince = firstValidTimestamp(
      latestTrainingAt,
      latestCheckAt,
      refReceivedAt,
      profileCreatedAt,
      createdAt
    );
    actionLabel = 'Update check';
  }
  // ---------------------------------------------------------------------------
  // Stage 4: Shadow shift
  // ---------------------------------------------------------------------------
  else if (
    (shadowChecklistTotal > 0 && shadowChecklistDone < shadowChecklistTotal) ||
    (shadowShiftBooked && !shadowShiftCompleted) ||
    (buddyUserId != null &&
      completedShiftsCount === 0 &&
      approvedHoursCount === 0 &&
      shadowChecklistDone === 0 &&
      !shadowShiftCompleted)
  ) {
    visibleStage = 'shadow_shift';
    const shadowDateText = formatShortDate(shadowShiftDateIso);
    const shadowDateMs = toTimestampMs(shadowShiftDateIso);
    const shadowPassed = shadowDateMs != null && shadowDateMs < nowMs;

    if (shadowShiftBooked && !shadowShiftCompleted && shadowPassed) {
      nextStep = 'Confirm shadow shift attendance and sign off volunteer as ready';
      volunteerNextStep = 'Staff are signing off your completed shadow shift';
      owner = 'Staff';
      ownerRole = 'staff';
      reason = shadowDateText
        ? `Shadow shift on ${shadowDateText} has passed, awaiting sign-off`
        : 'Shadow shift passed, awaiting staff sign-off';
      stageSince = firstValidTimestamp(shadowShiftDateIso, shadowShiftAppliedAt, buddyAssignedAt, latestNonShadowInductionAt, refReceivedAt, createdAt);
      actionLabel = 'Sign off shadow';
    } else if (shadowShiftBooked && !shadowShiftCompleted) {
      nextStep = shadowDateText
        ? `Complete booked shadow shift on ${shadowDateText}${buddyName ? ` with ${buddyName}` : ''}`
        : `Complete booked shadow shift${buddyName ? ` with ${buddyName}` : ''}`;
      volunteerNextStep = nextStep;
      owner = buddyName ? `Buddy (${buddyName})` : 'Applicant';
      ownerRole = buddyName ? 'buddy' : 'applicant';
      reason = shadowDateText ? `Shadow shift booked for ${shadowDateText}` : 'Shadow shift booked';
      stageSince = firstValidTimestamp(shadowShiftAppliedAt, buddyAssignedAt, latestNonShadowInductionAt, refReceivedAt, createdAt);
      actionLabel = 'Open volunteer';
      nudgeTargetPath = '/pages/volunteer/dashboard.html';
    } else if (buddyUserId != null) {
      nextStep = buddyName
        ? `Arrange and complete shadow shift with ${buddyName}`
        : 'Arrange and complete shadow shift with assigned buddy';
      volunteerNextStep = nextStep;
      owner = buddyName ? `Buddy (${buddyName})` : 'Buddy';
      ownerRole = 'buddy';
      reason = buddyName
        ? `Paired with buddy ${buddyName}, shadow shift not yet signed off`
        : 'Buddy paired, shadow shift not yet signed off';
      stageSince = firstValidTimestamp(
        buddyAssignedAt,
        latestNonShadowInductionAt,
        latestTrainingAt,
        refReceivedAt,
        profileCreatedAt,
        createdAt
      );
      actionLabel = 'Sign off shadow';
      nudgeTargetPath = '/pages/volunteer/dashboard.html';
    } else {
      nextStep = 'Pair a buddy and book first shadow shift';
      volunteerNextStep = 'Staff will pair you with a buddy for your shadow shift';
      owner = 'Staff';
      ownerRole = 'staff';
      reason = 'Induction complete, shadow shift not yet booked';
      stageSince = firstValidTimestamp(
        latestNonShadowInductionAt,
        latestTrainingAt,
        refReceivedAt,
        profileCreatedAt,
        createdAt
      );
      actionLabel = 'Pair buddy';
    }
  }
  // ---------------------------------------------------------------------------
  // Stage 5: Ready
  // ---------------------------------------------------------------------------
  else {
    visibleStage = 'ready';
    nextStep = 'Cleared to claim open shifts';
    volunteerNextStep = 'You are cleared to claim open shifts';
    owner = 'Volunteer';
    ownerRole = 'volunteer';
    reason = 'All onboarding steps complete';
    stageSince = firstValidTimestamp(
      latestInductionAt,
      latestTrainingAt,
      latestCheckAt,
      refReceivedAt,
      profileCreatedAt,
      createdAt
    );
    actionLabel = 'Open volunteer';
  }

  const stageMeta = STAGE_MAP.get(visibleStage) || STAGE_MAP.get('applied');
  const waiting = computeWaiting(stageSince, nowDate, visibleStage === 'ready');

  // Nudge button sends an email/push to a shelter user (applicant or buddy) on explicit click.
  const canSendNudge =
    visibleStage !== 'ready' && (ownerRole === 'applicant' || ownerRole === 'buddy');

  return {
    user_id: userId,
    name: buildDisplayName(raw),
    first_name: raw.first_name || null,
    last_name: raw.last_name || null,
    email: raw.email || null,
    phone: raw.phone || null,
    created_at: createdAt,
    visible_stage: visibleStage,
    visible_stage_label: stageMeta.label,
    stage_index: stageMeta.index,
    next_step: nextStep,
    volunteer_next_step: volunteerNextStep,
    owner,
    owner_role: ownerRole,
    reason,
    stage_since: waiting.stage_since,
    days_in_stage: waiting.days_in_stage,
    hours_in_stage: waiting.hours_in_stage,
    waiting_label: waiting.waiting_label,
    needs_nudge: waiting.needs_nudge,
    urgent_review: urgentReview,
    can_send_nudge: canSendNudge,
    nudge_target_path: nudgeTargetPath,
    last_nudged_at: lastNudgedAt,
    recently_nudged: recentlyNudged,
    action_label: actionLabel,
    action_href: actionHref,
    buddy_user_id: buddyUserId,
    buddy_name: buddyName,
    evidence: {
      profile_complete: hasProfile,
      approved,
      pending_waiver_count: pendingWaiverCount,
      references_pending: refsPending,
      references_requested: refsRequested,
      references_received: refsReceived,
      references_suitable: refsSuitable,
      references_flagged: refsFlagged,
      clear_checks: clearChecks,
      pending_checks: pendingChecks,
      flagged_checks: flaggedChecks,
      induction_done: inductionDone,
      induction_total: inductionTotal,
      training_passed: trainingPassed,
      training_total: trainingTotal,
      shadow_booked: shadowShiftBooked,
      shadow_completed: shadowShiftCompleted || shadowChecklistDone > 0,
      completed_shifts_count: completedShiftsCount,
      active_qualifications_count: activeQualificationsCount,
      buddy_name: buddyName,
    },
  };
}

/**
 * Group evaluated applicants into the 5 visible pipeline stages, sorted so
 * stuck/flagged applicants surface at the top of each stage.
 */
function buildVisiblePipeline(rawApplicants = [], { now = new Date(), vettingScheme = 'either' } = {}) {
  const evaluated = (Array.isArray(rawApplicants) ? rawApplicants : []).map((row) =>
    evaluateApplicantPipeline(row, { now, vettingScheme })
  );

  const byStage = Object.fromEntries(VISIBLE_STAGE_KEYS.map((key) => [key, []]));
  for (const item of evaluated) {
    byStage[item.visible_stage].push(item);
  }

  for (const key of VISIBLE_STAGE_KEYS) {
    byStage[key].sort((a, b) => {
      if (a.urgent_review !== b.urgent_review) return a.urgent_review ? -1 : 1;
      if (a.needs_nudge !== b.needs_nudge) return a.needs_nudge ? -1 : 1;
      if (key !== 'ready' && a.hours_in_stage !== b.hours_in_stage) {
        return b.hours_in_stage - a.hours_in_stage;
      }
      return String(a.name || '').localeCompare(String(b.name || ''));
    });
  }

  const orderedApplicants = VISIBLE_STAGE_KEYS.flatMap((key) => byStage[key]);
  const counts = Object.fromEntries(VISIBLE_STAGE_KEYS.map((key) => [key, byStage[key].length]));
  const nudgesNeeded = orderedApplicants.filter((item) => item.needs_nudge).length;
  const waitingOnStaffCount = orderedApplicants.filter(
    (item) => item.visible_stage !== 'ready' && item.owner_role === 'staff'
  ).length;

  return {
    visible_stages: VISIBLE_PIPELINE_STAGES,
    visible_counts: counts,
    visible_pipeline: byStage,
    applicants: orderedApplicants,
    nudge_threshold_days: NUDGE_THRESHOLD_DAYS,
    nudges_needed: nudgesNeeded,
    waiting_on_staff_count: waitingOnStaffCount,
    in_progress_count: orderedApplicants.length - counts.ready,
    ready_count: counts.ready,
  };
}

/**
 * Build a volunteer-safe view of their own pipeline progress (never exposes
 * referee comments, internal flags, or other volunteers).
 */
function toVolunteerSafePipeline(entry) {
  if (!entry) return null;
  const safeOwner = entry.urgent_review ? 'Staff' : entry.owner;
  return {
    stage: entry.visible_stage,
    stage_label: entry.visible_stage_label,
    stage_index: entry.stage_index,
    next_step: entry.volunteer_next_step || entry.next_step,
    owner: safeOwner,
    owner_role: entry.urgent_review ? 'staff' : entry.owner_role,
    waiting_label: entry.waiting_label,
    stages: VISIBLE_PIPELINE_STAGES.map((stage, index) => ({
      key: stage.key,
      label: stage.label,
      state:
        entry.visible_stage === 'ready'
          ? 'done'
          : index < entry.stage_index
            ? 'done'
            : index === entry.stage_index
              ? 'current'
              : 'upcoming',
    })),
  };
}

module.exports = {
  NUDGE_THRESHOLD_DAYS,
  NUDGE_THRESHOLD_MS,
  NUDGE_COOLDOWN_HOURS,
  VISIBLE_PIPELINE_STAGES,
  VISIBLE_STAGE_KEYS,
  evaluateApplicantPipeline,
  buildVisiblePipeline,
  toVolunteerSafePipeline,
};
