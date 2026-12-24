import { apiRequest } from '../config.js';
import { requireAuth, checkAuth, logout, isStaffOrAdminRole, applyRoleVisibility } from '../auth.js';
import { formatShiftWhen, parseShiftDate, toIsoDateLocal } from '../utils/dateFormat.js';
import { buildUrgentCoverPreview, formatNeedCount, formatQualificationRule } from '../utils/urgentCoverModel.js';
import { escapeHtml } from '../utils/escapeHtml.js';
import { emptyStateHtml } from '../utils/emptyStates.js';
import { alertsNote } from '../utils/urgentAlertsNote.js';

const logoutButton = document.getElementById('logoutButton');
const messageEl = document.getElementById('urgentCoverMessage');
const form = document.getElementById('urgentCoverForm');
const modeExistingInput = document.getElementById('modeExisting');
const modeNewInput = document.getElementById('modeNew');
const existingShiftFields = document.getElementById('existingShiftFields');
const newShiftFields = document.getElementById('newShiftFields');
const existingShiftSelect = document.getElementById('existingShiftSelect');
const existingShiftMeta = document.getElementById('existingShiftMeta');
const titleInput = document.getElementById('urgentTitle');
const locationInput = document.getElementById('urgentLocation');
const dateInput = document.getElementById('urgentDate');
const startTimeInput = document.getElementById('urgentStartTime');
const endTimeInput = document.getElementById('urgentEndTime');
const placesNeededInput = document.getElementById('urgentPlacesNeeded');
const qualificationChoicesEl = document.getElementById('qualificationChoices');
const audienceLineEl = document.getElementById('urgentAudienceLine');
const previewEl = document.getElementById('urgentCardPreview');
const submitBtn = document.getElementById('postUrgentCoverBtn');
const activeCardsListEl = document.getElementById('activeUrgentCoverList');
const activeCardsSummaryEl = document.getElementById('activeCardsSummary');

const state = {
  opportunities: [],
  qualifications: [],
  activeCards: [],
  mode: 'existing',
  audienceRequestSeq: 0,
};

function setMessage(type, text) {
  if (!messageEl) return;
  if (!text) {
    messageEl.replaceChildren();
    return;
  }
  const p = document.createElement('p');
  p.className = type === 'error' ? 'error-message' : 'success-message';
  p.textContent = text;
  messageEl.replaceChildren(p);
}

function isUpcomingOpen(opp) {
  if (!opp || String(opp.status || '').toLowerCase() !== 'open') return false;
  if (opp.closed_reason) return false;
  const end = parseShiftDate(opp.end_date || opp.start_date);
  if (!end) return true;
  return end.getTime() >= Date.now() - 60 * 60 * 1000;
}

function getSelectedOpportunity() {
  if (state.mode !== 'existing') return null;
  const id = Number(existingShiftSelect?.value);
  if (!Number.isFinite(id) || id <= 0) return null;
  return state.opportunities.find((o) => Number(o.opportunity_id ?? o.id) === id) || null;
}

function getSelectedQualificationIds() {
  if (!qualificationChoicesEl) return [];
  return Array.from(
    qualificationChoicesEl.querySelectorAll('input[type="checkbox"]:checked')
  )
    .map((el) => Number(el.value))
    .filter((n) => Number.isFinite(n) && n > 0);
}

function getSelectedQualifications() {
  const ids = new Set(getSelectedQualificationIds());
  return state.qualifications.filter((q) => ids.has(Number(q.id)));
}

function setSelectedQualificationIds(ids = []) {
  if (!qualificationChoicesEl) return;
  const target = new Set(ids.map((id) => Number(id)));
  qualificationChoicesEl.querySelectorAll('input[type="checkbox"]').forEach((box) => {
    box.checked = target.has(Number(box.value));
  });
}

function composeTimestamp(dateStr, timeStr) {
  if (!dateStr) return '';
  const cleanTime = timeStr && /^\d{2}:\d{2}/.test(timeStr) ? timeStr.slice(0, 5) : '09:00';
  return `${dateStr} ${cleanTime}:00`;
}

