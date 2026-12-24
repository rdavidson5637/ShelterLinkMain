import { apiRequest } from '../config.js';
import { requireAuth, checkAuth, logout, isStaffOrAdminRole, applyRoleVisibility} from '../auth.js';
import { formatDateOnly } from '../utils/dateFormat.js';
import { createStatusBadge } from '../components/statusBadge.js';
import { createOverflowMenu, createIdentityCell } from '../components/overflowMenu.js';
import { isAdminRole } from '../utils/roles.js';
import { initBookingPolicy, isTrustedUser, canManageTrust, setTrusted } from './booking-policy.js';
import { emptyStateHtml } from '../utils/emptyStates.js';
import { requestWithOverlapCheck } from '../utils/shiftOverlap.js';

const statusFilter = document.getElementById('statusFilter');
const messageEl = document.getElementById('message');
const logoutButton = document.getElementById('logoutButton');
const notesModal = document.getElementById('notesModal');
const rejectNotesInput = document.getElementById('rejectNotes');
const cancelModalButton = document.getElementById('cancelModalButton');
const submitModalButton = document.getElementById('submitModalButton');
const referencesModal = document.getElementById('referencesModal');
const referencesModalTitle = document.getElementById('references-modal-title');
const referencesModalSubtitle = document.getElementById('referencesModalSubtitle');
const referencesModalMessage = document.getElementById('referencesModalMessage');
const referencesModalList = document.getElementById('referencesModalList');
const applicationReferenceForm = document.getElementById('applicationReferenceForm');
const appRefSubmitButton = document.getElementById('appRefSubmitButton');
const closeReferencesModalButton = document.getElementById('closeReferencesModalButton');
const closeReferencesModalFooterButton = document.getElementById('closeReferencesModalFooterButton');

let applications = [];
let pendingRejectId = null;
let activeRefUserId = null;
let activeRefVolunteerName = '';
let tableBody;

function setMessage(text, tone = 'neutral') {
  if (!messageEl) return;
  if (!text) {
    messageEl.innerHTML = '';
    return;
  }
  const cls = tone === 'error' ? 'error' : tone === 'success' ? 'success' : '';
  const note = document.createElement('p');
  if (cls) note.className = cls;
  note.textContent = text;
  messageEl.replaceChildren(note);
}

function closeModal() {
  pendingRejectId = null;
  if (rejectNotesInput) rejectNotesInput.value = '';
  if (notesModal && typeof notesModal.close === 'function') {
    notesModal.close();
  }
}

function openModal(applicationId) {
  pendingRejectId = applicationId;
  if (notesModal && typeof notesModal.showModal === 'function') {
    notesModal.showModal();
  }
}

function volunteerName(app) {
  return `${app.first_name || ''} ${app.last_name || ''}`.trim() || app.name || 'N/A';
}

function setRefModalMessage(text, tone = 'neutral') {
  if (!referencesModalMessage) return;
  referencesModalMessage.replaceChildren();
  if (!text) return;
  const p = document.createElement('p');
  if (tone === 'error') p.className = 'error';
  else if (tone === 'success') p.className = 'success';
  p.textContent = text;
  referencesModalMessage.appendChild(p);
}

function summarizeReferences(refs = []) {
  if (!Array.isArray(refs) || !refs.length) {
    return { text: 'None listed', tone: 'muted' };
  }
  const received = refs.filter((r) => r.status === 'received');
  const flagged = received.filter((r) => r.is_suitable === 0);
  const requested = refs.filter((r) => r.status === 'requested');
  const pending = refs.filter((r) => r.status === 'pending');
  const declined = refs.filter((r) => r.status === 'declined');
  const expired = refs.filter((r) => r.status === 'expired');

  if (flagged.length) {
    return { text: `${received.length} received (flagged unsuitable)`, tone: 'danger' };
  }
  if (received.length) {
    const suitableCount = received.filter((r) => r.is_suitable === 1).length;
    const suffix = suitableCount ? ' (suitable)' : '';
    return { text: `${received.length} received${suffix}`, tone: 'ok' };
  }
  if (requested.length) {
    return { text: `${requested.length} requested`, tone: 'warn' };
  }
  if (pending.length) {
    const first = pending[0].referee_name ? `: ${pending[0].referee_name}` : '';
    return {
      text: `${pending.length} ready to send${first}`,
      tone: 'warn',
    };
  }
  if (declined.length) {
    return { text: `${declined.length} declined`, tone: 'muted' };
  }
  if (expired.length) {
    return { text: `${expired.length} expired`, tone: 'muted' };
  }
  return { text: `${refs.length} listed`, tone: 'muted' };
}

