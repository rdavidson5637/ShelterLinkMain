import { API_URL, apiRequest } from '../config.js';
import { requireAuth, logout } from '../auth.js';
import { formatShiftWhen, formatTimeLabel, parseShiftDate } from '../utils/dateFormat.js';
import {
  UNDO_CANCEL_WINDOW_MS,
  buildConfirmationCopy,
  buildMyShiftsViewModel,
} from '../utils/myShiftsModel.js';
import { filterActiveUrgentCards } from '../utils/urgentCoverModel.js';
import { renderStatCards } from '../components/statCard.js';
import { showConfirm } from '../components/confirmDialog.js';
import { escapeHtml } from '../utils/escapeHtml.js';
import { loadBrand } from '../brand.js';
import { mountInstallPrompt } from '../components/installPrompt.js';
import { mountPushToggle } from '../components/pushToggle.js';
import { buildCalendarSubscribeUrls } from '../utils/calendarUrls.js';
import { emptyStateHtml } from '../utils/emptyStates.js';
import { requestWithOverlapCheck } from '../utils/shiftOverlap.js';

let shelterLabel = '';

const userNameEl = document.getElementById('userName');
const profileStatusBannerEl = document.getElementById('profileStatusBanner');
const profileStatusEl = document.getElementById('profileStatus');
const statsGridEl = document.getElementById('statsGrid');
renderStatCards(statsGridEl, [
  { label: 'Total hours', valueId: 'totalHours', value: '0' },
  { label: 'Shifts completed', valueId: 'shiftsCompleted', value: '0' },
  { label: 'Current streak', valueId: 'currentStreak', value: '0' },
]);
const totalHoursEl = document.getElementById('totalHours');
const shiftsCompletedEl = document.getElementById('shiftsCompleted');
const currentStreakEl = document.getElementById('currentStreak');
const badgesListEl = document.getElementById('badgesList');
const nextBadgeProgressEl = document.getElementById('nextBadgeProgress');
const helpedAnimalsDetailsEl = document.getElementById('helpedAnimalsDetails');
const impactCanvas = document.getElementById('impactCanvas');
const downloadImpactButton = document.getElementById('downloadImpactButton');

const nextShiftDetailsEl = document.getElementById('nextShiftDetails');
const nextShiftStatusTagEl = document.getElementById('nextShiftStatusTag');
const upcomingShiftsListEl = document.getElementById('upcomingShiftsList');
const upcomingShiftsSummaryEl = document.getElementById('upcomingShiftsSummary');
const openShiftsListEl = document.getElementById('openShiftsList');
const openShiftsSummaryEl = document.getElementById('openShiftsSummary');
const allOpenShiftsLinkEl = document.getElementById('allOpenShiftsLink');
const urgentCoverSectionEl = document.getElementById('urgentCoverSection');
const urgentCoverSummaryEl = document.getElementById('urgentCoverSummary');
const urgentCoverListEl = document.getElementById('urgentCoverList');

const feedbackBarEl = document.getElementById('shiftFeedback');
const feedbackTextEl = document.getElementById('shiftFeedbackText');
const feedbackUndoBtn = document.getElementById('shiftFeedbackUndo');
const feedbackCloseBtn = document.getElementById('shiftFeedbackClose');

const recommendedDetailsEl = document.getElementById('recommendedDetails');
const myQualificationsDetailsEl = document.getElementById('myQualificationsDetails');
const myDocumentsDetailsEl = document.getElementById('myDocumentsDetails');
const documentUploadForm = document.getElementById('documentUploadForm');
const documentFileInput = document.getElementById('documentFile');
const documentLabelInput = document.getElementById('documentLabel');
const documentUploadMessage = document.getElementById('documentUploadMessage');
const icalFeedDetailsEl = document.getElementById('icalFeedDetails');
const copyIcalButton = document.getElementById('copyIcalButton');
const resetIcalButton = document.getElementById('resetIcalButton');
const appleCalLink = document.getElementById('appleCalLink');
const googleCalLink = document.getElementById('googleCalLink');
const logoutButton = document.getElementById('logoutButton');
const exportHoursCsvButton = document.getElementById('exportHoursCsvButton');
const exportMyDataButton = document.getElementById('exportMyDataButton');
const exportMyDataJsonButton = document.getElementById('exportMyDataJsonButton');
const exportMyDataZipButton = document.getElementById('exportMyDataZipButton');

let icalUrl = '';
let impactSnapshot = null;
let displayName = 'Volunteer';

const state = {
  applications: [],
  opportunities: [],
  urgentCoverCards: [],
  qualifications: [],
  profileApproved: false,
  profileComplete: false,
  demoMode: false,
  fromCache: false,
  cacheDateHeader: null,
};

/** @type {Map<string, { app: object, timerId: number, committed: boolean }>} */
const pendingCancels = new Map();
let feedbackDismissTimer = null;
let activeUndoHandler = null;

function setProfileStatus(content, tone = 'neutral') {
  if (!profileStatusEl) return;
  if (tone === 'success' || tone === 'hidden') {
    if (profileStatusBannerEl) profileStatusBannerEl.hidden = true;
    profileStatusEl.innerHTML = '';
    return;
  }
  if (profileStatusBannerEl) profileStatusBannerEl.hidden = false;
  if (typeof content === 'string') {
    profileStatusEl.innerHTML = content;
  } else {
    profileStatusEl.innerHTML = '';
    profileStatusEl.appendChild(content);
  }
  profileStatusBannerEl.dataset.tone = tone;
}

function hideFeedback() {
  if (feedbackBarEl?.contains(document.activeElement)) {
    document.getElementById('main')?.focus();
  }
  if (feedbackDismissTimer) {
    clearTimeout(feedbackDismissTimer);
    feedbackDismissTimer = null;
  }
  activeUndoHandler = null;
  if (feedbackUndoBtn) {
    feedbackUndoBtn.hidden = true;
    feedbackUndoBtn.disabled = false;
  }
  if (feedbackBarEl) {
    feedbackBarEl.hidden = true;
    delete feedbackBarEl.dataset.tone;
  }
  if (feedbackTextEl) feedbackTextEl.textContent = '';
}

function showFeedback(text, { tone = 'success', onUndo = null, durationMs = 5000 } = {}) {
  if (!feedbackBarEl || !feedbackTextEl) return;
  const undoHadFocus = document.activeElement === feedbackUndoBtn;
  if (feedbackDismissTimer) {
    clearTimeout(feedbackDismissTimer);
    feedbackDismissTimer = null;
  }
  feedbackTextEl.textContent = text;
  feedbackBarEl.dataset.tone = tone;
  feedbackBarEl.hidden = false;

  activeUndoHandler = typeof onUndo === 'function' ? onUndo : null;
  if (feedbackUndoBtn) {
    feedbackUndoBtn.hidden = !activeUndoHandler;
    feedbackUndoBtn.disabled = false;
  }
  if (undoHadFocus && !activeUndoHandler) feedbackCloseBtn?.focus();

  if (durationMs > 0) {
    feedbackDismissTimer = window.setTimeout(() => {
      if (!activeUndoHandler) hideFeedback();
    }, durationMs);
  }
}

function setImpactStats(stats = {}) {
  if (totalHoursEl) totalHoursEl.textContent = stats.totalHours ?? 0;
  if (shiftsCompletedEl) shiftsCompletedEl.textContent = stats.shiftsCompleted ?? 0;
  if (currentStreakEl) currentStreakEl.textContent = stats.currentStreak ?? 0;
}