function applyMode(nextMode) {
  state.mode = nextMode === 'new' ? 'new' : 'existing';
  if (modeExistingInput) modeExistingInput.checked = state.mode === 'existing';
  if (modeNewInput) modeNewInput.checked = state.mode === 'new';
  if (existingShiftFields) existingShiftFields.hidden = state.mode !== 'existing';
  if (newShiftFields) newShiftFields.hidden = state.mode !== 'new';
  updateExistingShiftMeta();
  renderPreview();
  refreshAudience();
}

function updateExistingShiftMeta() {
  if (!existingShiftMeta) return;
  const opp = getSelectedOpportunity();
  if (!opp) {
    existingShiftMeta.textContent = state.opportunities.length
      ? 'Choose an upcoming open shift from the list.'
      : 'No open upcoming shifts on the rota yet. Switch to New urgent shift above.';
    return;
  }
  const filled = Math.max(0, Number(opp.spots_filled || 0));
  const max = Number(opp.max_volunteers) || 0;
  const open = max > 0 ? Math.max(0, max - filled) : 0;
  const when = formatShiftWhen(opp.start_date, opp.end_date);
  const quals = (opp.required_qualifications || []).map((q) => q.name).filter(Boolean);
  const parts = [when];
  if (opp.location) parts.push(opp.location);
  parts.push(max > 0 ? `Currently ${filled}/${max} filled (${open} open)` : `${filled} booked`);
  if (quals.length) parts.push(`Current skill: ${quals.join(', ')}`);
  existingShiftMeta.textContent = parts.join(' \u00b7 ');
}

function syncFromSelectedOpportunity() {
  const opp = getSelectedOpportunity();
  updateExistingShiftMeta();
  if (!opp) return;

  const filled = Math.max(0, Number(opp.spots_filled || 0));
  const max = Number(opp.max_volunteers) || 0;
  const open = max > 0 ? Math.max(1, max - filled) : 1;
  if (placesNeededInput) {
    placesNeededInput.value = String(Math.min(100, open));
  }

  const reqIds = (opp.required_qualifications || [])
    .map((q) => Number(q.id ?? q.qualification_id))
    .filter((n) => Number.isFinite(n) && n > 0);
  if (reqIds.length) {
    setSelectedQualificationIds(reqIds);
  }
}

function renderQualificationChoices() {
  if (!qualificationChoicesEl) return;
  if (!state.qualifications.length) {
    qualificationChoicesEl.innerHTML =
      '<p class="today-empty">No qualifications configured yet. <a href="/pages/admin/qualifications.html">Add a skill first</a> before posting urgent cover.</p>';
    return;
  }

  qualificationChoicesEl.replaceChildren();
  state.qualifications.forEach((qual) => {
    const label = document.createElement('label');
    label.className = 'urgent-qual-choice';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.name = 'qualification_ids';
    input.value = String(qual.id);
    input.addEventListener('change', () => {
      renderPreview();
      refreshAudience();
    });

    const text = document.createElement('span');
    text.textContent = qual.name;

    label.append(input, text);
    qualificationChoicesEl.appendChild(label);
  });
}

function renderOpportunityOptions(preselectShiftId = null) {
  if (!existingShiftSelect) return;
  existingShiftSelect.replaceChildren();

  if (!state.opportunities.length) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = 'No upcoming open shifts available';
    existingShiftSelect.appendChild(opt);
    return;
  }

  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = 'Select a shift...';
  existingShiftSelect.appendChild(placeholder);

  state.opportunities.forEach((opp) => {
    const id = Number(opp.opportunity_id ?? opp.id);
    const filled = Math.max(0, Number(opp.spots_filled || 0));
    const max = Number(opp.max_volunteers) || 0;
    const needed = max > 0 ? Math.max(0, max - filled) : null;
    const when = formatShiftWhen(opp.start_date, opp.end_date);
    const opt = document.createElement('option');
    opt.value = String(id);
    const suffix = needed != null ? ` (${filled}/${max}, ${needed} needed)` : ` (${filled} booked)`;
    opt.textContent = `${opp.title || 'Shift'} \u00b7 ${when}${suffix}`;
    existingShiftSelect.appendChild(opt);
  });

  if (preselectShiftId) {
    const match = state.opportunities.find(
      (o) => Number(o.opportunity_id ?? o.id) === Number(preselectShiftId)
    );
    if (match) {
      existingShiftSelect.value = String(preselectShiftId);
      syncFromSelectedOpportunity();
    }
  }
}