function referenceStatusText(ref) {
  switch (ref.status) {
    case 'pending':
      return 'Not yet requested';
    case 'requested':
      return ref.expires_at
        ? `Requested (expires ${String(ref.expires_at).slice(0, 10)})`
        : 'Requested';
    case 'received':
      return ref.responded_at
        ? `Received ${String(ref.responded_at).slice(0, 10)}`
        : 'Received';
    case 'declined':
      return 'Declined';
    case 'expired':
      return 'Expired';
    default:
      return String(ref.status || 'Unknown');
  }
}

function closeReferencesModal() {
  activeRefUserId = null;
  activeRefVolunteerName = '';
  setRefModalMessage('');
  if (applicationReferenceForm) applicationReferenceForm.reset();
  if (referencesModal && typeof referencesModal.close === 'function') {
    referencesModal.close();
  }
}

function renderReferencesModalList(userId, refs = []) {
  if (!referencesModalList) return;
  referencesModalList.replaceChildren();
  if (!refs.length) {
    const empty = document.createElement('p');
    empty.className = 'ref-meta';
    empty.textContent = 'This applicant has not listed a referee yet.';
    referencesModalList.appendChild(empty);
    return;
  }

  const ul = document.createElement('ul');
  ul.className = 'ref-list';
  refs.forEach((ref) => {
    const li = document.createElement('li');
    li.className = 'ref-row';

    const header = document.createElement('div');
    header.className = 'ref-row-header';
    const nameEl = document.createElement('strong');
    nameEl.textContent = ref.referee_name || 'Referee';
    const statusEl = document.createElement('span');
    statusEl.className = 'ref-status';
    statusEl.textContent = referenceStatusText(ref);
    header.append(nameEl, statusEl);
    li.appendChild(header);

    const meta = document.createElement('p');
    meta.className = 'ref-meta';
    const bits = [ref.referee_email || ''];
    if (ref.referee_relationship) bits.push(ref.referee_relationship);
    if (ref.status === 'received' && ref.is_suitable != null) {
      bits.push(ref.is_suitable ? 'Suitable: yes' : 'Suitable: no');
    }
    meta.textContent = bits.filter(Boolean).join(' · ');
    li.appendChild(meta);

    if (ref.comments) {
      const comments = document.createElement('p');
      comments.className = 'ref-comments';
      comments.textContent = ref.comments;
      li.appendChild(comments);
    }

    if (ref.status === 'pending' || ref.status === 'expired') {
      const sendBtn = document.createElement('button');
      sendBtn.type = 'button';
      sendBtn.className = 'button-small';
      sendBtn.textContent =
        ref.status === 'expired' ? 'Resend reference request' : 'Send reference request';
      sendBtn.addEventListener('click', async () => {
        sendBtn.disabled = true;
        setRefModalMessage('');
        try {
          const res = await apiRequest(`/vetting/volunteers/${userId}/references/${ref.id}/send`, {
            method: 'POST',
            body: {},
          });
          const body = await res.json().catch(() => ({}));
          if (!res.ok) {
            setRefModalMessage(body.error || 'Failed to send reference request.', 'error');
            sendBtn.disabled = false;
            return;
          }
          setRefModalMessage(
            `Reference request emailed to ${ref.referee_email}. Link expires in 14 days.`,
            'success'
          );
          await refreshReferencesModal(userId);
          await fetchApplications();
        } catch (error) {
          console.error('[Admin] send reference error:', error);
          setRefModalMessage('Network error while sending reference request.', 'error');
          sendBtn.disabled = false;
        }
      });
      li.appendChild(sendBtn);
    }

    ul.appendChild(li);
  });
  referencesModalList.appendChild(ul);
}

async function refreshReferencesModal(userId) {
  if (!referencesModalList) return;
  try {
    const res = await apiRequest(`/vetting/volunteers/${userId}/references`, { method: 'GET' });
    if (!res.ok) {
      setRefModalMessage('Unable to load references for this volunteer.', 'error');
      return;
    }
    const refs = await res.json();
    renderReferencesModalList(userId, Array.isArray(refs) ? refs : []);
  } catch (error) {
    console.error('[Admin] load references error:', error);
    setRefModalMessage('Network error while loading references.', 'error');
  }
}