async function loadShelterAnnouncements() {
  const section = document.getElementById('shelterAnnouncementsSection');
  const list = document.getElementById('shelterAnnouncementsList');
  if (!section || !list) return;
  try {
    const res = await apiRequest('/announcements', { method: 'GET' });
    if (!res.ok) {
      section.hidden = true;
      return;
    }
    const data = await res.json();
    const items = Array.isArray(data.items) ? data.items : [];
    if (!items.length) {
      section.hidden = true;
      list.innerHTML = '';
      return;
    }
    list.innerHTML = items
      .map((item) => {
        const posted = item.posted_on ? String(item.posted_on).slice(0, 10) : '';
        const expires = item.expires_on ? String(item.expires_on).slice(0, 10) : '';
        return `<li>
          <strong>${escapeHtml(item.title || 'Notice')}</strong>
          <p>${escapeHtml(item.body || '')}</p>
          <p class="announcement-meta">Posted ${escapeHtml(posted)}${
            expires ? ` · Until ${escapeHtml(expires)}` : ''
          }</p>
        </li>`;
      })
      .join('');
    section.hidden = false;
  } catch (error) {
    console.error('[Dashboard] announcements error:', error);
    section.hidden = true;
  }
}

async function loadOnboardingChecklist() {
  const el = document.getElementById('onboardingChecklist');
  if (!el) return;
  try {
    const res = await apiRequest('/vetting/me/onboarding', { method: 'GET' });
    if (!res.ok) {
      el.textContent = 'Unable to load onboarding checklist.';
      return;
    }
    const data = await res.json();
    const pendingRefs = Number(data.references_pending || 0);
    const receivedRefs = Number(data.references_received || 0);
    const refLabel =
      receivedRefs > 0
        ? `References received (${receivedRefs})`
        : pendingRefs > 0
          ? `References (${pendingRefs} listed, awaiting staff request)`
          : 'References received (0)';
    const items = [
      ['Profile completed', data.profile_complete],
      ['Profile approved', data.profile_approved],
      [refLabel, receivedRefs > 0],
      ['Clear background check', data.has_clear_background_check],
      ['Waivers accepted', data.waivers_complete],
    ];
    const pipeline = data.pipeline && Array.isArray(data.pipeline.stages) ? data.pipeline : null;
    const pipelineHtml = pipeline
      ? `
        <div class="onboarding-volunteer-box" data-stage="${escapeHtml(pipeline.stage || '')}">
          <ol class="onboarding-step-bar" aria-label="Your onboarding progress">
            ${pipeline.stages
              .map(
                (step) =>
                  `<li class="onboarding-step-pill" data-state="${escapeHtml(step.state || 'upcoming')}"${
                    step.state === 'current' ? ' aria-current="step"' : ''
                  }>${escapeHtml(step.label)}</li>`
              )
              .join('')}
          </ol>
          <p class="onboarding-volunteer-next">
            <strong>Next step:</strong> ${escapeHtml(pipeline.next_step || '')}
            <span class="onboarding-volunteer-owner">Owner: ${escapeHtml(pipeline.owner || 'Volunteer')}</span>
          </p>
        </div>
      `
      : '';
    el.innerHTML = `${pipelineHtml}<ul>${items.map(([label, ok]) => `<li>${ok ? '\u2713' : '\u25cb'} ${escapeHtml(label)}</li>`).join('')}</ul>`;
  } catch (error) {
    console.error('[Dashboard] onboarding checklist error:', error);
    el.textContent = 'Unable to load onboarding checklist.';
  }
}

async function loadInductionChecklist() {
  const card = document.getElementById('inductionChecklistCard');
  const el = document.getElementById('inductionChecklist');
  const summaryEl = document.getElementById('inductionChecklistSummary');
  if (!card || !el) return;
  try {
    const res = await apiRequest('/induction-checklist/me', { method: 'GET' });
    if (!res.ok) {
      card.hidden = true;
      return;
    }
    const data = await res.json();
    const items = Array.isArray(data.items) ? data.items : [];
    if (!items.length) {
      card.hidden = true;
      return;
    }
    card.hidden = false;
    if (summaryEl) {
      summaryEl.textContent = `${data.doneCount || 0} of ${data.total || 0} complete`;
    }
    el.innerHTML = `<ul>${items
      .map((item) => `<li>${item.done ? '\u2713' : '\u25cb'} ${escapeHtml(item.title)}</li>`)
      .join('')}</ul>`;
  } catch (error) {
    console.error('[Dashboard] induction checklist error:', error);
    card.hidden = true;
  }
}

async function loadBuddy() {
  const card = document.getElementById('buddyCard');
  const el = document.getElementById('buddyDetails');
  if (!card || !el) return;
  try {
    const res = await apiRequest('/buddy/me', { method: 'GET' });
    if (!res.ok) {
      card.hidden = true;
      return;
    }
    const data = await res.json();
    const lines = [];
    if (data.as_volunteer?.buddy?.name) {
      lines.push(
        `<p>Your buddy is <strong>${escapeHtml(data.as_volunteer.buddy.name)}</strong>.</p>`
      );
    }
    const mentees = Array.isArray(data.as_buddy) ? data.as_buddy : [];
    if (mentees.length) {
      const names = mentees
        .map((row) => escapeHtml(row.volunteer?.name || 'a volunteer'))
        .join(', ');
      lines.push(
        `<p>You are a buddy for <strong>${names}</strong>.</p>`
      );
    }
    if (!lines.length) {
      card.hidden = true;
      return;
    }
    card.hidden = false;
    el.innerHTML = lines.join('');
  } catch (error) {
    console.error('[Dashboard] buddy error:', error);
    card.hidden = true;
  }
}

function renderBadges(badges = {}) {
  if (badgesListEl) {
    const earned = badges.earned || [];
    if (!earned.length) {
      badgesListEl.innerHTML = '<p>No badges earned yet. Your first shift unlocks First Step.</p>';
    } else {
      badgesListEl.innerHTML = earned
        .map((b) => `<span class="badge-chip">${escapeHtml(b.label)}</span>`)
        .join('');
    }
  }
  if (nextBadgeProgressEl) {
    const next = badges.nextBadgeProgress;
    if (!next) nextBadgeProgressEl.textContent = 'You have earned every badge.';
    else nextBadgeProgressEl.textContent = `Next: ${next.label}: ${next.current} / ${next.target} (${next.percent}%)`;
  }
}

async function fetchAndDisplayHelpedAnimals() {
  if (!helpedAnimalsDetailsEl) return;
  try {
    const res = await apiRequest('/animals/me/helped');
    if (!res.ok) {
      helpedAnimalsDetailsEl.textContent = 'Unable to load animals right now.';
      return;
    }
    const rows = await res.json();
    if (!rows.length) {
      helpedAnimalsDetailsEl.innerHTML = '<p>No animal activity yet. After an accepted shift, log a walk, feed, or socialise from My applications.</p>';
      return;
    }
    helpedAnimalsDetailsEl.innerHTML = `<ul>${rows
      .map(
        (r) =>
          `<li><strong>${escapeHtml(r.name)}</strong> (${escapeHtml(r.species)}): ${escapeHtml(r.activity_count)} log${Number(r.activity_count) === 1 ? '' : 's'}</li>`
      )
      .join('')}</ul>`;
  } catch {
    helpedAnimalsDetailsEl.textContent = 'Unable to load animals right now.';
  }
}

