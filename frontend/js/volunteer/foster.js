import { apiRequest } from '../config.js';
import { requireAuth } from '../auth.js';
import { escapeHtml } from '../utils/escapeHtml.js';

const messageEl = document.getElementById('message');
const matchingList = document.getElementById('matchingList');
const placementsList = document.getElementById('placementsList');
const emergencyBanner = document.getElementById('emergencyBanner');
const emergencyPhoneEl = document.getElementById('emergencyPhone');

const homeForm = document.getElementById('fosterHomeForm');
const statusBadgeEl = document.getElementById('fosterStatusBadge');
const statusSummaryEl = document.getElementById('fosterStatusSummary');
const saveHomeBtn = document.getElementById('saveFosterHomeBtn');
const withdrawHomeBtn = document.getElementById('withdrawFosterHomeBtn');

const STATUS_META = {
  none: {
    label: 'Not offered',
    badgeClass: 'badge--neutral',
    summary:
      'Tell staff about your home, any pets you already have, and the animals you can take. Only you and shelter staff can see this record.',
    buttonLabel: 'Offer to foster',
  },
  pending: {
    label: 'Pending review',
    badgeClass: 'badge--pending',
    summary:
      'Your foster home offer is waiting for shelter staff to review and approve. You can update your details below at any time.',
    buttonLabel: 'Update foster home',
  },
  approved: {
    label: 'Approved',
    badgeClass: 'badge--approved',
    summary:
      'Staff have approved your home for fostering at this shelter. Matching foster requests and your placements appear below.',
    buttonLabel: 'Update foster home',
  },
  declined: {
    label: 'Not approved',
    badgeClass: 'badge--neutral',
    summary:
      'Staff did not approve your previous foster home offer. If your circumstances have changed, update your details to submit a new offer.',
    buttonLabel: 'Submit new offer',
  },
  withdrawn: {
    label: 'Withdrawn',
    badgeClass: 'badge--neutral',
    summary:
      'You withdrew your foster home offer for this shelter. You can offer again at any time using the form below.',
    buttonLabel: 'Offer to foster again',
  },
};

function setMessage(type, text) {
  if (!messageEl) return;
  if (!text) {
    messageEl.innerHTML = '';
    return;
  }
  messageEl.innerHTML = `<p class="${type === 'error' ? 'error' : 'success'}">${escapeHtml(text)}</p>`;
}

function showEmergency(phone) {
  if (!phone) {
    emergencyBanner.hidden = true;
    return;
  }
  emergencyPhoneEl.textContent = phone;
  emergencyBanner.hidden = false;
}

function applyHomeToForm(home) {
  const statusKey = home?.status && STATUS_META[home.status] ? home.status : 'none';
  const meta = STATUS_META[statusKey];
  if (statusBadgeEl) {
    statusBadgeEl.textContent = meta.label;
    statusBadgeEl.className = `badge ${meta.badgeClass}`;
  }
  if (statusSummaryEl) {
    statusSummaryEl.textContent = meta.summary;
  }
  if (saveHomeBtn) {
    saveHomeBtn.textContent = meta.buttonLabel;
  }
  if (withdrawHomeBtn) {
    withdrawHomeBtn.hidden = !(home && (home.status === 'pending' || home.status === 'approved'));
  }

  if (!home || !homeForm) return;
  const setVal = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.value = val == null ? '' : String(val);
  };
  const setChecked = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.checked = Number(val) === 1 || val === true;
  };

  setVal('home_type', home.home_type || '');
  setVal('max_foster_size', home.max_foster_size || '');
  setVal('other_pets', home.other_pets || '');
  setVal('foster_notes', home.notes || '');
  setChecked('has_other_dogs', home.has_other_dogs);
  setChecked('has_other_cats', home.has_other_cats);
  setChecked('has_garden', home.has_garden);
  setChecked('garden_secure', home.garden_secure);
  setChecked('has_children_under_16', home.has_children_under_16);
  setChecked('can_medicate', home.can_medicate);

  const selected = new Set(Array.isArray(home.animals_can_take) ? home.animals_can_take : []);
  homeForm.querySelectorAll('input[name="animals_can_take"]').forEach((box) => {
    box.checked = selected.has(box.value);
  });
}