async function openReferencesModal(app) {
  if (!app || app.user_id == null) return;
  activeRefUserId = app.user_id;
  activeRefVolunteerName = volunteerName(app);
  if (referencesModalTitle) {
    referencesModalTitle.textContent = `References for ${activeRefVolunteerName}`;
  }
  if (referencesModalSubtitle) {
    referencesModalSubtitle.textContent =
      'Reference request emails are only sent when you click Send. Referee links expire after 14 days.';
  }
  setRefModalMessage('');
  renderReferencesModalList(app.user_id, Array.isArray(app.references) ? app.references : []);
  if (referencesModal && typeof referencesModal.showModal === 'function') {
    referencesModal.showModal();
  }
  await refreshReferencesModal(app.user_id);
}

function buildReferencesCell(app) {
  const wrap = document.createElement('div');
  wrap.className = 'ref-cell';
  const summary = summarizeReferences(app.references);
  const text = document.createElement('span');
  text.className = `ref-summary ref-summary--${summary.tone}`;
  text.textContent = summary.text;
  wrap.appendChild(text);

  if (app.user_id != null) {
    const hasPending = Array.isArray(app.references) && app.references.some((r) => r.status === 'pending');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = hasPending ? 'button-small' : 'secondary button-small';
    btn.textContent = hasPending
      ? 'Review & send'
      : Array.isArray(app.references) && app.references.length
        ? 'View'
        : 'Request';
    btn.addEventListener('click', () => openReferencesModal(app));
    wrap.appendChild(btn);
  }
  return wrap;
}

function waitlistPositionWithinOpportunity(app, peers) {
  const ordered = peers
    .filter((a) => a.status === 'waitlisted' && a.opportunity_id === app.opportunity_id)
    .slice()
    .sort((a, b) => {
      const ta = new Date(a.applied_at || a.created_at || 0).getTime();
      const tb = new Date(b.applied_at || b.created_at || 0).getTime();
      if (ta !== tb) return ta - tb;
      return Number(a.application_id || a.id) - Number(b.application_id || b.id);
    });
  const idx = ordered.findIndex(
    (a) => String(a.application_id || a.id) === String(app.application_id || app.id)
  );
  return idx >= 0 ? idx + 1 : null;
}

function buildApplicationActions(app, isAccepted, isPast) {
  const actions = document.createElement('div');
  actions.className = 'row-actions';

  const approveBtn = document.createElement('button');
  approveBtn.type = 'button';
  approveBtn.textContent = app.status === 'waitlisted' ? 'Accept from waitlist' : 'Approve';
  approveBtn.classList.add('contrast', 'button-small');
  approveBtn.addEventListener('click', () => handleStatusChange(app.id, 'accepted'));
  actions.appendChild(approveBtn);

  const menuItems = [{ label: 'Reject', destructive: true, onSelect: () => openModal(app.id) }];
  if (canManageTrust() && app.user_id != null) {
    const trusted = isTrustedUser(app.user_id);
    menuItems.unshift({
      label: trusted ? 'Remove trusted status' : 'Trust to book instantly',
      onSelect: () => setTrusted(app.user_id, !trusted),
    });
  }
  if (isAccepted && isPast && !Number(app.no_show)) {
    menuItems.unshift({ label: 'Mark no-show', onSelect: () => markNoShow(app.id) });
  }
  actions.appendChild(createOverflowMenu({ items: menuItems }));
  if (Number(app.no_show)) {
    actions.appendChild(createStatusBadge('no-show'));
  }
  return actions;
}