function drawImpactCard(stats) {
  if (!impactCanvas) return;
  const ctx = impactCanvas.getContext('2d');
  const w = impactCanvas.width;
  const h = impactCanvas.height;
  const styles = getComputedStyle(document.documentElement);
  const brand = styles.getPropertyValue('--green').trim() || '#0f766e';
  const ink = styles.getPropertyValue('--on-primary').trim() || '#ffffff';
  ctx.fillStyle = brand;
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = ink;
  ctx.font = 'bold 42px Georgia, serif';
  ctx.fillText('ShelterLink', 48, 70);
  ctx.font = '22px Georgia, serif';
  ctx.fillText('My volunteer impact', 48, 110);
  ctx.font = '28px system-ui, sans-serif';
  ctx.fillText(displayName, 48, 170);
  ctx.font = 'bold 36px system-ui, sans-serif';
  ctx.fillText(`${stats.totalHours ?? 0} hours`, 48, 240);
  ctx.font = '24px system-ui, sans-serif';
  ctx.fillText(`${stats.shiftsCompleted ?? 0} shifts · ${stats.currentStreak ?? 0}-month streak`, 48, 285);
  const earned = stats.badges?.earned || [];
  ctx.font = '20px system-ui, sans-serif';
  ctx.fillText(
    earned.length ? `Badges: ${earned.map((b) => b.label).join(', ')}` : 'Keep going, badges await.',
    48,
    340
  );
  ctx.font = '16px system-ui, sans-serif';
  ctx.globalAlpha = 0.85;
  ctx.fillStyle = ink;
  ctx.fillText(shelterLabel || 'ShelterLink', 48, 390);
  ctx.globalAlpha = 1;
}

function renderCommunityServiceProgress(profile, approvedHours) {
  const card = document.getElementById('communityServiceCard');
  const details = document.getElementById('communityServiceDetails');
  const bar = document.getElementById('communityServiceProgress');
  if (!card || !details) return;
  if (profile?.volunteer_type !== 'community_service' || profile.required_hours == null) {
    card.hidden = true;
    return;
  }
  const target = Number(profile.required_hours) || 0;
  const approved = Number(approvedHours) || 0;
  const remaining = Math.max(target - approved, 0);
  const percent = target > 0 ? Math.min(100, Math.round((approved / target) * 100)) : 0;
  const completed = target > 0 && approved >= target;
  card.hidden = false;
  details.textContent = completed
    ? `Complete: ${approved} / ${target} approved hours.`
    : `${approved} / ${target} approved hours (${remaining} remaining).`;
  if (bar) bar.value = percent;
}

async function fetchAndDisplayStats() {
  try {
    const res = await apiRequest('/stats/me', { method: 'GET' });
    if (!res.ok) {
      setImpactStats();
      return null;
    }
    const stats = await res.json();
    impactSnapshot = stats;
    const brand = await loadBrand();
    shelterLabel = brand && brand.name ? brand.name : '';
    setImpactStats(stats);
    renderBadges(stats.badges || {});
    drawImpactCard(stats);
    return stats;
  } catch (error) {
    console.error('[Dashboard] fetchAndDisplayStats error:', error);
    setImpactStats();
    return null;
  }
}

async function fetchCurrentUser() {
  try {
    const res = await apiRequest('/auth/me', { method: 'GET' });
    if (!res.ok) throw new Error('Failed to load current user');
    return res.json();
  } catch (error) {
    console.error('[Dashboard] fetchCurrentUser error:', error);
    return null;
  }
}

async function fetchProfile() {
  try {
    const res = await apiRequest('/volunteer/profile', { method: 'GET' });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error('Failed to load profile');
    return res.json();
  } catch (error) {
    console.error('[Dashboard] fetchProfile error:', error);
    setProfileStatus('Unable to load profile status. Please try again later.', 'error');
    return undefined;
  }
}

async function fetchPublicDemoFlag() {
  try {
    const res = await fetch(`${API_URL}/public/config`, { credentials: 'include' });
    if (!res.ok) return false;
    const data = await res.json().catch(() => ({}));
    return Boolean(data?.demoMode);
  } catch {
    return false;
  }
}

function renderProfileIncomplete() {
  const link = document.createElement('a');
  link.href = '/pages/volunteer/complete-profile.html';
  link.textContent = 'Complete your profile';
  const fragment = document.createDocumentFragment();
  fragment.append('Your profile is incomplete. ');
  fragment.append(link);
  fragment.append(' to start volunteering.');
  setProfileStatus(fragment, 'warning');
}

function renderProfilePending() {
  setProfileStatus('Profile submitted. Waiting for approval from an administrator.', 'info');
}

function renderProfileApproved() {
  setProfileStatus('', 'success');
}

function renderCachedNote(dateHeader) {
  let time = '';
  if (dateHeader) {
    const d = new Date(dateHeader);
    if (!Number.isNaN(d.getTime())) {
      time = new Intl.DateTimeFormat('en-GB', {
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).format(d);
    }
  }
  const note = document.createElement('p');
  note.className = 'offline-copy-note';
  note.textContent = `Saved copy from ${time || 'earlier'}. You are offline, so this may be out of date.`;
  return note;
}

function setButtonBusy(button, busy, busyLabel) {
  if (!button) return;
  if (busy) {
    button.dataset.origLabel = button.textContent;
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    if (busyLabel) button.textContent = busyLabel;
  } else {
    button.disabled = false;
    button.removeAttribute('aria-busy');
    if (button.dataset.origLabel) {
      button.textContent = button.dataset.origLabel;
      delete button.dataset.origLabel;
    }
  }
}

function asOpportunityList(data) {
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.opportunities)) return data.opportunities;
  if (Array.isArray(data?.data)) return data.data;
  return [];
}

async function commitPendingCancel(appId, { refreshAfter = true } = {}) {
  const key = String(appId);
  const entry = pendingCancels.get(key);
  if (!entry || entry.committed) return;
  entry.committed = true;
  clearTimeout(entry.timerId);

  try {
    const res = await apiRequest(`/applications/${appId}`, { method: 'DELETE' });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      pendingCancels.delete(key);
      if (refreshAfter) await refreshShiftBoard();
      showFeedback(err?.error || 'Could not cancel this shift. Please try again.', {
        tone: 'error',
        durationMs: 6000,
      });
      return;
    }
    pendingCancels.delete(key);
    if (feedbackUndoBtn && activeUndoHandler && feedbackBarEl && !feedbackBarEl.hidden) {
      activeUndoHandler = null;
      if (document.activeElement === feedbackUndoBtn) feedbackCloseBtn?.focus();
      feedbackUndoBtn.hidden = true;
      feedbackDismissTimer = window.setTimeout(() => hideFeedback(), 2500);
    }
    if (refreshAfter) await refreshShiftBoard();
  } catch (error) {
    console.error('[Dashboard] cancel commit error:', error);
    pendingCancels.delete(key);
    if (refreshAfter) await refreshShiftBoard();
    showFeedback('Network error while cancelling. Your shift was kept.', {
      tone: 'error',
      durationMs: 6000,
    });
  }
}

function flushPendingCancelsOnUnload() {
  for (const [key, entry] of pendingCancels.entries()) {
    if (entry.committed) continue;
    entry.committed = true;
    clearTimeout(entry.timerId);
    try {
      fetch(`${API_URL}/applications/${encodeURIComponent(key)}`, {
        method: 'DELETE',
        credentials: 'include',
        keepalive: true,
      });
    } catch {
      /* best effort on page unload */
    }
  }
  pendingCancels.clear();
}