async function loadMyHome() {
  const res = await apiRequest('/fosters/my-home');
  if (!res.ok) {
    applyHomeToForm(null);
    return;
  }
  const data = await res.json();
  if (data.emergency_phone) showEmergency(data.emergency_phone);
  applyHomeToForm(data.home || null);
}

async function handleSaveHome(event) {
  event.preventDefault();
  setMessage();

  const animalsCanTake = Array.from(
    homeForm.querySelectorAll('input[name="animals_can_take"]:checked')
  ).map((el) => el.value);

  const homeType = document.getElementById('home_type')?.value || '';
  if (!homeType) {
    setMessage('error', 'Choose your home type.');
    return;
  }
  if (!animalsCanTake.length) {
    setMessage('error', 'Select at least one type of animal you can foster.');
    return;
  }

  const payload = {
    home_type: homeType,
    max_foster_size: document.getElementById('max_foster_size')?.value || null,
    animals_can_take: animalsCanTake,
    has_other_dogs: document.getElementById('has_other_dogs')?.checked ? 1 : 0,
    has_other_cats: document.getElementById('has_other_cats')?.checked ? 1 : 0,
    other_pets: document.getElementById('other_pets')?.value.trim() || null,
    has_garden: document.getElementById('has_garden')?.checked ? 1 : 0,
    garden_secure: document.getElementById('garden_secure')?.checked ? 1 : 0,
    has_children_under_16: document.getElementById('has_children_under_16')?.checked ? 1 : 0,
    can_medicate: document.getElementById('can_medicate')?.checked ? 1 : 0,
    notes: document.getElementById('foster_notes')?.value.trim() || null,
  };

  const res = await apiRequest('/fosters/my-home', { method: 'PUT', body: payload });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    setMessage('error', body.error || 'Could not save your foster home details.');
    return;
  }
  applyHomeToForm(body.home || null);
  setMessage('success', 'Foster home details saved.');
  await loadMatching();
}

async function handleWithdrawHome() {
  if (!window.confirm('Withdraw your foster home offer for this shelter?')) return;
  setMessage();
  const res = await apiRequest('/fosters/my-home/withdraw', { method: 'POST', body: {} });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    setMessage('error', body.error || 'Could not withdraw your foster home offer.');
    return;
  }
  applyHomeToForm(body.home || null);
  setMessage('success', 'Foster home offer withdrawn.');
  await loadMatching();
}