function renderPreview() {
  if (!previewEl) return;
  const opp = getSelectedOpportunity();
  const title = state.mode === 'existing' ? opp?.title || '' : titleInput?.value || '';
  const location = state.mode === 'existing' ? opp?.location || '' : locationInput?.value || '';
  const startDate =
    state.mode === 'existing'
      ? opp?.start_date || ''
      : composeTimestamp(dateInput?.value || '', startTimeInput?.value || '');
  const endDate =
    state.mode === 'existing'
      ? opp?.end_date || ''
      : composeTimestamp(dateInput?.value || '', endTimeInput?.value || '');
  const placesNeeded = Number(placesNeededInput?.value) || 1;
  const quals = getSelectedQualifications();

  const vm = buildUrgentCoverPreview({
    title,
    location,
    startDate,
    endDate,
    placesNeeded,
    qualifications: quals,
  });

  const whenRange = startDate ? formatShiftWhen(startDate, endDate) : 'Date and time to be chosen';

  previewEl.innerHTML = `
    <article class="urgent-cover-card urgent-cover-card--preview">
      <div class="urgent-cover-card-head">
        <span class="urgent-cover-tag">Urgent cover</span>
        <span class="urgent-cover-need">${escapeHtml(vm.need_label)}</span>
      </div>
      <h3 class="urgent-cover-card-title">${escapeHtml(vm.title)}</h3>
      <p class="urgent-cover-card-summary">${escapeHtml(vm.headline || 'Complete the form to preview this card.')}</p>
      <p class="urgent-cover-card-meta">
        ${escapeHtml(whenRange)}${vm.location ? ` \u00b7 ${escapeHtml(vm.location)}` : ''}
      </p>
      <p class="urgent-cover-card-qual${vm.has_qualification ? '' : ' is-missing'}">
        ${escapeHtml(vm.qualification_rule)}
      </p>
      <div class="urgent-cover-card-actions">
        <button type="button" class="my-shift-btn my-shift-btn--claim" disabled>Claim</button>
      </div>
    </article>
  `;
}

async function refreshAudience() {
  if (!audienceLineEl) return;
  const qualIds = getSelectedQualificationIds();
  if (!qualIds.length) {
    audienceLineEl.textContent =
      'Select at least one qualification. Urgent cover is only sent to qualified volunteers.';
    audienceLineEl.dataset.tone = 'warning';
    return;
  }

  const seq = (state.audienceRequestSeq += 1);
  audienceLineEl.textContent = 'Checking qualified volunteers...';
  delete audienceLineEl.dataset.tone;

  try {
    const params = new URLSearchParams();
    params.set('qualification_ids', qualIds.join(','));
    const opp = getSelectedOpportunity();
    if (opp) {
      params.set('opportunity_id', String(opp.opportunity_id ?? opp.id));
    }

    const res = await apiRequest(`/opportunities/urgent-cover/audience?${params.toString()}`, {
      method: 'GET',
    });
    if (seq !== state.audienceRequestSeq) return;
    if (!res.ok) {
      audienceLineEl.textContent = 'Could not check qualified volunteer count right now.';
      return;
    }
    const data = await res.json();
    const count = Number(data.count || 0);
    const rule = formatQualificationRule(data.qualifications || getSelectedQualifications());
    if (count === 0) {
      audienceLineEl.textContent = `0 approved volunteers currently match (${rule}). The card will still be restricted to volunteers holding this qualification.`;
      audienceLineEl.dataset.tone = 'warning';
    } else {
      audienceLineEl.textContent = `Targeted to ${count} qualified ${
        count === 1 ? 'volunteer' : 'volunteers'
      } (${rule}). Unqualified volunteers will not see this card.`;
      audienceLineEl.dataset.tone = 'ready';
    }
    if (data.alerts_on === false) {
      audienceLineEl.textContent += ' Email and phone alerts are not switched on, so they will only see it when they open ShelterLink.';
      audienceLineEl.dataset.tone = 'warning';
    }
  } catch (error) {
    if (seq !== state.audienceRequestSeq) return;
    console.error('[UrgentCover] audience check error:', error);
    audienceLineEl.textContent = 'Could not check qualified volunteer count right now.';
  }
}

