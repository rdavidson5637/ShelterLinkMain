import { apiRequest } from '../config.js';
import { requireAuth, checkAuth, logout, isStaffOrAdminRole, applyRoleVisibility } from '../auth.js';
import {
  PIPELINE_STAGES,
  applicantDisplayName,
  buildStageSteps,
  buildEvidenceFacts,
  formatShortDateLabel,
  normalisePipelineResponse,
  filterPipelineApplicants,
} from '../utils/onboardingPipelineModel.js';
import { currentVettingScheme, loadVettingScheme } from '../utils/vettingScheme.js';

const messageEl = document.getElementById('message');
const glanceInProgressEl = document.getElementById('glanceInProgress');
const glanceInProgressNoteEl = document.getElementById('glanceInProgressNote');
const glanceNudgeCellEl = document.getElementById('glanceNudgeCell');
const glanceNudgesEl = document.getElementById('glanceNudges');
const glanceNudgesNoteEl = document.getElementById('glanceNudgesNote');
const glanceStaffEl = document.getElementById('glanceStaff');
const glanceStaffNoteEl = document.getElementById('glanceStaffNote');
const glanceReadyEl = document.getElementById('glanceReady');
const glanceReadyNoteEl = document.getElementById('glanceReadyNote');

const nudgePanelEl = document.getElementById('nudgePanel');
const nudgePanelSummaryEl = document.getElementById('nudgePanelSummary');
const nudgeListEl = document.getElementById('nudgeList');

const stageStripEl = document.getElementById('stageStrip');
const searchInputEl = document.getElementById('pipelineSearch');
const ownerSelectEl = document.getElementById('pipelineOwnerFilter');
const nudgeOnlyCheckboxEl = document.getElementById('pipelineNudgeOnly');
const sectionsEl = document.getElementById('pipelineSections');
const logoutButton = document.getElementById('logoutButton');

let state = {
  model: normalisePipelineResponse({}),
  selectedStage: 'all',
  owner: 'all',
  nudgeOnly: false,
  query: '',
  sendingNudgeIds: new Set(),
};

function setMessage(type, text) {
  if (!messageEl) return;
  if (!text) {
    messageEl.replaceChildren();
    return;
  }
  const note = document.createElement('p');
  note.className = type === 'error' ? 'error' : 'success';
  note.textContent = text;
  messageEl.replaceChildren(note);
}

function renderGlance(model) {
  const { summary, nudgeThresholdDays } = model;
  if (glanceInProgressEl) glanceInProgressEl.textContent = String(summary.inProgress);
  if (glanceInProgressNoteEl) {
    glanceInProgressNoteEl.textContent =
      summary.inProgress === 1
        ? '1 applicant moving through onboarding'
        : `${summary.inProgress} applicants moving through onboarding`;
  }

  if (glanceNudgesEl) glanceNudgesEl.textContent = String(summary.nudgesNeeded);
  if (glanceNudgesNoteEl) {
    glanceNudgesNoteEl.textContent =
      summary.nudgesNeeded === 0
        ? `Nothing stuck over ${nudgeThresholdDays} days`
        : summary.nudgesNeeded === 1
          ? `1 step sitting over ${nudgeThresholdDays} days`
          : `${summary.nudgesNeeded} steps sitting over ${nudgeThresholdDays} days`;
  }
  if (glanceNudgeCellEl) {
    glanceNudgeCellEl.dataset.alert = summary.nudgesNeeded > 0 ? 'attention' : 'clear';
  }

  if (glanceStaffEl) glanceStaffEl.textContent = String(summary.waitingOnStaff);
  if (glanceStaffNoteEl) {
    glanceStaffNoteEl.textContent =
      summary.waitingOnStaff === 0
        ? 'No staff bottlenecks'
        : summary.waitingOnStaff === 1
          ? '1 step owned by staff'
          : `${summary.waitingOnStaff} steps owned by staff`;
  }

  if (glanceReadyEl) glanceReadyEl.textContent = String(summary.ready);
  if (glanceReadyNoteEl) {
    glanceReadyNoteEl.textContent =
      summary.ready === 1 ? '1 volunteer cleared for shifts' : `${summary.ready} volunteers cleared for shifts`;
  }
}

