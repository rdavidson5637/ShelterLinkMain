/**
 * Pure view-model helpers for the visible onboarding pipeline (SL-NEXT-16).
 * Shared between frontend/js/admin/onboarding.js, volunteer dashboard, and unit tests.
 */

import { schemeName } from './vettingScheme.js';

export const PIPELINE_STAGES = [
  {
    key: 'applied',
    number: 1,
    label: 'Applied',
    description: 'Signed up or waiting for profile review.',
  },
  {
    key: 'reference',
    number: 2,
    label: 'Reference',
    description: 'Referee nomination, request, or staff review.',
  },
  {
    key: 'induction_booked',
    number: 3,
    label: 'Induction booked',
    description: 'Waiver, training gate, background check, or site induction.',
  },
  {
    key: 'shadow_shift',
    number: 4,
    label: 'Shadow shift',
    description: 'Buddy pairing or supervised first shift.',
  },
  {
    key: 'ready',
    number: 5,
    label: 'Ready',
    description: 'Cleared to claim open shifts.',
  },
];

export const STAGE_KEYS = PIPELINE_STAGES.map((s) => s.key);

export const OWNER_FILTERS = [
  { value: 'all', label: 'All owners' },
  { value: 'staff', label: 'Staff' },
  { value: 'applicant', label: 'Applicant' },
  { value: 'referee', label: 'Referee' },
  { value: 'buddy', label: 'Buddy' },
  { value: 'volunteer', label: 'Volunteer' },
];

export function applicantDisplayName(applicant) {
  if (!applicant) return 'Volunteer';
  if (applicant.name && String(applicant.name).trim()) return String(applicant.name).trim();
  const full = `${applicant.first_name || ''} ${applicant.last_name || ''}`.trim();
  return full || applicant.email || `Volunteer #${applicant.user_id}`;
}

export function buildStageSteps(stageIndex, visibleStage) {
  const idx = Number.isFinite(Number(stageIndex)) ? Number(stageIndex) : 0;
  const isReady = visibleStage === 'ready';
  return PIPELINE_STAGES.map((stage, i) => ({
    key: stage.key,
    label: stage.label,
    number: stage.number,
    state: isReady ? 'done' : i < idx ? 'done' : i === idx ? 'current' : 'upcoming',
  }));
}

export function buildEvidenceFacts(applicant, vettingScheme = 'either') {
  // Scheme name follows the shelter's location (SL-NEXT-20).
  const scheme = schemeName(vettingScheme);
  const ev = (applicant && applicant.evidence) || {};
  const facts = [];

  if (Number(ev.references_flagged) > 0) {
    facts.push('Reference flagged for review');
  } else if (Number(ev.references_pending) > 0) {
    facts.push(
      ev.references_pending === 1
        ? '1 referee ready to send'
        : `${ev.references_pending} referees ready to send`
    );
  } else if (Number(ev.references_requested) > 0) {
    facts.push(
      ev.references_requested === 1
        ? '1 reference awaiting reply'
        : `${ev.references_requested} references awaiting reply`
    );
  } else if (Number(ev.references_suitable) > 0) {
    facts.push(
      ev.references_suitable === 1
        ? '1 reference received'
        : `${ev.references_suitable} references received`
    );
  }

  if (Number(ev.pending_waiver_count) > 0) {
    facts.push(
      ev.pending_waiver_count === 1
        ? '1 waiver unsigned'
        : `${ev.pending_waiver_count} waivers unsigned`
    );
  }

  if (Number(ev.training_total) > 0) {
    facts.push(`Training ${Number(ev.training_passed) || 0}/${Number(ev.training_total)}`);
  }

  if (Number(ev.induction_total) > 0) {
    facts.push(`Induction ${Number(ev.induction_done) || 0}/${Number(ev.induction_total)}`);
  }

  if (Number(ev.flagged_checks) > 0) {
    facts.push('Background check flagged');
  } else if (Number(ev.clear_checks) > 0) {
    facts.push(`${scheme} clear`);
  } else if (Number(ev.pending_checks) > 0) {
    facts.push(`${scheme} pending`);
  }

  if (ev.buddy_name) {
    facts.push(`Buddy: ${ev.buddy_name}`);
  }

  return facts;
}

export function formatShortDateLabel(iso) {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  return dt.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
  });
}

export function normalisePipelineResponse(data = {}) {
  const apiStages = Array.isArray(data.visible_stages) && data.visible_stages.length
    ? data.visible_stages.map((s, idx) => ({
        key: s.key,
        number: idx + 1,
        label: s.label || PIPELINE_STAGES[idx]?.label || s.key,
        description: s.description || PIPELINE_STAGES[idx]?.description || '',
      }))
    : PIPELINE_STAGES;

  const applicants = Array.isArray(data.applicants) ? data.applicants.slice() : [];
  const byStage = Object.fromEntries(apiStages.map((s) => [s.key, []]));

  for (const item of applicants) {
    const key = byStage[item.visible_stage] ? item.visible_stage : 'applied';
    byStage[key].push(item);
  }

  const counts = Object.fromEntries(apiStages.map((s) => [s.key, byStage[s.key].length]));
  const stuckApplicants = applicants.filter((item) => Boolean(item.needs_nudge));
  const waitingOnStaffCount = applicants.filter(
    (item) => item.visible_stage !== 'ready' && item.owner_role === 'staff'
  ).length;
  const readyCount = counts.ready || 0;
  const inProgressCount = Math.max(0, applicants.length - readyCount);

  return {
    stages: apiStages,
    counts,
    applicants,
    byStage,
    stuckApplicants,
    nudgeThresholdDays: Number(data.nudge_threshold_days) || 3,
    summary: {
      total: applicants.length,
      inProgress: inProgressCount,
      nudgesNeeded: stuckApplicants.length,
      waitingOnStaff: waitingOnStaffCount,
      ready: readyCount,
    },
  };
}

export function filterPipelineApplicants(
  applicants = [],
  { stage = 'all', owner = 'all', nudgeOnly = false, query = '' } = {}
) {
  const q = String(query || '').trim().toLowerCase();
  return (Array.isArray(applicants) ? applicants : []).filter((item) => {
    if (stage && stage !== 'all' && item.visible_stage !== stage) return false;
    if (owner && owner !== 'all' && item.owner_role !== owner) return false;
    if (nudgeOnly && !item.needs_nudge) return false;
    if (q) {
      const hay = [
        applicantDisplayName(item),
        item.email || '',
        item.next_step || '',
        item.owner || '',
        item.reason || '',
        item.visible_stage_label || '',
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}