function appendApplicationRow(app, options = {}) {
  const tr = document.createElement('tr');
  if (options.groupClass) tr.className = options.groupClass;

  const suffix =
    app.status === 'waitlisted' && options.position ? ` (#${options.position})` : '';
  const isAccepted = app.status === 'accepted' || app.status === 'approved';
  const startRaw = app.opportunity_start_date || app.opportunity_end_date;
  const startDate = startRaw ? new Date(startRaw) : null;
  const isPast =
    startDate &&
    !Number.isNaN(startDate.getTime()) &&
    startDate.getTime() < Date.now() - 24 * 60 * 60 * 1000;

  const titleTd = document.createElement('td');
  titleTd.textContent = app.opportunity_title || 'Opportunity';

  const dateTd = document.createElement('td');
  dateTd.textContent = formatDateOnly(app.created_at || app.applied_at) || 'N/A';

  const statusTd = document.createElement('td');
  statusTd.appendChild(createStatusBadge(app.status, { suffix }));

  const refsTd = document.createElement('td');
  refsTd.appendChild(buildReferencesCell(app));

  const actionsTd = document.createElement('td');
  actionsTd.appendChild(buildApplicationActions(app, isAccepted, isPast));

  tr.append(
    createIdentityCell(volunteerName(app), app.email || ''),
    titleTd,
    dateTd,
    statusTd,
    refsTd,
    actionsTd
  );
  tableBody.appendChild(tr);

  const cardList = document.getElementById('applicationsCardList');
  if (cardList) {
    const card = document.createElement('article');
    card.className = 'person-card';
    if (options.groupClass) card.classList.add(options.groupClass);
    const name = document.createElement('strong');
    name.textContent = volunteerName(app);
    const email = document.createElement('small');
    email.textContent = app.email || '';
    const meta = document.createElement('p');
    meta.className = 'person-card-meta';
    meta.textContent = `${app.opportunity_title || 'Opportunity'} · ${formatDateOnly(app.created_at || app.applied_at) || ''}`;
    const refLine = buildReferencesCell(app);
    card.append(
      name,
      email,
      createStatusBadge(app.status, { suffix }),
      meta,
      refLine,
      buildApplicationActions(app, isAccepted, isPast)
    );
    cardList.appendChild(card);
  }
}

function renderRows() {
  if (!tableBody) return;
  tableBody.innerHTML = '';
  const cardList = document.getElementById('applicationsCardList');
  if (cardList) cardList.innerHTML = '';

  if (!applications.length) {
    setMessage('');
    const status = statusFilter?.value || '';
    const html =
      status === 'pending'
        ? emptyStateHtml({ title: 'No applications waiting for a decision. See your shifts, where volunteers can apply.', actions: [{ label: 'See your shifts', href: '/pages/admin/opportunities.html' }] })
        : emptyStateHtml({ title: 'No applications with this status. Go back to the ones waiting for a decision.', actions: [{ label: 'Show waiting applications', href: '/pages/admin/review-applications.html' }] });
    tableBody.innerHTML = `<tr><td colspan="7">${html}</td></tr>`;
    if (cardList) cardList.innerHTML = html;
    return;
  }
  setMessage('');

  const waitlisted = applications
    .filter((app) => app.status === 'waitlisted')
    .slice()
    .sort((a, b) => {
      const oppCmp = String(a.opportunity_title || '').localeCompare(String(b.opportunity_title || ''));
      if (oppCmp !== 0) return oppCmp;
      const ta = new Date(a.applied_at || a.created_at || 0).getTime();
      const tb = new Date(b.applied_at || b.created_at || 0).getTime();
      if (ta !== tb) return ta - tb;
      return Number(a.application_id || a.id) - Number(b.application_id || b.id);
    });
  const others = applications.filter((app) => app.status !== 'waitlisted');

  if (waitlisted.length) {
    const header = document.createElement('tr');
    const th = document.createElement('td');
    th.colSpan = 6;
    th.className = 'waitlist-group-heading';
    th.innerHTML = '<strong>Waitlisted applicants</strong> (oldest first)';
    header.appendChild(th);
    tableBody.appendChild(header);

    waitlisted.forEach((app) => {
      appendApplicationRow(app, {
        groupClass: 'waitlisted-row',
        position: waitlistPositionWithinOpportunity(app, waitlisted),
      });
    });
  }

  others.forEach((app) => appendApplicationRow(app));
}

async function fetchApplications() {
  const status = statusFilter?.value === 'all' ? '' : statusFilter?.value || 'pending';
  setMessage('Loading applications...');
  try {
    const query = status ? `?status=${encodeURIComponent(status)}` : '';
    const res = await apiRequest(`/applications${query}`, { method: 'GET' });
    if (!res.ok) {
      setMessage('Failed to load applications.', 'error');
      applications = [];
      if (tableBody) tableBody.innerHTML = '';
      const cardList = document.getElementById('applicationsCardList');
      if (cardList) cardList.innerHTML = '';
      return;
    }
    applications = await res.json();
    renderRows();
  } catch (error) {
    console.error('[Admin] fetchApplications error:', error);
    setMessage('Network error while loading applications.', 'error');
  }
}

