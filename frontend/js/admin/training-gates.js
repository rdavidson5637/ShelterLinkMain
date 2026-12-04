// SL-NEXT-23: staff view of training gates. Read-only.
//   no ?user=   who is blocked from which upcoming shifts
//   ?user=<id>  one volunteer's gates page
import { apiRequest } from '../config.js';
import { requireAuth, checkAuth, logout, isStaffOrAdminRole, applyRoleVisibility } from '../auth.js';
import {
  renderSummary,
  renderGateList,
  blockerText,
  shiftText,
  GATE_LABELS,
} from '../utils/trainingGatesView.js';

const messageEl = document.getElementById('message');
const pageTitle = document.getElementById('pageTitle');
const pageIntro = document.getElementById('pageIntro');
const windowForm = document.getElementById('windowForm');
const windowDays = document.getElementById('windowDays');
const rosterSection = document.getElementById('rosterSection');
const rosterSummary = document.getElementById('rosterSummary');
const blockedList = document.getElementById('blockedList');
const volunteerSection = document.getElementById('volunteerSection');
const volunteerHeading = document.getElementById('volunteerHeading');
const gatesSummary = document.getElementById('gatesSummary');
const gateList = document.getElementById('gateList');
const logoutButton = document.getElementById('logoutButton');

const params = new URLSearchParams(window.location.search);
const userParam = params.get('user');
const userId = userParam && /^\d+$/.test(userParam) ? Number(userParam) : null;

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

function daysQuery() {
  const v = windowDays && windowDays.value ? String(windowDays.value).trim() : '';
  return /^\d{1,2}$/.test(v) ? `?days=${v}` : '';
}

function renderRoster(data) {
  const rows = data.volunteers || [];
  if (rosterSummary) {
    rosterSummary.textContent =
      `${rows.length} of ${data.volunteers_checked} approved volunteers blocked from at least one of ` +
      `${data.shifts_checked} gated shifts in the next ${data.days} days.`;
  }
  blockedList.replaceChildren();
  if (!rows.length) {
    const li = document.createElement('li');
    li.textContent = data.shifts_checked
      ? 'Nobody is blocked. Every approved volunteer has the gates these shifts need.'
      : 'No upcoming shift in this window needs a skill or a background check.';
    blockedList.append(li);
    return;
  }
  for (const row of rows) {
    const li = document.createElement('li');
    li.dataset.userId = String(row.user_id);
    const who = document.createElement('div');
    who.className = 'who';
    const link = document.createElement('a');
    link.href = row.href;
    link.textContent = row.name;
    const gates = document.createElement('span');
    const n = row.blocked_shift_count;
    gates.textContent = `${n} shift${n === 1 ? '' : 's'} · ${row.gates.map((g) => GATE_LABELS[g] || g).join(', ')}`;
    who.append(link, gates);
    li.append(who);

    const ul = document.createElement('ul');
    for (const shift of row.shifts.slice(0, 6)) {
      const item = document.createElement('li');
      item.textContent = `${shiftText(shift)}: ${shift.blockers.map(blockerText).join('; ')}`;
      ul.append(item);
    }
    if (row.shifts.length > 6) {
      const more = document.createElement('li');
      more.textContent = `and ${row.shifts.length - 6} more`;
      ul.append(more);
    }
    li.append(ul);
    blockedList.append(li);
  }
}

async function loadRoster() {
  setMessage();
  const res = await apiRequest(`/training-gates/blocked${daysQuery()}`, { method: 'GET' });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || 'Could not load the blocked list');
  renderRoster(body);
}

async function loadVolunteer() {
  setMessage();
  const res = await apiRequest(`/training-gates/volunteers/${userId}${daysQuery()}`, { method: 'GET' });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || 'Could not load this volunteer');
  const name = body.volunteer ? body.volunteer.name : `Volunteer #${userId}`;
  if (pageTitle) pageTitle.textContent = `Training gates: ${name}`;
  if (volunteerHeading) volunteerHeading.textContent = `${name}'s gates`;
  document.title = `${name} training gates - ShelterLink`;
  renderSummary(gatesSummary, body);
  renderGateList(gateList, body);
}

async function load() {
  try {
    if (userId) await loadVolunteer();
    else await loadRoster();
  } catch (err) {
    setMessage(err.message || 'Could not load training gates');
  }
}

async function init() {
  await requireAuth();
  const user = await checkAuth();
  if (!isStaffOrAdminRole(user)) {
    window.location.href = '/pages/error/403.html';
    return;
  }
  applyRoleVisibility(user);
  if (userId) {
    if (rosterSection) rosterSection.hidden = true;
    if (volunteerSection) volunteerSection.hidden = false;
    if (pageIntro) {
      pageIntro.textContent =
        'Cleared, pending and next gates for this volunteer, with expiry dates, and the upcoming shifts each open gate blocks.';
    }
  }
  windowForm?.addEventListener('submit', (event) => {
    event.preventDefault();
    load();
  });
  logoutButton?.addEventListener('click', () => logout());
  await load();
}

document.addEventListener('DOMContentLoaded', init);