async function loadMatching() {
  const res = await apiRequest('/fosters/matching');
  if (!res.ok) {
    matchingList.innerHTML =
      '<p class="foster-empty">Unable to load matching requests right now.</p>';
    return;
  }
  const data = await res.json();
  if (data.emergency_phone) showEmergency(data.emergency_phone);
  const requests = data.requests || [];
  if (!requests.length) {
    matchingList.innerHTML =
      '<p class="foster-empty">No matching open foster requests right now. Requests appear here once staff approve your foster home for this shelter.</p>';
    return;
  }

  const list = document.createElement('ul');
  list.className = 'foster-ruled-list';
  requests.forEach((req) => {
    const item = document.createElement('li');
    const offered = req.my_offer && req.my_offer.status === 'pending';
    item.innerHTML = `
      <div class="foster-ruled-main">
        <strong>${escapeHtml(req.animal_name || `Animal #${req.animal_id}`)}</strong>
        <p class="foster-meta">
          ${escapeHtml(req.urgency || 'planned')} · needed from ${escapeHtml(String(req.needed_from || '').slice(0, 10))}
        </p>
        <p>${escapeHtml(req.description || 'No additional notes.')}</p>
        ${
          offered
            ? '<p class="success">You have offered to foster for this request.</p>'
            : `<div class="foster-inline-form">
                <label>Note (optional)
                  <textarea class="offer-note" rows="2"></textarea>
                </label>
                <button type="button" class="offer-btn" data-id="${escapeHtml(req.id)}">Offer to foster</button>
              </div>`
        }
      </div>
    `;
    list.appendChild(item);

    const btn = item.querySelector('.offer-btn');
    btn?.addEventListener('click', async () => {
      const note = item.querySelector('.offer-note')?.value || null;
      const offerRes = await apiRequest(`/fosters/requests/${req.id}/offers`, {
        method: 'POST',
        body: { note },
      });
      const body = await offerRes.json().catch(() => ({}));
      if (!offerRes.ok) {
        setMessage('error', body.error || 'Unable to submit offer');
        return;
      }
      setMessage('success', 'Offer submitted. Staff will review and confirm.');
      await loadMatching();
    });
  });

  matchingList.innerHTML = '';
  matchingList.appendChild(list);
}

async function loadPlacements() {
  const res = await apiRequest('/fosters/my-placements');
  if (!res.ok) {
    placementsList.innerHTML = '<p class="error">Unable to load placements.</p>';
    return;
  }
  const data = await res.json();
  if (data.emergency_phone) showEmergency(data.emergency_phone);
  const placements = data.placements || [];
  if (!placements.length) {
    placementsList.innerHTML = '<p class="foster-empty">You have no foster placements yet.</p>';
    return;
  }

  const list = document.createElement('ul');
  list.className = 'foster-ruled-list';
  placements.forEach((p) => {
    const item = document.createElement('li');
    const active = p.status === 'active';
    const started = String(p.started_on || '').slice(0, 10);
    const expected = p.expected_end_on ? String(p.expected_end_on).slice(0, 10) : '';
    const ended = p.ended_on ? String(p.ended_on).slice(0, 10) : '';
    const dateLine = active
      ? `Started ${started}${expected ? ` · expected end ${expected}` : ''}`
      : `Started ${started}${ended ? ` · ended ${ended}` : ''}`;

    item.innerHTML = `
      <div class="foster-ruled-main">
        <div class="foster-row-head">
          <strong>${escapeHtml(p.animal_name || `Animal #${p.animal_id}`)}</strong>
          <span class="badge ${active ? 'badge--approved' : 'badge--neutral'}">${escapeHtml(
            p.status === 'returned_early' ? 'Returned early' : p.status
          )}</span>
        </div>
        <p class="foster-meta">${escapeHtml(dateLine)}</p>
        ${
          p.animal_handling_notes
            ? `<p><strong>Handling notes:</strong> ${escapeHtml(p.animal_handling_notes)}</p>`
            : ''
        }
        ${p.notes ? `<p><strong>Placement notes:</strong> ${escapeHtml(p.notes)}</p>` : ''}
        ${
          active
            ? `<div class="foster-inline-form">
                <div class="foster-field-row">
                  <label>
                    Check-in type
                    <select class="checkin-type">
                      <option value="other">General check-in</option>
                      <option value="feed">Feed</option>
                      <option value="socialise">Socialise</option>
                      <option value="medical">Medical</option>
                      <option value="walk">Walk</option>
                    </select>
                  </label>
                  <label>
                    Notes
                    <textarea class="checkin-notes" rows="2" placeholder="How are they doing?"></textarea>
                  </label>
                </div>
                <button type="button" class="checkin-btn" data-id="${escapeHtml(p.id)}">Log check-in</button>
              </div>`
            : ''
        }
      </div>
    `;
    list.appendChild(item);

    item.querySelector('.checkin-btn')?.addEventListener('click', async () => {
      const activity_type = item.querySelector('.checkin-type')?.value || 'other';
      const notes = item.querySelector('.checkin-notes')?.value || 'Foster check-in';
      const checkRes = await apiRequest(`/fosters/placements/${p.id}/check-in`, {
        method: 'POST',
        body: { activity_type, notes },
      });
      const body = await checkRes.json().catch(() => ({}));
      if (!checkRes.ok) {
        setMessage('error', body.error || 'Failed to log check-in');
        return;
      }
      setMessage('success', 'Check-in logged.');
      const notesEl = item.querySelector('.checkin-notes');
      if (notesEl) notesEl.value = '';
    });
  });

  placementsList.innerHTML = '';
  placementsList.appendChild(list);
}

async function init() {
  await requireAuth();
  homeForm?.addEventListener('submit', handleSaveHome);
  withdrawHomeBtn?.addEventListener('click', handleWithdrawHome);
  await loadMyHome();
  await loadMatching();
  await loadPlacements();
}

document.addEventListener('DOMContentLoaded', init);
