// SL-DAY-28: staff read volunteer check-in answers for this shelter.
// Names stay hidden unless staff tick "Show volunteer names".
import { apiRequest } from '../config.js';
import { requireAuth, logout, isStaffOrAdminRole } from '../auth.js';
import { escapeHtml } from '../utils/escapeHtml.js';

const messageEl = document.getElementById('message');
const listEl = document.getElementById('checkinList');
const countEl = document.getElementById('checkinCount');
const showNamesEl = document.getElementById('showNames');
const namesNote = document.getElementById('namesNote');
const logoutButton = document.getElementById('logoutButton');

function setMessage(text, tone = 'neutral') {
  if (!messageEl) return;
  messageEl.textContent = text || '';
  messageEl.dataset.tone = tone;
}

function formatDate(value) {
  if (!value) return '';
  return String(value).slice(0, 10);
}

function renderItems(items, namesShown) {
  if (!listEl) return;
  if (countEl) {
    countEl.textContent = items.length === 1 ? '1 response' : `${items.length} responses`;
  }
  if (!items.length) {
    listEl.innerHTML = '<p class="checkin-empty">No check-in answers yet.</p>';
    return;
  }
  listEl.innerHTML = `<ol class="checkin-ruled-list">${items
    .map((item) => {
      const who = namesShown && item.volunteer_name
        ? `<a href="/pages/admin/volunteers.html?user=${encodeURIComponent(item.user_id)}">${escapeHtml(item.volunteer_name)}</a>`
        : 'Volunteer';
      const rows = [];
      if (item.how_it_went_label) {
        rows.push(`<dt>So far</dt><dd>${escapeHtml(item.how_it_went_label)}</dd>`);
      }
      if (item.what_would_help) {
        rows.push(`<dt>What would help</dt><dd>${escapeHtml(item.what_would_help)}</dd>`);
      }
      if (item.free_text) {
        rows.push(`<dt>Anything else</dt><dd>${escapeHtml(item.free_text)}</dd>`);
      }
      return `<li>
        <p class="checkin-meta">${who} · after shift ${Number(item.checkpoint) || ''} · ${escapeHtml(formatDate(item.created_at))}</p>
        <dl class="checkin-answers">${rows.join('')}</dl>
      </li>`;
    })
    .join('')}</ol>`;
}

async function loadList() {
  const showNames = Boolean(showNamesEl?.checked);
  const qs = showNames ? '?show_names=1' : '';
  const res = await apiRequest(`/volunteer-checkins${qs}`, { method: 'GET' });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || 'Could not load check-ins');
  }
  const data = await res.json();
  if (namesNote) namesNote.hidden = !data.names_shown;
  renderItems(Array.isArray(data.items) ? data.items : [], Boolean(data.names_shown));
}

async function init() {
  const user = await requireAuth();
  if (!user) return;
  if (!isStaffOrAdminRole(user)) {
    window.location.href = '/pages/volunteer/dashboard.html';
    return;
  }
  if (logoutButton) logoutButton.addEventListener('click', () => logout());
  showNamesEl?.addEventListener('change', () => {
    loadList().catch((error) => setMessage(error.message || 'Could not load check-ins', 'error'));
  });
  try {
    await loadList();
  } catch (error) {
    console.error('[Check-ins] load error:', error);
    setMessage(error.message || 'Could not load check-ins', 'error');
    if (listEl) listEl.innerHTML = '<p class="checkin-empty">Could not load check-ins.</p>';
  }
}

init();