function createStageProgressBar(applicant) {
  const steps = buildStageSteps(applicant.stage_index, applicant.visible_stage);
  const ol = document.createElement('ol');
  ol.className = 'onboarding-step-bar';
  ol.setAttribute(
    'aria-label',
    `Stage ${(Number(applicant.stage_index) || 0) + 1} of ${steps.length}: ${applicant.visible_stage_label}`
  );

  steps.forEach((step) => {
    const li = document.createElement('li');
    li.className = 'onboarding-step-pill';
    li.dataset.state = step.state;
    li.textContent = step.label;
    if (step.state === 'current') {
      li.setAttribute('aria-current', 'step');
    }
    ol.appendChild(li);
  });
  return ol;
}

function createStatusBadge(applicant) {
  const span = document.createElement('span');
  span.className = 'onboarding-badge';
  if (applicant.urgent_review) {
    span.dataset.tone = 'danger';
    span.textContent = applicant.needs_nudge
      ? `Flagged review · ${applicant.waiting_label}`
      : 'Flagged for staff review';
  } else if (applicant.needs_nudge) {
    span.dataset.tone = 'nudge';
    span.textContent = `Needs nudge · ${applicant.waiting_label}`;
  } else if (applicant.visible_stage === 'ready') {
    span.dataset.tone = 'ready';
    span.textContent = 'Ready';
  } else {
    span.dataset.tone = 'neutral';
    span.textContent = `In stage · ${applicant.waiting_label}`;
  }
  return span;
}

function createApplicantRow(applicant, { compact = false } = {}) {
  const li = document.createElement('li');
  li.className = 'onboarding-row';
  li.dataset.userId = String(applicant.user_id);
  li.dataset.stage = applicant.visible_stage;
  if (applicant.needs_nudge) li.dataset.needsNudge = 'true';
  if (applicant.urgent_review) li.dataset.urgentReview = 'true';

  const main = document.createElement('div');
  main.className = 'onboarding-row-main';

  const topLine = document.createElement('div');
  topLine.className = 'onboarding-row-top';

  const nameWrap = document.createElement('div');
  nameWrap.className = 'onboarding-person';

  const nameLink = document.createElement('a');
  nameLink.className = 'onboarding-name';
  nameLink.href = applicant.action_href || `/pages/admin/volunteers.html?user=${encodeURIComponent(applicant.user_id)}`;
  nameLink.textContent = applicantDisplayName(applicant);
  nameWrap.appendChild(nameLink);

  if (applicant.email) {
    const emailEl = document.createElement('span');
    emailEl.className = 'onboarding-email';
    emailEl.textContent = applicant.email;
    nameWrap.appendChild(emailEl);
  }

  topLine.appendChild(nameWrap);
  topLine.appendChild(createStatusBadge(applicant));
  main.appendChild(topLine);

  if (compact) {
    const stageLine = document.createElement('p');
    stageLine.className = 'onboarding-compact-stage';
    const stageStrong = document.createElement('strong');
    stageStrong.textContent = applicant.visible_stage_label;
    stageLine.append('Stage: ', stageStrong);
    main.appendChild(stageLine);
  } else {
    main.appendChild(createStageProgressBar(applicant));
  }

  const detailGrid = document.createElement('dl');
  detailGrid.className = 'onboarding-details';

  const nextDt = document.createElement('dt');
  nextDt.textContent = 'Next step';
  const nextDd = document.createElement('dd');
  nextDd.className = 'onboarding-next-step';
  nextDd.textContent = applicant.next_step || 'Open volunteer record';

  const ownerDt = document.createElement('dt');
  ownerDt.textContent = 'Owner';
  const ownerDd = document.createElement('dd');
  const ownerChip = document.createElement('span');
  ownerChip.className = 'onboarding-owner';
  ownerChip.dataset.ownerRole = applicant.owner_role || 'staff';
  ownerChip.textContent = applicant.owner || 'Staff';
  ownerDd.appendChild(ownerChip);

  detailGrid.append(nextDt, nextDd, ownerDt, ownerDd);
  main.appendChild(detailGrid);

  if (applicant.reason) {
    const reasonEl = document.createElement('p');
    reasonEl.className = 'onboarding-reason';
    reasonEl.textContent = applicant.reason;
    main.appendChild(reasonEl);
  }

  const facts = buildEvidenceFacts(applicant, currentVettingScheme());
  if (facts.length) {
    const factsEl = document.createElement('p');
    factsEl.className = 'onboarding-facts';
    factsEl.textContent = facts.join(' · ');
    main.appendChild(factsEl);
  }

  if (applicant.last_nudged_at) {
    const nudgedEl = document.createElement('p');
    nudgedEl.className = 'onboarding-nudged-note';
    nudgedEl.textContent = `Last nudged ${formatShortDateLabel(applicant.last_nudged_at)}`;
    main.appendChild(nudgedEl);
  }

  const actions = document.createElement('div');
  actions.className = 'onboarding-row-actions';

  const openLink = document.createElement('a');
  openLink.className = 'onboarding-action-link';
  openLink.href = applicant.action_href || `/pages/admin/volunteers.html?user=${encodeURIComponent(applicant.user_id)}`;
  openLink.textContent = applicant.action_label || 'Open volunteer';
  actions.appendChild(openLink);

  if (applicant.can_send_nudge) {
    const nudgeBtn = document.createElement('button');
    nudgeBtn.type = 'button';
    nudgeBtn.className = applicant.needs_nudge ? 'onboarding-nudge-btn' : 'secondary onboarding-nudge-btn';
    nudgeBtn.dataset.nudgeUserId = String(applicant.user_id);
    const isSending = state.sendingNudgeIds.has(applicant.user_id);
    if (applicant.recently_nudged) {
      nudgeBtn.disabled = true;
      nudgeBtn.textContent = 'Nudged today';
    } else if (isSending) {
      nudgeBtn.disabled = true;
      nudgeBtn.textContent = 'Sending...';
    } else {
      nudgeBtn.textContent = 'Send nudge';
      nudgeBtn.addEventListener('click', () => handleSendNudge(applicant));
    }
    actions.appendChild(nudgeBtn);
  }

  li.append(main, actions);
  return li;
}