async function handleClaimShift(opp, button) {
  if (!opp) return;
  const hadFocus = document.activeElement === button;
  const oppId = opp.opportunity_id ?? opp.id;
  setButtonBusy(button, true, 'Booking...');
  try {
    const res = await requestWithOverlapCheck('/applications', {
      method: 'POST',
      body: { opportunityId: oppId },
    });
    if (!res) return;
    const body = await res.json().catch(() => ({}));
    if (res.status === 201) {
      const status = body.status || 'accepted';
      await refreshShiftBoard();
      showFeedback(buildConfirmationCopy('claim', opp, { status }), {
        tone: 'success',
        durationMs: 6000,
      });
      if (hadFocus && document.activeElement === document.body) feedbackCloseBtn?.focus();
      return;
    }
    if (res.status === 409) {
      await refreshShiftBoard();
      showFeedback(body?.error || 'You are already booked on this shift.', {
        tone: 'info',
        durationMs: 5000,
      });
      if (hadFocus && document.activeElement === document.body) feedbackCloseBtn?.focus();
      return;
    }
    showFeedback(body?.error || 'Could not claim this shift. Please try again.', {
      tone: 'error',
      durationMs: 6000,
    });
  } catch (error) {
    console.error('[Dashboard] claim shift error:', error);
    showFeedback('Network error while claiming this shift. Try again.', {
      tone: 'error',
      durationMs: 6000,
    });
  } finally {
    setButtonBusy(button, false);
    if (hadFocus && button.isConnected && document.activeElement === document.body) button.focus();
  }
}

async function handleCheckIn(app, button) {
  if (!app) return;
  const hadFocus = document.activeElement === button;
  if (!app.check_in_code) {
    window.location.href = `/pages/volunteer/checkin.html?shift=${encodeURIComponent(app.opportunity_id)}`;
    return;
  }
  setButtonBusy(button, true, 'Checking in...');
  try {
    const res = await apiRequest(`/applications/${app.id}/check-in`, {
      method: 'POST',
      body: { code: app.check_in_code },
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      showFeedback(body?.error || 'Check-in did not work. Try again.', {
        tone: 'error',
        durationMs: 6000,
      });
      return;
    }
    await refreshShiftBoard();
    showFeedback(buildConfirmationCopy('check-in', app), {
      tone: 'success',
      durationMs: 6000,
    });
    if (hadFocus && document.activeElement === document.body) feedbackCloseBtn?.focus();
  } catch (error) {
    console.error('[Dashboard] check-in error:', error);
    showFeedback('Network error while checking in. Try again.', {
      tone: 'error',
      durationMs: 6000,
    });
  } finally {
    setButtonBusy(button, false);
    if (hadFocus && button.isConnected && document.activeElement === document.body) button.focus();
  }
}

async function handleCheckOut(app, button) {
  if (!app) return;
  if (!app.check_in_code) {
    window.location.href = `/pages/volunteer/checkin.html?shift=${encodeURIComponent(app.opportunity_id)}`;
    return;
  }
  setButtonBusy(button, true, 'Checking out...');
  try {
    const res = await apiRequest(`/applications/${app.id}/check-out`, {
      method: 'POST',
      body: { code: app.check_in_code },
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      showFeedback(body?.error || 'Check-out did not work. Try again.', {
        tone: 'error',
        durationMs: 6000,
      });
      return;
    }
    await refreshShiftBoard();
    fetchAndDisplayStats().catch(() => {});
    showFeedback(buildConfirmationCopy('check-out', app), {
      tone: 'success',
      durationMs: 6000,
    });
  } catch (error) {
    console.error('[Dashboard] check-out error:', error);
    showFeedback('Network error while checking out. Try again.', {
      tone: 'error',
      durationMs: 6000,
    });
  } finally {
    setButtonBusy(button, false);
  }
}

async function handleCancelShift(app, button) {
  if (!app) return;
  const hadFocus = document.activeElement === button;
  const key = String(app.id);
  if (pendingCancels.has(key)) return;

  // Commit any earlier pending cancel before starting a new Undo window.
  const previousIds = Array.from(pendingCancels.keys());
  for (const prevId of previousIds) {
    await commitPendingCancel(prevId, { refreshAfter: false });
  }

  const timerId = window.setTimeout(() => {
    commitPendingCancel(key, { refreshAfter: true });
  }, UNDO_CANCEL_WINDOW_MS);

  pendingCancels.set(key, { app, timerId, committed: false });
  renderShiftBoard();

  showFeedback(buildConfirmationCopy('cancel', app), {
    tone: 'undo',
    durationMs: 0,
    onUndo: () => {
      const entry = pendingCancels.get(key);
      if (!entry || entry.committed) return;
      const undoHadFocus = document.activeElement === feedbackUndoBtn;
      clearTimeout(entry.timerId);
      pendingCancels.delete(key);
      renderShiftBoard();
      showFeedback(buildConfirmationCopy('undo-cancel', app), {
        tone: 'success',
        durationMs: 4000,
      });
      if (undoHadFocus) {
        const restoredButton = [...document.querySelectorAll('[data-action="cancel"]')]
          .find((candidate) => candidate.dataset.applicationId === key);
        (restoredButton || feedbackCloseBtn)?.focus();
      }
    },
  });
  if (hadFocus && document.activeElement === document.body) feedbackUndoBtn?.focus();
}

async function handleWithdrawSwap(app, swapId, button) {
  setButtonBusy(button, true, 'Updating...');
  try {
    const res = await apiRequest(`/applications/swaps/${swapId}`, { method: 'DELETE' });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      showFeedback(body?.error || 'Could not withdraw swap.', {
        tone: 'error',
        durationMs: 6000,
      });
      return;
    }
    await refreshShiftBoard();
    showFeedback(buildConfirmationCopy('undo-swap', app), {
      tone: 'success',
      durationMs: 5000,
    });
  } catch (error) {
    console.error('[Dashboard] withdraw swap error:', error);
    showFeedback('Network error while withdrawing swap.', {
      tone: 'error',
      durationMs: 6000,
    });
  } finally {
    setButtonBusy(button, false);
  }
}

async function handleRequestSwap(app, button) {
  setButtonBusy(button, true, 'Offering...');
  try {
    const res = await apiRequest(`/applications/${app.id}/swap`, { method: 'POST' });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      showFeedback(body?.error || 'Could not offer swap.', {
        tone: 'error',
        durationMs: 6000,
      });
      return;
    }
    const swapId = body?.swap?.id;
    await refreshShiftBoard();
    showFeedback(buildConfirmationCopy('swap', app), {
      tone: 'undo',
      durationMs: 8000,
      onUndo: swapId
        ? () => handleWithdrawSwap(app, swapId, null)
        : null,
    });
  } catch (error) {
    console.error('[Dashboard] request swap error:', error);
    showFeedback('Network error while requesting swap.', {
      tone: 'error',
      durationMs: 6000,
    });
  } finally {
    setButtonBusy(button, false);
  }
}

function createShiftActionButtons(app, { primary = false } = {}) {
  const actions = app.actions;
  const wrap = document.createElement('div');
  wrap.className = primary ? 'my-shift-actions my-shift-actions--hero' : 'my-shift-actions';

  const disabledOffline = state.fromCache;

  if (actions.canCheckIn) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'my-shift-btn my-shift-btn--primary';
    btn.dataset.action = 'check-in';
    btn.dataset.applicationId = String(app.id);
    btn.textContent = 'Check in';
    if (disabledOffline) {
      btn.disabled = true;
      btn.title = 'Needs a connection';
    } else {
      btn.addEventListener('click', () => handleCheckIn(app, btn));
    }
    wrap.appendChild(btn);
  } else if (actions.canCheckOut) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'my-shift-btn my-shift-btn--primary';
    btn.dataset.action = 'check-out';
    btn.dataset.applicationId = String(app.id);
    btn.textContent = 'Check out';
    if (disabledOffline) {
      btn.disabled = true;
      btn.title = 'Needs a connection';
    } else {
      btn.addEventListener('click', () => handleCheckOut(app, btn));
    }
    wrap.appendChild(btn);
  }

  if (actions.canCancel) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'my-shift-btn my-shift-btn--cancel secondary';
    btn.dataset.action = 'cancel';
    btn.dataset.applicationId = String(app.id);
    btn.textContent = 'Cancel';
    if (disabledOffline) {
      btn.disabled = true;
      btn.title = 'Needs a connection';
    } else {
      btn.addEventListener('click', () => handleCancelShift(app, btn));
    }
    wrap.appendChild(btn);
  } else if (actions.canRequestSwap) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'my-shift-btn my-shift-btn--secondary secondary';
    btn.dataset.action = 'swap';
    btn.dataset.applicationId = String(app.id);
    btn.textContent = 'Offer swap';
    if (disabledOffline) {
      btn.disabled = true;
      btn.title = 'Needs a connection';
    } else {
      btn.addEventListener('click', () => handleRequestSwap(app, btn));
    }
    wrap.appendChild(btn);
  } else if (actions.hasOpenSwap && !actions.checkedIn && !actions.checkedOut) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'my-shift-btn my-shift-btn--secondary secondary';
    btn.dataset.action = 'withdraw-swap';
    btn.dataset.applicationId = String(app.id);
    btn.textContent = 'Withdraw swap';
    if (disabledOffline) {
      btn.disabled = true;
      btn.title = 'Needs a connection';
    } else {
      btn.addEventListener('click', () => handleWithdrawSwap(app, app.open_swap_id, btn));
    }
    wrap.appendChild(btn);
  }

  return wrap;
}