async function handleStatusChange(applicationId, status, notes = null) {
  try {
    const res = await requestWithOverlapCheck(`/applications/${applicationId}`, {
      method: 'PUT',
      body: { status, notes },
    }, {
      question: 'Accept this one too?',
      confirmText: 'Yes, accept anyway',
      cancelText: 'No, leave it waiting',
    });
    if (!res) return;

    if (!res.ok) {
      const errorBody = await res.json().catch(() => ({}));
      setMessage(errorBody?.error || 'Failed to update application.', 'error');
      return;
    }

    setMessage(`Application ${status}.`, 'success');
    await fetchApplications();
  } catch (error) {
    console.error('[Admin] handleStatusChange error:', error);
    setMessage('Network error while updating application.', 'error');
  }
}

async function markNoShow(applicationId) {
  const confirmed = window.confirm('Mark this volunteer as a no-show for this past shift?');
  if (!confirmed) return;
  try {
    const res = await apiRequest(`/applications/${applicationId}/no-show`, {
      method: 'PATCH',
    });
    if (!res.ok) {
      const errorBody = await res.json().catch(() => ({}));
      setMessage(errorBody?.error || 'Failed to mark no-show.', 'error');
      return;
    }
    setMessage('Marked as no-show.', 'success');
    await fetchApplications();
  } catch (error) {
    console.error('[Admin] markNoShow error:', error);
    setMessage('Network error while marking no-show.', 'error');
  }
}

function attachEventListeners() {
  if (statusFilter) {
    statusFilter.addEventListener('change', fetchApplications);
  }

  if (logoutButton) {
    logoutButton.addEventListener('click', (event) => {
      event.preventDefault();
      logout();
    });
  }

  if (cancelModalButton) {
    cancelModalButton.addEventListener('click', () => {
      closeModal();
    });
  }

  if (submitModalButton) {
    submitModalButton.addEventListener('click', async () => {
      if (!pendingRejectId) {
        closeModal();
        return;
      }
      const notes = rejectNotesInput?.value || null;
      await handleStatusChange(pendingRejectId, 'rejected', notes);
      closeModal();
    });
  }

  closeReferencesModalButton?.addEventListener('click', closeReferencesModal);
  closeReferencesModalFooterButton?.addEventListener('click', closeReferencesModal);

  applicationReferenceForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!activeRefUserId) return;
    setRefModalMessage('');
    const data = new FormData(applicationReferenceForm);
    const referee_name = String(data.get('referee_name') || '').trim();
    const referee_email = String(data.get('referee_email') || '').trim();
    const referee_relationship = String(data.get('referee_relationship') || '').trim();
    if (!referee_name || !referee_email) {
      setRefModalMessage('Enter both referee name and email address.', 'error');
      return;
    }
    if (appRefSubmitButton) appRefSubmitButton.disabled = true;
    try {
      const res = await apiRequest(`/vetting/volunteers/${activeRefUserId}/references`, {
        method: 'POST',
        body: {
          referee_name,
          referee_email,
          ...(referee_relationship ? { referee_relationship } : {}),
        },
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setRefModalMessage(body.error || 'Failed to send reference request.', 'error');
        return;
      }
      applicationReferenceForm.reset();
      setRefModalMessage(
        `Reference request emailed to ${referee_email}. Link expires in 14 days.`,
        'success'
      );
      await refreshReferencesModal(activeRefUserId);
      await fetchApplications();
    } catch (error) {
      console.error('[Admin] request reference error:', error);
      setRefModalMessage('Network error while sending reference request.', 'error');
    } finally {
      if (appRefSubmitButton) appRefSubmitButton.disabled = false;
    }
  });
}

async function enforceAdmin() {
  const user = await checkAuth();
  if (!isStaffOrAdminRole(user)) {
    window.location.href = '/login.html';
    return null;
  }
  applyRoleVisibility(user);
  return user;
}

async function init() {
  tableBody = document.getElementById('applicationsTableBody');
  await requireAuth();
  const user = await enforceAdmin();
  attachEventListeners();
  await initBookingPolicy({ isAdmin: isAdminRole(user), onChange: renderRows });
  await fetchApplications();
}

document.addEventListener('DOMContentLoaded', init);
