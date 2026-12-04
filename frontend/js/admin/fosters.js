import { apiRequest } from '../config.js';
import { requireAuth, checkAuth, logout, isStaffOrAdminRole, applyRoleVisibility } from '../auth.js';
import { escapeHtml } from '../utils/escapeHtml.js';
import { emptyStateHtml } from '../utils/emptyStates.js';

const messageEl = document.getElementById('message');
const homesStatusFilter = document.getElementById('homesStatusFilter');
const homesList = document.getElementById('homesList');
const reviewPanel = document.getElementById('reviewPanel');
const reviewPanelHeading = document.getElementById('reviewPanelHeading');
const reviewForm = document.getElementById('reviewForm');
const cancelReviewBtn = document.getElementById('cancelReviewBtn');

const placementForm = document.getElementById('placementForm');
const placementAnimalSelect = document.getElementById('placement_animal_id');
const placementUserSelect = document.getElementById('placement_user_id');

const placementsStatusFilter = document.getElementById('placementsStatusFilter');
const placementsList = document.getElementById('placementsList');
const endPlacementPanel = document.getElementById('endPlacementPanel');
const endPlacementHeading = document.getElementById('endPlacementHeading');
const endPlacementForm = document.getElementById('endPlacementForm');
const cancelEndPlacementBtn = document.getElementById('cancelEndPlacementBtn');

const requestForm = document.getElementById('requestForm');
const animalSelect = document.getElementById('animal_id');
const requestsList = document.getElementById('requestsList');
const logoutButton = document.getElementById('logoutButton');

const SPECIES_LABELS = {
  dog: 'Dogs',
  cat: 'Cats',
  small_animal: 'Small animals',
  other: 'Other',
};

let allHomesCache = [];

function setMessage(type, text) {
  if (!messageEl) return;
  if (!text) {
    messageEl.innerHTML = '';
    return;
  }
  messageEl.innerHTML = `<p class="${type === 'error' ? 'error' : 'success'}">${escapeHtml(text)}</p>`;
}

function carerName(row) {
  return (
    `${row.first_name || ''} ${row.last_name || ''}`.trim() ||
    row.name ||
    row.email ||
    `User ${row.user_id}`
  );
}

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

function formatPets(home) {
  const parts = [];
  if (Number(home.has_other_dogs) === 1) parts.push('Dogs');
  if (Number(home.has_other_cats) === 1) parts.push('Cats');
  if (home.other_pets) parts.push(home.other_pets);
  return parts.length ? parts.join(', ') : 'None listed';
}

function formatAnimals(home) {
  const species = (home.animals_can_take || []).map((s) => SPECIES_LABELS[s] || s);
  const size = home.max_foster_size ? `up to ${home.max_foster_size}` : '';
  if (!species.length && !size) return 'Not specified';
  if (!species.length) return size;
  return size ? `${species.join(', ')} (${size})` : species.join(', ');
}

function formatHomeSetup(home) {
  const bits = [home.home_type || 'unspecified'];
  if (Number(home.has_garden) === 1) {
    bits.push(Number(home.garden_secure) === 1 ? 'secure garden' : 'garden');
  }
  if (Number(home.has_children_under_16) === 1) bits.push('children under 16');
  if (Number(home.can_medicate) === 1) bits.push('can medicate');
  return bits.join(', ');
}

function statusBadge(status) {
  if (status === 'approved' || status === 'active') {
    return `<span class="badge badge--approved">${escapeHtml(status)}</span>`;
  }
  if (status === 'pending') {
    return '<span class="badge badge--pending">pending</span>';
  }
  const label = status === 'returned_early' ? 'returned early' : status || 'unknown';
  return `<span class="badge badge--neutral">${escapeHtml(label)}</span>`;
}