function renderNextShift(next) {
  if (!nextShiftDetailsEl) return;
  nextShiftDetailsEl.replaceChildren();

  if (state.fromCache) {
    nextShiftDetailsEl.appendChild(renderCachedNote(state.cacheDateHeader));
  }

  if (!next) {
    if (nextShiftStatusTagEl) nextShiftStatusTagEl.hidden = true;
    const msg = document.createElement('p');
    msg.className = 'my-shifts-empty';
    if (!state.profileComplete) {
      msg.textContent = 'Complete your profile to start claiming shifts.';
    } else if (!state.profileApproved) {
      msg.textContent = 'Your shifts will appear here once staff approve your profile.';
    } else {
      msg.textContent = 'No upcoming shift booked yet. Tap Claim on an open shift below.';
    }
    nextShiftDetailsEl.appendChild(msg);
    if (state.profileApproved) {
      const actions = document.createElement('div');
      actions.className = 'my-shift-actions my-shift-actions--hero';
      const jump = document.createElement('a');
      jump.href = '#openShiftsSection';
      jump.className = 'my-shift-btn my-shift-btn--primary';
      jump.setAttribute('role', 'button');
      jump.textContent = 'See open shifts';
      actions.appendChild(jump);
      nextShiftDetailsEl.appendChild(actions);
    }
    return;
  }

  const actions = next.actions;
  if (nextShiftStatusTagEl) {
    nextShiftStatusTagEl.hidden = false;
    nextShiftStatusTagEl.textContent = actions.statusLabel;
    nextShiftStatusTagEl.className = `my-shift-tag my-shift-tag--${actions.statusTone}`;
  }

  const title = document.createElement('p');
  title.className = 'my-next-shift-title';
  title.textContent = next.opportunity_title || 'Volunteer shift';

  const when = document.createElement('p');
  when.className = 'my-next-shift-when';
  when.textContent = formatShiftWhen(next.opportunity_start_date, next.opportunity_end_date);

  const location = document.createElement('p');
  location.className = 'my-next-shift-where';
  location.textContent = next.opportunity_location || 'Location TBA';

  nextShiftDetailsEl.append(title, when, location);

  if (actions.checkedIn && next.checked_in_at) {
    const checkedDate = parseShiftDate(next.checked_in_at);
    const note = document.createElement('p');
    note.className = 'my-shift-note';
    note.textContent = checkedDate
      ? `Checked in at ${formatTimeLabel(checkedDate)}.`
      : 'Checked in.';
    nextShiftDetailsEl.appendChild(note);
  } else if (actions.checkedOut) {
    const outDate = parseShiftDate(next.checked_out_at);
    const note = document.createElement('p');
    note.className = 'my-shift-note';
    note.textContent = outDate
      ? `Checked out at ${formatTimeLabel(outDate)}. Your hours are recorded.`
      : 'Checked out. Your hours are recorded.';
    nextShiftDetailsEl.appendChild(note);
  } else if (actions.withinWindow && next.check_in_code) {
    const codeLine = document.createElement('p');
    codeLine.className = 'my-shift-code';
    codeLine.innerHTML = `Poster code: <code>${escapeHtml(next.check_in_code)}</code>`;
    nextShiftDetailsEl.appendChild(codeLine);
  } else if (actions.withinCutoff && !actions.checkedIn && !actions.checkedOut) {
    const note = document.createElement('p');
    note.className = 'my-shift-note';
    note.textContent = actions.hasOpenSwap
      ? 'Swap open for other volunteers to cover.'
      : `Within the ${actions.cutoffHours}-hour cutoff. Offer a swap if you cannot attend.`;
    nextShiftDetailsEl.appendChild(note);
  }

  const actionRow = createShiftActionButtons(next, { primary: true });
  if (actionRow.childElementCount > 0) {
    nextShiftDetailsEl.appendChild(actionRow);
  }
}

function renderUpcomingShifts(otherShifts) {
  if (!upcomingShiftsListEl) return;
  upcomingShiftsListEl.replaceChildren();

  if (upcomingShiftsSummaryEl) {
    if (!otherShifts.length) {
      upcomingShiftsSummaryEl.textContent = 'No other upcoming shifts booked.';
    } else {
      upcomingShiftsSummaryEl.textContent = `${otherShifts.length} more upcoming ${otherShifts.length === 1 ? 'shift' : 'shifts'}`;
    }
  }

  if (!otherShifts.length) {
    const empty = document.createElement('p');
    empty.className = 'my-shifts-empty';
    empty.textContent = 'Nothing else on your rota yet.';
    upcomingShiftsListEl.appendChild(empty);
    return;
  }

  const list = document.createElement('ul');
  list.className = 'my-shift-list';

  otherShifts.forEach((app) => {
    const li = document.createElement('li');
    li.className = 'my-shift-row';
    li.dataset.applicationId = String(app.id);

    const head = document.createElement('div');
    head.className = 'my-shift-row-head';

    const title = document.createElement('span');
    title.className = 'my-shift-row-title';
    title.textContent = app.opportunity_title || 'Volunteer shift';

    const tag = document.createElement('span');
    tag.className = `my-shift-tag my-shift-tag--${app.actions.statusTone}`;
    tag.textContent = app.actions.statusLabel;

    head.append(title, tag);

    const meta = document.createElement('p');
    meta.className = 'my-shift-row-meta';
    const whenText = formatShiftWhen(app.opportunity_start_date, app.opportunity_end_date);
    const placeText = app.opportunity_location || 'Location TBA';
    meta.textContent = `${whenText} · ${placeText}`;

    li.append(head, meta);

    const actionRow = createShiftActionButtons(app, { primary: false });
    if (actionRow.childElementCount > 0) {
      li.appendChild(actionRow);
    }

    list.appendChild(li);
  });

  upcomingShiftsListEl.appendChild(list);
}