function renderActiveCards() {
  if (!activeCardsListEl) return;
  const cards = state.activeCards;

  if (activeCardsSummaryEl) {
    activeCardsSummaryEl.textContent = cards.length
      ? `${cards.length} active ${cards.length === 1 ? 'card' : 'cards'}. Each disappears once filled.`
      : 'No active urgent-cover cards right now.';
  }

  if (!cards.length) {
    activeCardsListEl.innerHTML =
      emptyStateHtml({ title: 'No open urgent-cover cards. Post one when a shift needs cover.', actions: [{ label: 'Post an urgent-cover card', href: '#urgentCoverForm' }] });
    return;
  }

  const list = document.createElement('ul');
  list.className = 'urgent-active-list';

  cards.forEach((card) => {
    const li = document.createElement('li');
    li.className = 'urgent-active-item';
    li.dataset.opportunityId = String(card.opportunity_id);

    const top = document.createElement('div');
    top.className = 'urgent-active-top';
    const title = document.createElement('strong');
    title.textContent = card.title || 'Shift';
    const badge = document.createElement('span');
    badge.className = 'urgent-cover-need';
    badge.textContent = formatNeedCount(card.places_needed);
    top.append(title, badge);

    const summary = document.createElement('p');
    summary.className = 'urgent-active-summary';
    summary.textContent = card.summary_line || '';

    const meta = document.createElement('p');
    meta.className = 'urgent-active-meta';
    const when = formatShiftWhen(card.start_date, card.end_date);
    const fill = `${card.spots_filled}/${card.max_volunteers} filled`;
    const qual = formatQualificationRule(card.required_qualifications || []);
    meta.textContent = [when, fill, qual].filter(Boolean).join(' \u00b7 ');

    li.append(top, summary, meta);
    list.appendChild(li);
  });

  activeCardsListEl.replaceChildren(list);
}

async function loadData({ preselectShiftId = null } = {}) {
  const [oppsRes, qualsRes, cardsRes] = await Promise.all([
    apiRequest('/opportunities?status=open', { method: 'GET' }),
    apiRequest('/qualifications', { method: 'GET' }),
    apiRequest('/opportunities/urgent-cover', { method: 'GET' }),
  ]);

  if (oppsRes.ok) {
    const rows = await oppsRes.json();
    const list = Array.isArray(rows) ? rows : rows?.opportunities || [];
    state.opportunities = list.filter(isUpcomingOpen);
  }
  if (qualsRes.ok) {
    const rows = await qualsRes.json();
    state.qualifications = Array.isArray(rows) ? rows : [];
  }
  if (cardsRes.ok) {
    const data = await cardsRes.json();
    state.activeCards = Array.isArray(data?.cards) ? data.cards : [];
  }

  renderQualificationChoices();
  renderOpportunityOptions(preselectShiftId);
  renderActiveCards();

  if (!state.opportunities.length && !preselectShiftId) {
    applyMode('new');
  } else {
    applyMode(state.mode);
  }
}