function collectRequirements() {
  const requirements = {};
  const homeType = document.getElementById('req_home_type')?.value;
  const size = document.getElementById('req_max_foster_size')?.value;
  if (homeType) requirements.home_type = homeType;
  if (size) requirements.max_foster_size = size;
  if (document.getElementById('req_has_garden')?.checked) requirements.has_garden = 1;
  if (document.getElementById('req_garden_secure')?.checked) requirements.garden_secure = 1;
  if (document.getElementById('req_can_medicate')?.checked) requirements.can_medicate = 1;
  if (document.getElementById('req_no_other_cats')?.checked) requirements.has_other_cats = 0;
  if (document.getElementById('req_no_other_dogs')?.checked) requirements.has_other_dogs = 0;
  if (document.getElementById('req_no_children')?.checked) requirements.has_children_under_16 = 0;
  return requirements;
}

async function loadAnimals() {
  const res = await apiRequest('/animals');
  if (!res.ok) return;
  const animals = await res.json();
  const options = (animals || []).map((a) => ({
    id: a.id,
    label: `${a.name} (${a.species}) - ${a.status}`,
  }));

  for (const sel of [animalSelect, placementAnimalSelect]) {
    if (!sel) continue;
    sel.innerHTML = '<option value="">Select animal</option>';
    options.forEach((item) => {
      const opt = document.createElement('option');
      opt.value = item.id;
      opt.textContent = item.label;
      sel.appendChild(opt);
    });
  }
}

function populateApprovedCarerSelect(homes) {
  if (!placementUserSelect) return;
  const approved = (homes || []).filter((h) => h.status === 'approved');
  placementUserSelect.innerHTML = approved.length
    ? '<option value="">Select approved carer</option>'
    : '<option value="">No approved foster carers yet</option>';
  approved.forEach((h) => {
    const opt = document.createElement('option');
    opt.value = h.user_id;
    const summary = (h.animals_can_take || []).map((s) => SPECIES_LABELS[s] || s).join(', ');
    opt.textContent = summary ? `${carerName(h)} (${summary})` : carerName(h);
    placementUserSelect.appendChild(opt);
  });
}

function openReviewPanel(home, defaultStatus) {
  if (!reviewPanel) return;
  document.getElementById('review_user_id').value = home.user_id;
  document.getElementById('review_status').value = defaultStatus || home.status || 'approved';
  document.getElementById('review_notes').value = home.review_notes || '';
  if (reviewPanelHeading) {
    reviewPanelHeading.textContent = `Review foster home: ${carerName(home)}`;
  }
  reviewPanel.hidden = false;
  reviewPanel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

async function loadHomes() {
  const statusFilter = homesStatusFilter?.value || 'all';
  const allRes = await apiRequest('/fosters/homes?status=all');
  if (!allRes.ok) {
    homesList.innerHTML = '<p class="error">Unable to load foster homes.</p>';
    return;
  }
  const allData = await allRes.json();
  allHomesCache = allData.homes || [];
  populateApprovedCarerSelect(allHomesCache);

  const visible =
    statusFilter === 'all'
      ? allHomesCache
      : allHomesCache.filter((h) => h.status === statusFilter);

  if (!visible.length) {
    homesList.innerHTML =
      '<p class="foster-empty">No foster home offers match this filter yet.</p>';
    return;
  }

  homesList.innerHTML = `
    <div class="table-wrapper">
      <table class="foster-table">
        <thead>
          <tr>
            <th>Volunteer</th>
            <th>Home</th>
            <th>Other pets</th>
            <th>Animals</th>
            <th>Status</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody>
          ${visible
            .map((h) => {
              const name = carerName(h);
              const contactBits = [h.email, h.phone].filter(Boolean).join(' · ');
              const reviewed = h.reviewed_at
                ? `Reviewed ${String(h.reviewed_at).slice(0, 10)}${
                    h.reviewer_name ? ` by ${h.reviewer_name}` : ''
                  }`
                : '';
              return `<tr>
                <td>
                  <strong>${escapeHtml(name)}</strong>
                  ${contactBits ? `<div class="foster-cell-meta">${escapeHtml(contactBits)}</div>` : ''}
                  ${h.notes ? `<div class="foster-cell-meta">Note: ${escapeHtml(h.notes)}</div>` : ''}
                </td>
                <td>${escapeHtml(formatHomeSetup(h))}</td>
                <td>${escapeHtml(formatPets(h))}</td>
                <td>${escapeHtml(formatAnimals(h))}</td>
                <td>
                  ${statusBadge(h.status)}
                  ${reviewed ? `<div class="foster-cell-meta">${escapeHtml(reviewed)}</div>` : ''}
                  ${
                    h.review_notes
                      ? `<div class="foster-cell-meta">Staff note: ${escapeHtml(h.review_notes)}</div>`
                      : ''
                  }
                </td>
                <td class="foster-actions-cell">
                  ${
                    h.status !== 'approved'
                      ? `<button type="button" class="button-small review-home-btn" data-user-id="${escapeHtml(h.user_id)}" data-decision="approved">Approve</button>`
                      : ''
                  }
                  ${
                    h.status !== 'declined'
                      ? `<button type="button" class="secondary button-small review-home-btn" data-user-id="${escapeHtml(h.user_id)}" data-decision="declined">${
                          h.status === 'approved' ? 'Revoke' : 'Decline'
                        }</button>`
                      : `<button type="button" class="secondary button-small review-home-btn" data-user-id="${escapeHtml(h.user_id)}" data-decision="approved">Review</button>`
                  }
                </td>
              </tr>`;
            })
            .join('')}
        </tbody>
      </table>
    </div>
  `;

  homesList.querySelectorAll('.review-home-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const uid = Number(btn.dataset.userId);
      const home = allHomesCache.find((item) => Number(item.user_id) === uid);
      if (home) {
        openReviewPanel(home, btn.dataset.decision);
      }
    });
  });
}