function renderOpenShifts(openShifts, totalOpenCount) {
  if (!openShiftsListEl) return;
  openShiftsListEl.replaceChildren();

  if (allOpenShiftsLinkEl) {
    allOpenShiftsLinkEl.textContent =
      totalOpenCount > openShifts.length
        ? `All ${totalOpenCount} shifts`
        : 'All shifts';
  }

  if (!state.profileComplete) {
    if (openShiftsSummaryEl) openShiftsSummaryEl.textContent = 'Complete your profile first.';
    const p = document.createElement('p');
    p.className = 'my-shifts-empty';
    p.innerHTML = '<a href="/pages/volunteer/complete-profile.html">Complete your profile</a> to claim open shifts.';
    openShiftsListEl.appendChild(p);
    return;
  }

  if (!state.profileApproved) {
    if (openShiftsSummaryEl) openShiftsSummaryEl.textContent = 'Waiting for profile approval.';
    const p = document.createElement('p');
    p.className = 'my-shifts-empty';
    p.textContent = 'You can claim open shifts as soon as staff approve your profile.';
    openShiftsListEl.appendChild(p);
    return;
  }

  if (openShiftsSummaryEl) {
    openShiftsSummaryEl.textContent = totalOpenCount
      ? `${totalOpenCount} open ${totalOpenCount === 1 ? 'shift' : 'shifts'} you can join in one tap.`
      : 'No open shifts right now.';
  }

  if (!openShifts.length) {
    const empty = document.createElement('div');
    empty.className = 'my-shifts-empty';
    empty.innerHTML = emptyStateHtml({
      title: 'No open shifts to claim right now. Find a shift to join its waitlist.',
      actions: [{ label: 'Find shifts', href: '/pages/volunteer/browse-shifts.html' }],
    });
    openShiftsListEl.appendChild(empty);
    return;
  }

  const list = document.createElement('ul');
  list.className = 'my-shift-list';

  openShifts.forEach((opp) => {
    const li = document.createElement('li');
    li.className = 'my-shift-row';
    li.dataset.opportunityId = String(opp.opportunity_id);

    const head = document.createElement('div');
    head.className = 'my-shift-row-head';

    const title = document.createElement('span');
    title.className = 'my-shift-row-title';
    title.textContent = opp.title || 'Volunteer shift';
    head.appendChild(title);

    if (opp.needsCover) {
      const coverTag = document.createElement('span');
      coverTag.className = 'my-shift-tag my-shift-tag--cover';
      coverTag.textContent = 'Needs cover';
      head.appendChild(coverTag);
    }

    const meta = document.createElement('p');
    meta.className = 'my-shift-row-meta';
    const whenText = formatShiftWhen(opp.start_date, opp.end_date);
    const placeText = opp.location || 'Location TBA';
    const placesText =
      opp.placesLeft != null
        ? `${opp.placesLeft} ${opp.placesLeft === 1 ? 'place' : 'places'} left`
        : 'Open places';
    meta.textContent = `${whenText} · ${placeText} · ${placesText}`;

    const actionRow = document.createElement('div');
    actionRow.className = 'my-shift-actions';

    const claimBtn = document.createElement('button');
    claimBtn.type = 'button';
    claimBtn.className = 'my-shift-btn my-shift-btn--claim';
    claimBtn.dataset.action = 'claim';
    claimBtn.dataset.opportunityId = String(opp.opportunity_id);
    claimBtn.textContent = 'Claim';
    if (state.fromCache) {
      claimBtn.disabled = true;
      claimBtn.title = 'Needs a connection';
    } else {
      claimBtn.addEventListener('click', () => handleClaimShift(opp, claimBtn));
    }
    actionRow.appendChild(claimBtn);

    li.append(head, meta, actionRow);
    list.appendChild(li);
  });

  openShiftsListEl.appendChild(list);
}

function renderUrgentCoverCards(cards) {
  if (!urgentCoverSectionEl || !urgentCoverListEl) return;
  urgentCoverListEl.replaceChildren();

  if (!state.profileApproved || !cards.length) {
    urgentCoverSectionEl.hidden = true;
    return;
  }

  urgentCoverSectionEl.hidden = false;
  if (urgentCoverSummaryEl) {
    urgentCoverSummaryEl.textContent =
      cards.length === 1
        ? '1 urgent shift matches your qualifications. Tap Claim to take a place.'
        : `${cards.length} urgent shifts match your qualifications. Tap Claim to take a place.`;
  }

  cards.forEach((card) => {
    const article = document.createElement('article');
    article.className = 'urgent-cover-card';
    article.dataset.opportunityId = String(card.opportunity_id);

    const head = document.createElement('div');
    head.className = 'urgent-cover-card-head';

    const tag = document.createElement('span');
    tag.className = 'urgent-cover-tag';
    tag.textContent = 'Urgent cover';

    const need = document.createElement('span');
    need.className = 'urgent-cover-need';
    need.textContent = card.need_label;

    head.append(tag, need);

    const title = document.createElement('h3');
    title.className = 'urgent-cover-card-title';
    title.textContent = card.title || 'Volunteer shift';

    const summary = document.createElement('p');
    summary.className = 'urgent-cover-card-summary';
    summary.textContent = card.headline || card.summary_line || '';

    const meta = document.createElement('p');
    meta.className = 'urgent-cover-card-meta';
    const whenText = formatShiftWhen(card.start_date, card.end_date);
    const placeText = card.location || 'Location TBA';
    meta.textContent = `${whenText} \u00b7 ${placeText}`;

    const qual = document.createElement('p');
    qual.className = 'urgent-cover-card-qual';
    qual.textContent = card.qualification_rule;

    const actions = document.createElement('div');
    actions.className = 'urgent-cover-card-actions';

    const claimBtn = document.createElement('button');
    claimBtn.type = 'button';
    claimBtn.className = 'my-shift-btn my-shift-btn--claim';
    claimBtn.dataset.action = 'claim-urgent';
    claimBtn.dataset.opportunityId = String(card.opportunity_id);
    claimBtn.textContent = 'Claim';
    if (state.fromCache) {
      claimBtn.disabled = true;
      claimBtn.title = 'Needs a connection';
    } else {
      claimBtn.addEventListener('click', () => handleClaimShift(card, claimBtn));
    }
    actions.appendChild(claimBtn);

    article.append(head, title, summary, meta, qual, actions);
    urgentCoverListEl.appendChild(article);
  });
}

function renderShiftBoard() {
  const appliedIds = state.applications
    .map((app) => app.opportunity_id)
    .filter((id) => id != null);

  const urgentCards = state.profileApproved
    ? filterActiveUrgentCards(state.urgentCoverCards, {
        heldQualifications: state.qualifications,
        appliedOpportunityIds: appliedIds,
      })
    : [];

  const vm = buildMyShiftsViewModel({
    applications: state.applications,
    opportunities: state.opportunities,
    qualifications: state.qualifications,
    pendingCancelIds: Array.from(pendingCancels.keys()),
    urgentCoverIds: urgentCards.map((c) => c.opportunity_id),
    profileApproved: state.profileApproved,
    demoMode: state.demoMode,
  });

  renderUrgentCoverCards(urgentCards);
  renderNextShift(vm.nextShift);
  renderUpcomingShifts(vm.otherShifts);
  renderOpenShifts(vm.openShifts, vm.totalOpenCount);
}

async function refreshShiftBoard() {
  try {
    const [appsRes, oppsRes, urgentRes] = await Promise.all([
      apiRequest('/applications/my-applications', { method: 'GET' }),
      state.profileApproved
        ? apiRequest('/opportunities', { method: 'GET' })
        : Promise.resolve(null),
      state.profileApproved
        ? apiRequest('/opportunities/urgent-cover', { method: 'GET' })
        : Promise.resolve(null),
    ]);

    if (appsRes && appsRes.ok) {
      state.fromCache = appsRes.headers.get('X-SL-From-Cache') === '1';
      state.cacheDateHeader = appsRes.headers.get('Date');
      const apps = await appsRes.json();
      state.applications = Array.isArray(apps) ? apps : [];
    }

    if (oppsRes && oppsRes.ok) {
      const oppsData = await oppsRes.json();
      state.opportunities = asOpportunityList(oppsData);
    }

    if (urgentRes && urgentRes.ok) {
      const urgentData = await urgentRes.json();
      state.urgentCoverCards = Array.isArray(urgentData?.cards) ? urgentData.cards : [];
    } else if (!state.profileApproved) {
      state.urgentCoverCards = [];
    }

    renderShiftBoard();
  } catch (error) {
    console.error('[Dashboard] refreshShiftBoard error:', error);
    if (nextShiftDetailsEl) {
      nextShiftDetailsEl.textContent = 'Unable to load your shifts right now.';
    }
  }
}