async function handleSubmit(event) {
  event.preventDefault();
  setMessage();

  const placesNeeded = Number(placesNeededInput?.value);
  if (!Number.isInteger(placesNeeded) || placesNeeded < 1 || placesNeeded > 100) {
    setMessage('error', 'Enter how many volunteers are needed (1 to 100).');
    placesNeededInput?.focus();
    return;
  }

  const qualificationIds = getSelectedQualificationIds();
  if (!qualificationIds.length) {
    setMessage(
      'error',
      'Select at least one required qualification. Urgent cover goes to qualified volunteers only.'
    );
    return;
  }

  const payload = {
    places_needed: placesNeeded,
    qualification_ids: qualificationIds,
  };

  if (state.mode === 'existing') {
    const opp = getSelectedOpportunity();
    if (!opp) {
      setMessage('error', 'Select an existing shift, or switch to New urgent shift.');
      existingShiftSelect?.focus();
      return;
    }
    payload.opportunity_id = Number(opp.opportunity_id ?? opp.id);
  } else {
    const title = String(titleInput?.value || '').trim();
    const location = String(locationInput?.value || '').trim();
    const dateStr = String(dateInput?.value || '').trim();
    const startTime = String(startTimeInput?.value || '').trim();
    const endTime = String(endTimeInput?.value || '').trim();
    if (!title || !dateStr || !startTime || !endTime) {
      setMessage('error', 'Enter job, date, start time, and end time.');
      return;
    }
    payload.title = title;
    if (location) payload.location = location;
    payload.start_date = composeTimestamp(dateStr, startTime);
    payload.end_date = composeTimestamp(dateStr, endTime);
  }

  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.setAttribute('aria-busy', 'true');
    submitBtn.textContent = 'Posting...';
  }

  try {
    const res = await apiRequest('/opportunities/urgent-cover', {
      method: 'POST',
      body: payload,
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      setMessage('error', body?.error || 'Could not post urgent-cover card.');
      return;
    }

    const recipients = Number(body?.recipients || 0);
    const qualNames = (body?.targeting?.qualification_names || []).join(', ');
    const summary = body?.card?.summary_line || 'Urgent-cover card';
    setMessage(
      'success',
      `Urgent-cover card posted: ${summary}. Targeted to ${recipients} qualified ${
        recipients === 1 ? 'volunteer' : 'volunteers'
      } (${qualNames} only).${alertsNote(body)}`
    );

    if (state.mode === 'new') {
      if (titleInput) titleInput.value = '';
      if (locationInput) locationInput.value = '';
    }
    await loadData();
  } catch (error) {
    console.error('[UrgentCover] post error:', error);
    setMessage('error', 'Network error while posting urgent-cover card.');
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.removeAttribute('aria-busy');
      submitBtn.textContent = 'Post urgent-cover card';
    }
  }
}

async function init() {
  await requireAuth();
  const user = await checkAuth();
  if (!user || !isStaffOrAdminRole(user.role)) {
    window.location.href = '/pages/volunteer/dashboard.html';
    return;
  }
  applyRoleVisibility(user.role);

  if (dateInput && !dateInput.value) {
    dateInput.value = toIsoDateLocal();
  }

  const params = new URLSearchParams(window.location.search);
  const shiftParam = params.get('shift');
  const preselectShiftId = shiftParam && /^[1-9]\d*$/.test(shiftParam) ? Number(shiftParam) : null;

  modeExistingInput?.addEventListener('change', () => applyMode('existing'));
  modeNewInput?.addEventListener('change', () => applyMode('new'));
  existingShiftSelect?.addEventListener('change', () => {
    syncFromSelectedOpportunity();
    renderPreview();
    refreshAudience();
  });
  [titleInput, locationInput, dateInput, startTimeInput, endTimeInput, placesNeededInput].forEach(
    (el) => {
      el?.addEventListener('input', renderPreview);
      el?.addEventListener('change', renderPreview);
    }
  );
  form?.addEventListener('submit', handleSubmit);
  logoutButton?.addEventListener('click', (event) => {
    event.preventDefault();
    logout();
  });

  await loadData({ preselectShiftId });
}

document.addEventListener('DOMContentLoaded', init);