async function handleReviewSubmit(event) {
  event.preventDefault();
  setMessage();
  const userId = document.getElementById('review_user_id')?.value;
  const status = document.getElementById('review_status')?.value;
  const review_notes = document.getElementById('review_notes')?.value.trim() || null;

  const res = await apiRequest(`/fosters/homes/${userId}/review`, {
    method: 'PUT',
    body: { status, review_notes },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    setMessage('error', body.error || 'Failed to save review decision');
    return;
  }
  reviewPanel.hidden = true;
  setMessage('success', body.message || 'Foster home decision saved.');
  await loadHomes();
}

async function handleCreatePlacement(event) {
  event.preventDefault();
  setMessage();
  const payload = {
    animal_id: Number(placementAnimalSelect.value),
    user_id: Number(placementUserSelect.value),
    started_on: document.getElementById('placement_started_on').value,
    expected_end_on: document.getElementById('placement_expected_end_on').value || null,
    ended_on: document.getElementById('placement_ended_on').value || null,
    notes: document.getElementById('placement_notes').value.trim() || null,
  };

  const res = await apiRequest('/fosters/placements', { method: 'POST', body: payload });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    setMessage('error', body.error || 'Failed to record placement');
    return;
  }
  placementForm.reset();
  const startInput = document.getElementById('placement_started_on');
  if (startInput) startInput.value = todayIso();
  setMessage('success', 'Foster placement recorded.');
  await loadAnimals();
  await loadPlacements();
}