async function fetchAndDisplayRecommended() {
  if (!recommendedDetailsEl) return;
  try {
    const res = await apiRequest('/tags/recommended', { method: 'GET' });
    if (!res.ok) {
      recommendedDetailsEl.textContent = 'Unable to load recommendations.';
      return;
    }
    const rows = await res.json();
    if (!Array.isArray(rows) || !rows.length) {
      recommendedDetailsEl.innerHTML = 'No recommendations yet. <a href="/pages/volunteer/complete-profile.html">Add interest tags</a> or browse open shifts.';
      return;
    }
    const list = document.createElement('div');
    list.className = 'recommended-list';
    rows.forEach((opp) => {
      const item = document.createElement('div');
      item.className = 'recommended-item';
      const tags = (opp.tags || []).map((t) => `<span class="tag-chip-display">${escapeHtml(t.name)}</span>`).join('');
      const start = opp.start_date ? formatShiftWhen(opp.start_date, opp.end_date) : 'Flexible';
      item.innerHTML = `<a href="/pages/volunteer/browse-shifts.html">${escapeHtml(opp.title || 'Opportunity')}</a><br/><small>${escapeHtml(start)} · ${escapeHtml(opp.location || 'Location TBA')}</small>${tags ? `<div>${tags}</div>` : ''}`;
      list.appendChild(item);
    });
    recommendedDetailsEl.innerHTML = '';
    recommendedDetailsEl.appendChild(list);
  } catch (error) {
    console.error('[Dashboard] recommended error:', error);
    recommendedDetailsEl.textContent = 'Unable to load recommendations.';
  }
}

function statusLabel(status) {
  if (status === 'expired') return 'Expired';
  if (status === 'expires_today') return 'Expires today';
  if (status === 'expiring_soon') return 'Expiring soon';
  if (status === 'never_expires') return 'Never expires';
  return 'Valid';
}

function renderQualifications(rows) {
  if (!myQualificationsDetailsEl) return;
  if (!Array.isArray(rows) || !rows.length) {
    myQualificationsDetailsEl.textContent = 'No qualifications awarded yet.';
    return;
  }
  myQualificationsDetailsEl.innerHTML = `<ul style="margin:0;padding-left:1.1rem;">${rows
    .map((q) => {
      const expires = q.expires_at ? `expires ${String(q.expires_at).slice(0, 10)}` : 'never expires';
      return `<li><strong>${escapeHtml(q.name)}</strong>: ${escapeHtml(expires)} (${escapeHtml(statusLabel(q.status))})</li>`;
    })
    .join('')}</ul>`;
}

async function fetchAndDisplayQualifications() {
  try {
    const res = await apiRequest('/qualifications/mine', { method: 'GET' });
    if (!res.ok) {
      if (myQualificationsDetailsEl) myQualificationsDetailsEl.textContent = 'Unable to load qualifications.';
      return [];
    }
    const rows = await res.json();
    state.qualifications = Array.isArray(rows) ? rows : [];
    renderQualifications(state.qualifications);
    return state.qualifications;
  } catch (error) {
    console.error('[Dashboard] qualifications error:', error);
    if (myQualificationsDetailsEl) myQualificationsDetailsEl.textContent = 'Unable to load qualifications.';
    return [];
  }
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

async function fetchAndDisplayDocuments() {
  if (!myDocumentsDetailsEl) return;
  try {
    const res = await apiRequest('/documents/mine', { method: 'GET' });
    if (!res.ok) {
      myDocumentsDetailsEl.textContent = 'Unable to load documents.';
      return;
    }
    const docs = await res.json();
    if (!Array.isArray(docs) || !docs.length) {
      myDocumentsDetailsEl.textContent = 'No documents uploaded yet.';
      return;
    }
    myDocumentsDetailsEl.innerHTML = `<ul style="margin:0;padding-left:1.1rem;">${docs
      .map((d) => {
        const label = d.label || d.original_name || 'Document';
        const expires = d.expires_at ? ` · expires ${String(d.expires_at).slice(0, 10)}` : '';
        return `<li><a href="/api/documents/${encodeURIComponent(d.id)}/download">${escapeHtml(label)}</a> (${escapeHtml(formatBytes(d.size))}${escapeHtml(expires)})</li>`;
      })
      .join('')}</ul>`;
  } catch (error) {
    console.error('[Dashboard] documents error:', error);
    myDocumentsDetailsEl.textContent = 'Unable to load documents.';
  }
}

function setDocUploadMessage(text, tone = 'neutral') {
  if (!documentUploadMessage) return;
  if (!text) {
    documentUploadMessage.textContent = '';
    return;
  }
  documentUploadMessage.className = tone === 'error' ? 'error' : tone === 'success' ? 'success' : '';
  documentUploadMessage.textContent = text;
}

async function handleDocumentUpload(event) {
  event.preventDefault();
  setDocUploadMessage();
  const file = documentFileInput?.files?.[0];
  if (!file) {
    setDocUploadMessage('Please choose a file', 'error');
    return;
  }
  if (file.size > 5 * 1024 * 1024) {
    setDocUploadMessage('File too large. Maximum size is 5MB.', 'error');
    return;
  }
  const formData = new FormData();
  formData.append('file', file);
  const label = (documentLabelInput?.value || '').trim();
  if (label) formData.append('label', label);
  try {
    const res = await fetch(`${API_URL}/documents`, {
      method: 'POST',
      credentials: 'include',
      body: formData,
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setDocUploadMessage(data?.error || 'Upload failed', 'error');
      return;
    }
    setDocUploadMessage('Document uploaded', 'success');
    documentUploadForm?.reset();
    await fetchAndDisplayDocuments();
  } catch (error) {
    console.error('[Dashboard] document upload error:', error);
    setDocUploadMessage('Network error while uploading', 'error');
  }
}

function renderIcalFeed(data) {
  if (!icalFeedDetailsEl) return;
  icalUrl = data?.url || '';
  icalFeedDetailsEl.replaceChildren();
  if (icalUrl) {
    const intro = document.createElement('p');
    intro.textContent = 'Subscribe in your calendar app using the buttons below. Reset the link if it was shared by mistake.';
    const input = document.createElement('input');
    input.type = 'text';
    input.readOnly = true;
    input.value = icalUrl;
    input.setAttribute('aria-label', 'Calendar feed URL');
    input.addEventListener('focus', () => input.select());
    icalFeedDetailsEl.append(intro, input);
    const links = buildCalendarSubscribeUrls(icalUrl);
    if (appleCalLink) {
      appleCalLink.href = links.apple;
      appleCalLink.hidden = false;
    }
    if (googleCalLink) {
      googleCalLink.href = links.google;
      googleCalLink.hidden = false;
    }
    if (copyIcalButton) copyIcalButton.hidden = false;
    return;
  }
  if (appleCalLink) appleCalLink.hidden = true;
  if (googleCalLink) googleCalLink.hidden = true;
  if (copyIcalButton) copyIcalButton.hidden = true;
  if (data?.configured) {
    icalFeedDetailsEl.textContent = 'Your private calendar feed is active. Reset the link to copy a new subscribe URL (the old one stops working).';
    return;
  }
  icalFeedDetailsEl.textContent = 'Feed unavailable.';
}

async function fetchAndDisplayIcalFeed() {
  if (!icalFeedDetailsEl) return;
  try {
    const res = await apiRequest('/me/ical-feed', { method: 'GET' });
    if (!res.ok) {
      icalFeedDetailsEl.textContent = 'Unable to load calendar feed.';
      return;
    }
    renderIcalFeed(await res.json());
  } catch (error) {
    console.error('[Dashboard] ical feed error:', error);
    icalFeedDetailsEl.textContent = 'Unable to load calendar feed.';
  }
}

function resetIcalFeed() {
  if (!icalFeedDetailsEl) return;
  showConfirm({
    heading: 'Reset calendar link?',
    body: 'The current subscribe URL will stop working. Calendar apps will need the new link.',
    confirmText: 'Reset link',
    cancelText: 'Keep link',
    onConfirm: async () => {
      try {
        const res = await apiRequest('/me/ical-feed/reset', { method: 'POST' });
        if (!res.ok) {
          icalFeedDetailsEl.textContent = 'Unable to reset calendar feed.';
          return;
        }
        renderIcalFeed(await res.json());
      } catch (error) {
        console.error('[Dashboard] ical feed reset error:', error);
        icalFeedDetailsEl.textContent = 'Unable to reset calendar feed.';
      }
    },
  });
}

function setExportButtonLoading(loading) {
  if (!exportHoursCsvButton) return;
  exportHoursCsvButton.disabled = loading;
  exportHoursCsvButton.setAttribute('aria-busy', loading ? 'true' : 'false');
}

function getFilenameFromDisposition(contentDisposition) {
  const match = /filename="?([^"]+)"?/i.exec(contentDisposition || '');
  return match?.[1] || `my-hours-${new Date().toISOString().slice(0, 10)}.csv`;
}