function renderNudgePanel(model) {
  if (!nudgePanelEl || !nudgeListEl) return;
  const stuck = model.stuckApplicants || [];
  if (!stuck.length) {
    nudgePanelEl.hidden = true;
    nudgeListEl.replaceChildren();
    return;
  }

  nudgePanelEl.hidden = false;
  if (nudgePanelSummaryEl) {
    nudgePanelSummaryEl.textContent =
      stuck.length === 1
        ? `1 applicant has been sitting on their current step for more than ${model.nudgeThresholdDays} days.`
        : `${stuck.length} applicants have been sitting on their current step for more than ${model.nudgeThresholdDays} days.`;
  }

  nudgeListEl.replaceChildren(...stuck.map((item) => createApplicantRow(item, { compact: true })));
}

function renderStageStrip(model) {
  if (!stageStripEl) return;
  const buttons = [];

  const allBtn = document.createElement('button');
  allBtn.type = 'button';
  allBtn.className = 'onboarding-stage-tab';
  allBtn.dataset.stageFilter = 'all';
  allBtn.setAttribute('aria-pressed', state.selectedStage === 'all' ? 'true' : 'false');
  allBtn.textContent = `All stages (${model.summary.total})`;
  allBtn.addEventListener('click', () => {
    state.selectedStage = 'all';
    renderAll();
  });
  buttons.push(allBtn);

  const stages = model.stages && model.stages.length ? model.stages : PIPELINE_STAGES;
  stages.forEach((stage, idx) => {
    const count = model.counts[stage.key] || 0;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'onboarding-stage-tab';
    btn.dataset.stageFilter = stage.key;
    btn.setAttribute('aria-pressed', state.selectedStage === stage.key ? 'true' : 'false');
    btn.textContent = `${idx + 1}. ${stage.label} (${count})`;
    btn.addEventListener('click', () => {
      state.selectedStage = stage.key;
      renderAll();
    });
    buttons.push(btn);
  });

  stageStripEl.replaceChildren(...buttons);
}

