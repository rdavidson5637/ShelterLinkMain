// SL-NEXT-23: the signed-in volunteer's training gates. Read-only.
import { apiRequest } from '../config.js';
import { requireAuth, checkAuth, logout } from '../auth.js';
import { renderSummary, renderGateList } from '../utils/trainingGatesView.js';

const messageEl = document.getElementById('message');
const summaryEl = document.getElementById('gatesSummary');
const listEl = document.getElementById('gateList');
const logoutButton = document.getElementById('logoutButton');

function setMessage(text) {
  if (!messageEl) return;
  if (!text) {
    messageEl.replaceChildren();
    return;
  }
  const note = document.createElement('p');
  note.className = 'error';
  note.textContent = text;
  messageEl.replaceChildren(note);
}

async function loadGates() {
  const res = await apiRequest('/training-gates/me', { method: 'GET' });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || 'Could not load your training gates');
  renderSummary(summaryEl, body);
  renderGateList(listEl, body);
}

logoutButton?.addEventListener('click', () => logout());

(async function init() {
  requireAuth();
  const user = await checkAuth();
  if (!user) {
    window.location.href = '/login.html';
    return;
  }
  try {
    await loadGates();
  } catch (err) {
    if (listEl) listEl.replaceChildren();
    setMessage(err.message || 'Could not load your training gates');
  }
})();