async function exportMyHoursCSV() {
  setExportButtonLoading(true);
  try {
    const response = await fetch(`${API_URL}/export/my-hours`, {
      method: 'GET',
      credentials: 'include',
    });
    if (!response.ok) throw new Error(`Export failed (${response.status})`);
    const blob = await response.blob();
    const downloadUrl = URL.createObjectURL(blob);
    const filename = getFilenameFromDisposition(response.headers.get('Content-Disposition'));
    const link = document.createElement('a');
    link.href = downloadUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(downloadUrl);
  } catch (error) {
    console.error('[Dashboard] exportMyHoursCSV error:', error);
    showFeedback('Unable to export CSV right now. Please try again.', { tone: 'error' });
  } finally {
    setExportButtonLoading(false);
  }
}

async function exportMyData(format = 'json') {
  const buttons = [exportMyDataButton, exportMyDataJsonButton, exportMyDataZipButton].filter(Boolean);
  buttons.forEach((btn) => {
    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
  });
  try {
    const qs = format === 'zip' ? '?format=zip' : '';
    const response = await fetch(`${API_URL}/volunteer/data-export${qs}`, {
      method: 'GET',
      credentials: 'include',
    });
    if (!response.ok) throw new Error(`Export failed (${response.status})`);
    const blob = await response.blob();
    const fallback = format === 'zip'
      ? `my-shelterlink-data-${new Date().toISOString().slice(0, 10)}.zip`
      : `my-shelterlink-data-${new Date().toISOString().slice(0, 10)}.json`;
    const filename = getFilenameFromDisposition(response.headers.get('Content-Disposition')) || fallback;
    const downloadUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = downloadUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(downloadUrl);
  } catch (error) {
    console.error('[Dashboard] exportMyData error:', error);
    showFeedback('Unable to download your data right now. Please try again.', { tone: 'error' });
  } finally {
    buttons.forEach((btn) => {
      btn.disabled = false;
      btn.setAttribute('aria-busy', 'false');
    });
  }
}

async function init() {
  mountInstallPrompt(document.getElementById('installPrompt'));
  mountPushToggle(document.getElementById('pushToggle'));

  feedbackUndoBtn?.addEventListener('click', () => {
    if (typeof activeUndoHandler === 'function') {
      const handler = activeUndoHandler;
      activeUndoHandler = null;
      handler();
    }
  });
  feedbackCloseBtn?.addEventListener('click', () => hideFeedback());
  window.addEventListener('pagehide', flushPendingCancelsOnUnload);

  await requireAuth();

  const [user, demoMode, profile] = await Promise.all([
    fetchCurrentUser(),
    fetchPublicDemoFlag(),
    fetchProfile(),
  ]);

  state.demoMode = demoMode;
  if (user && userNameEl) {
    displayName = user.first_name || user.name || 'Volunteer';
    userNameEl.textContent = displayName;
  }

  // Load lightweight header/checklist panels in parallel.
  const sideLoads = [
    loadOnboardingChecklist(),
    loadShelterAnnouncements(),
    loadInductionChecklist(),
    loadBuddy(),
  ];

  if (profile === null) {
    state.profileComplete = false;
    state.profileApproved = false;
    renderProfileIncomplete();
    setImpactStats();
    renderShiftBoard();
  } else if (profile && profile.approved) {
    state.profileComplete = true;
    state.profileApproved = true;
    renderProfileApproved();
    await fetchAndDisplayQualifications();
    await refreshShiftBoard();
    const stats = await fetchAndDisplayStats();
    renderCommunityServiceProgress(profile, stats?.totalHours);
    sideLoads.push(
      fetchAndDisplayRecommended(),
      fetchAndDisplayDocuments(),
      fetchAndDisplayIcalFeed(),
      fetchAndDisplayHelpedAnimals()
    );
  } else if (profile) {
    state.profileComplete = true;
    state.profileApproved = false;
    renderProfilePending();
    setImpactStats();
    await fetchAndDisplayQualifications();
    renderShiftBoard();
    if (recommendedDetailsEl) {
      recommendedDetailsEl.textContent = 'Recommendations appear once your profile is approved.';
    }
    sideLoads.push(fetchAndDisplayDocuments());
  }

  await Promise.allSettled(sideLoads);

  documentUploadForm?.addEventListener('submit', handleDocumentUpload);
  if (logoutButton) {
    logoutButton.addEventListener('click', (event) => {
      event.preventDefault();
      logout();
    });
  }
  if (exportHoursCsvButton) {
    exportHoursCsvButton.addEventListener('click', (event) => {
      event.preventDefault();
      exportMyHoursCSV();
    });
  }
  if (exportMyDataButton) {
    exportMyDataButton.addEventListener('click', (event) => {
      event.preventDefault();
      exportMyData('json');
    });
  }
  if (exportMyDataJsonButton) {
    exportMyDataJsonButton.addEventListener('click', (event) => {
      event.preventDefault();
      exportMyData('json');
    });
  }
  if (exportMyDataZipButton) {
    exportMyDataZipButton.addEventListener('click', (event) => {
      event.preventDefault();
      exportMyData('zip');
    });
  }
  if (downloadImpactButton) {
    downloadImpactButton.addEventListener('click', () => {
      if (!impactCanvas) return;
      if (impactSnapshot) drawImpactCard(impactSnapshot);
      const link = document.createElement('a');
      link.download = `shelterlink-impact-${new Date().toISOString().slice(0, 10)}.png`;
      link.href = impactCanvas.toDataURL('image/png');
      link.click();
    });
  }
  if (copyIcalButton) {
    copyIcalButton.addEventListener('click', async () => {
      if (!icalUrl) return;
      try {
        await navigator.clipboard.writeText(icalUrl);
        copyIcalButton.textContent = 'Copied';
        setTimeout(() => {
          copyIcalButton.textContent = 'Copy link';
        }, 1500);
      } catch {
        const input = icalFeedDetailsEl.querySelector('input');
        if (input) input.select();
      }
    });
  }
  if (resetIcalButton) {
    resetIcalButton.addEventListener('click', (event) => {
      event.preventDefault();
      resetIcalFeed();
    });
  }
}

document.addEventListener('DOMContentLoaded', init);