function renderSections(model) {
  if (!sectionsEl) return;

  const filtered = filterPipelineApplicants(model.applicants, {
    stage: state.selectedStage,
    owner: state.owner,
    nudgeOnly: state.nudgeOnly,
    query: state.query,
  });

  const stagesToRender =
    state.selectedStage === 'all'
      ? model.stages
      : model.stages.filter((stage) => stage.key === state.selectedStage);

  const nodes = [];
  stagesToRender.forEach((stage) => {
    const people = filtered.filter((item) => item.visible_stage === stage.key);
    const stuckInStage = people.filter((item) => item.needs_nudge).length;

    const section = document.createElement('section');
    section.className = 'staff-panel onboarding-stage-panel';
    section.dataset.stagePanel = stage.key;
    section.setAttribute('aria-labelledby', `stage-heading-${stage.key}`);

    const header = document.createElement('header');
    header.className = 'today-panel-header';

    const titleWrap = document.createElement('div');
    const h2 = document.createElement('h2');
    h2.id = `stage-heading-${stage.key}`;
    h2.textContent = `${stage.label} (${people.length})`;
    const desc = document.createElement('p');
    desc.textContent = stage.description || '';
    titleWrap.append(h2, desc);

    header.appendChild(titleWrap);

    if (stuckInStage > 0) {
      const flag = document.createElement('span');
      flag.className = 'onboarding-badge';
      flag.dataset.tone = 'nudge';
      flag.textContent =
        stuckInStage === 1 ? '1 needs nudge' : `${stuckInStage} need nudge`;
      header.appendChild(flag);
    }

    section.appendChild(header);

    if (!people.length) {
      const empty = document.createElement('p');
      empty.className = 'today-empty';
      empty.textContent =
        state.query || state.owner !== 'all' || state.nudgeOnly
          ? 'No applicants match the current filters in this stage.'
          : 'No applicants in this stage.';
      section.appendChild(empty);
    } else {
      const ul = document.createElement('ul');
      ul.className = 'onboarding-list';
      people.forEach((person) => ul.appendChild(createApplicantRow(person)));
      section.appendChild(ul);
    }

    nodes.push(section);
  });

  sectionsEl.replaceChildren(...nodes);
}

function renderAll() {
  renderGlance(state.model);
  renderNudgePanel(state.model);
  renderStageStrip(state.model);
  renderSections(state.model);
}

async function handleSendNudge(applicant) {
  setMessage('', '');
  state.sendingNudgeIds.add(applicant.user_id);
  renderAll();

  try {
    const res = await apiRequest(`/vetting/admin/pipeline/${encodeURIComponent(applicant.user_id)}/nudge`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      setMessage('error', body.error || 'Could not send nudge.');
      return;
    }
    setMessage('success', body.message || `Nudge recorded for ${applicantDisplayName(applicant)}.`);
    await loadPipeline();
  } catch (err) {
    console.error(err);
    setMessage('error', 'Network error sending nudge.');
  } finally {
    state.sendingNudgeIds.delete(applicant.user_id);
    renderAll();
  }
}

async function loadPipeline() {
  const res = await apiRequest('/vetting/admin/pipeline');
  if (!res.ok) {
    if (sectionsEl) {
      sectionsEl.innerHTML = '<p class="error">Unable to load onboarding pipeline.</p>';
    }
    return;
  }
  const data = await res.json();
  state.model = normalisePipelineResponse(data);
  renderAll();
}

function bindFilters() {
  if (searchInputEl) {
    searchInputEl.addEventListener('input', () => {
      state.query = searchInputEl.value || '';
      renderSections(state.model);
    });
  }
  if (ownerSelectEl) {
    ownerSelectEl.addEventListener('change', () => {
      state.owner = ownerSelectEl.value || 'all';
      renderSections(state.model);
    });
  }
  if (nudgeOnlyCheckboxEl) {
    nudgeOnlyCheckboxEl.addEventListener('change', () => {
      state.nudgeOnly = Boolean(nudgeOnlyCheckboxEl.checked);
      renderSections(state.model);
    });
  }
}

async function init() {
  await requireAuth();
  const user = await checkAuth();
  if (!isStaffOrAdminRole(user)) {
    window.location.href = '/login.html';
    return;
  }
  applyRoleVisibility(user);
  await loadVettingScheme();
  bindFilters();

  if (logoutButton) {
    logoutButton.addEventListener('click', (e) => {
      e.preventDefault();
      logout();
    });
  }

  try {
    await loadPipeline();
  } catch (err) {
    console.error(err);
    setMessage('error', 'Failed to load onboarding pipeline.');
  }
}

init();