function openEndPlacementPanel(placement) {
  if (!endPlacementPanel) return;
  document.getElementById('end_placement_id').value = placement.id;
  document.getElementById('end_ended_on').value = todayIso();
  document.getElementById('end_status').value = 'ended';
  document.getElementById('end_animal_status').value = 'available';
  document.getElementById('end_notes').value = placement.notes || '';
  if (endPlacementHeading) {
    endPlacementHeading.textContent = `End placement: ${placement.animal_name || `Animal #${placement.animal_id}`}`;
  }
  endPlacementPanel.hidden = false;
  endPlacementPanel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

async function handleEndPlacementSubmit(event) {
  event.preventDefault();
  setMessage();
  const id = document.getElementById('end_placement_id')?.value;
  const payload = {
    ended_on: document.getElementById('end_ended_on')?.value || null,
    status: document.getElementById('end_status')?.value || 'ended',
    animal_status: document.getElementById('end_animal_status')?.value || 'available',
    notes: document.getElementById('end_notes')?.value.trim() || null,
  };

  const res = await apiRequest(`/fosters/placements/${id}/end`, {
    method: 'POST',
    body: payload,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    setMessage('error', body.error || 'Failed to end placement');
    return;
  }
  endPlacementPanel.hidden = true;
  setMessage('success', 'Placement ended.');
  await loadAnimals();
  await loadPlacements();
}

async function loadPlacements() {
  const status = placementsStatusFilter?.value || 'active';
  const res = await apiRequest(`/fosters/placements?status=${encodeURIComponent(status)}`);
  if (!res.ok) {
    placementsList.innerHTML = '<p class="error">Unable to load placements.</p>';
    return;
  }
  const data = await res.json();
  const placements = data.placements || data;
  if (!placements.length) {
    placementsList.innerHTML = '<p class="foster-empty">No placements match this filter.</p>';
    return;
  }

  placementsList.innerHTML = `
    <div class="table-wrapper">
      <table class="foster-table">
        <thead>
          <tr>
            <th>Animal</th>
            <th>Foster carer</th>
            <th>Start date</th>
            <th>Expected end</th>
            <th>End date</th>
            <th>Days</th>
            <th>Status</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody>
          ${placements
            .map(
              (p) => `<tr>
                <td>
                  <strong>${escapeHtml(p.animal_name || `Animal #${p.animal_id}`)}</strong>
                  ${p.notes ? `<div class="foster-cell-meta">${escapeHtml(p.notes)}</div>` : ''}
                </td>
                <td>${escapeHtml(carerName(p))}</td>
                <td>${escapeHtml(String(p.started_on || '').slice(0, 10))}</td>
                <td>${escapeHtml(p.expected_end_on ? String(p.expected_end_on).slice(0, 10) : '-')}</td>
                <td>${escapeHtml(p.ended_on ? String(p.ended_on).slice(0, 10) : '-')}</td>
                <td>${p.days_elapsed != null ? escapeHtml(p.days_elapsed) : '-'}</td>
                <td>${statusBadge(p.status)}</td>
                <td>
                  ${
                    p.status === 'active'
                      ? `<button type="button" class="secondary button-small end-placement" data-id="${escapeHtml(p.id)}">End placement</button>`
                      : '-'
                  }
                </td>
              </tr>`
            )
            .join('')}
        </tbody>
      </table>
    </div>
  `;

  placementsList.querySelectorAll('.end-placement').forEach((btn) => {
    btn.addEventListener('click', () => {
      const pid = Number(btn.dataset.id);
      const found = placements.find((item) => Number(item.id) === pid);
      if (found) openEndPlacementPanel(found);
    });
  });
}

async function loadRequests() {
  const res = await apiRequest('/fosters/requests?status=open');
  if (!res.ok) {
    requestsList.innerHTML = '<p class="error">Unable to load requests.</p>';
    return;
  }
  const requests = await res.json();
  if (!requests.length) {
    requestsList.innerHTML = emptyStateHtml({ title: 'No open foster requests. Post a request when an animal needs a foster home.', actions: [{ label: 'Post a foster request', href: '#requestForm' }] });
    return;
  }

  const list = document.createElement('ul');
  list.className = 'foster-ruled-list';
  for (const req of requests) {
    const item = document.createElement('li');
    item.innerHTML = `
      <div class="foster-ruled-main">
        <div class="foster-row-head">
          <strong>${escapeHtml(req.animal_name || `Animal #${req.animal_id}`)}</strong>
          <span class="foster-meta">
            ${escapeHtml(req.urgency || 'planned')} · needed ${escapeHtml(String(req.needed_from || '').slice(0, 10))} · ${escapeHtml(req.pending_offers || 0)} pending offer(s)
          </span>
        </div>
        <p>${escapeHtml(req.description || 'No description.')}</p>
        <div class="offers-wrap" data-request-id="${escapeHtml(req.id)}">Loading offers...</div>
      </div>
      <div class="foster-ruled-actions">
        <button type="button" class="secondary button-small cancel-request" data-id="${escapeHtml(req.id)}">Cancel request</button>
      </div>
    `;
    list.appendChild(item);
    loadOffers(req.id, item.querySelector('.offers-wrap'));
  }

  requestsList.innerHTML = '';
  requestsList.appendChild(list);

  requestsList.querySelectorAll('.cancel-request').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!window.confirm('Cancel this foster request?')) return;
      const resCancel = await apiRequest(`/fosters/requests/${btn.dataset.id}/cancel`, {
        method: 'POST',
        body: {},
      });
      if (!resCancel.ok) {
        const body = await resCancel.json().catch(() => ({}));
        setMessage('error', body.error || 'Failed to cancel');
        return;
      }
      setMessage('success', 'Request cancelled.');
      await loadRequests();
    });
  });
}

async function loadOffers(requestId, container) {
  const res = await apiRequest(`/fosters/requests/${requestId}/offers`);
  if (!res.ok) {
    container.innerHTML = '<p class="error">Unable to load offers.</p>';
    return;
  }
  const offers = await res.json();
  if (!offers.length) {
    container.innerHTML = '<p class="foster-meta">No offers yet.</p>';
    return;
  }

  container.innerHTML = `<ul class="foster-offers-sublist">${offers
    .map((o) => {
      const name = carerName(o);
      return `<li>
        <strong>${escapeHtml(name)}</strong> (${escapeHtml(o.status)})
        ${o.note ? `<span>: ${escapeHtml(o.note)}</span>` : ''}
        ${
          o.status === 'pending'
            ? ` <button type="button" class="button-small confirm-offer" data-offer-id="${escapeHtml(o.id)}">Confirm placement</button>`
            : ''
        }
      </li>`;
    })
    .join('')}</ul>`;

  container.querySelectorAll('.confirm-offer').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!window.confirm('Confirm this foster offer and create a placement?')) return;
      const resConfirm = await apiRequest(`/fosters/offers/${btn.dataset.offerId}/confirm`, {
        method: 'POST',
        body: {},
      });
      const body = await resConfirm.json().catch(() => ({}));
      if (!resConfirm.ok) {
        setMessage('error', body.error || 'Failed to confirm offer');
        return;
      }
      setMessage('success', 'Placement confirmed.');
      await loadAnimals();
      await loadRequests();
      await loadPlacements();
    });
  });
}

async function handleCreateRequest(event) {
  event.preventDefault();
  setMessage();
  const payload = {
    animal_id: Number(animalSelect.value),
    urgency: document.getElementById('urgency').value,
    needed_from: document.getElementById('needed_from').value,
    expected_duration_days: document.getElementById('expected_duration_days').value || null,
    requirements: collectRequirements(),
    description: document.getElementById('description').value || null,
  };
  const res = await apiRequest('/fosters/requests', { method: 'POST', body: payload });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    setMessage('error', body.error || 'Failed to create request');
    return;
  }
  requestForm.reset();
  setMessage('success', 'Foster request created.');
  await loadRequests();
}

async function init() {
  await requireAuth();
  const user = await checkAuth();
  applyRoleVisibility(user);
  if (!isStaffOrAdminRole(user)) {
    window.location.href = '/pages/volunteer/dashboard.html';
    return;
  }

  const startInput = document.getElementById('placement_started_on');
  if (startInput && !startInput.value) startInput.value = todayIso();

  homesStatusFilter?.addEventListener('change', loadHomes);
  placementsStatusFilter?.addEventListener('change', loadPlacements);
  reviewForm?.addEventListener('submit', handleReviewSubmit);
  cancelReviewBtn?.addEventListener('click', () => {
    reviewPanel.hidden = true;
  });
  placementForm?.addEventListener('submit', handleCreatePlacement);
  endPlacementForm?.addEventListener('submit', handleEndPlacementSubmit);
  cancelEndPlacementBtn?.addEventListener('click', () => {
    endPlacementPanel.hidden = true;
  });
  requestForm?.addEventListener('submit', handleCreateRequest);
  logoutButton?.addEventListener('click', (e) => {
    e.preventDefault();
    logout();
  });

  await Promise.all([loadAnimals(), loadHomes(), loadPlacements(), loadRequests()]);
}

document.addEventListener('DOMContentLoaded', init);
