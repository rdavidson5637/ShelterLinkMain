/**
 * Recurring weekly shift patterns (SL-DAY-24).
 * Staff define a weekly pattern (day, time, role, places, start and optional
 * end date). Shifts are generated up to 8 weeks ahead, skipping shelter
 * closure dates. Editing a pattern only changes unbooked future shifts.
 */
import { apiRequest } from '../config.js';
import { requireAuth, logout, isStaffOrAdminRole } from '../auth.js';
import { showConfirm } from '../components/confirmDialog.js';
import { showFormErrors, clearFormErrors } from '../utils/formErrors.js';
import { emptyStateNode } from '../utils/emptyStates.js';

const WEEKDAY_LABELS = {
  mon: 'Monday',
  tue: 'Tuesday',
  wed: 'Wednesday',
  thu: 'Thursday',
  fri: 'Friday',
  sat: 'Saturday',
  sun: 'Sunday',
};

const messageEl = document.getElementById('message');
const form = document.getElementById('patternForm');
const formHeading = document.getElementById('patternFormHeading');
const formHint = document.getElementById('patternFormHint');
const patternIdInput = document.getElementById('pattern_id');
const titleInput = document.getElementById('title');
const locationInput = document.getElementById('location');
const weekdayInput = document.getElementById('weekday');
const placesInput = document.getElementById('places');
const startTimeInput = document.getElementById('start_time');
const endTimeInput = document.getElementById('end_time');
const startDateInput = document.getElementById('start_date');
const endDateInput = document.getElementById('end_date');
const cutoffInput = document.getElementById('cancellation_cutoff_hours');
const activeField = document.getElementById('activeField');
const activeInput = document.getElementById('active');
const descriptionInput = document.getElementById('description');
const requirementsInput = document.getElementById('requirements');
const saveButton = document.getElementById('savePatternButton');
const cancelEditButton = document.getElementById('cancelEditButton');
const generateAllButton = document.getElementById('generateAllButton');
const showArchivedInput = document.getElementById('showArchived');
const patternsBody = document.getElementById('patternsBody');
const shiftsSection = document.getElementById('shiftsSection');
const shiftsHeading = document.getElementById('shiftsHeading');
const shiftsBody = document.getElementById('shiftsBody');
const closeShiftsButton = document.getElementById('closeShiftsButton');

let cachedPatterns = [];
let selectedPatternId = null;

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  Object.assign(node, props);
  for (const child of [].concat(children)) {
    if (child == null) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

function setMessage(text, tone = 'neutral') {
  if (!text) {
    messageEl.replaceChildren();
    return;
  }
  const cls = tone === 'error' ? 'error-message' : tone === 'success' ? 'success-message' : '';
  messageEl.replaceChildren(el('p', { className: cls, textContent: text }));
}

async function errorText(res, fallback) {
  try {
    const body = await res.json();
    return body.error || fallback;
  } catch {
    return fallback;
  }
}

function todayIsoLocal() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatDateRange(pattern) {
  const start = pattern.start_date || '';
  if (!pattern.end_date) return `${start} onward`;
  return `${start} to ${pattern.end_date}`;
}

function formatStatus(pattern) {
  if (pattern.archived_at) return 'Archived';
  return pattern.active ? 'Active' : 'Paused';
}

function formatShiftTimeRange(shift) {
  const start = String(shift.start_date || '').slice(11, 16);
  const end = String(shift.end_date || '').slice(11, 16);
  if (start && end) return `${start} to ${end}`;
  return start || '';
}

function resetFormToCreate() {
  patternIdInput.value = '';
  form.reset();
  placesInput.value = '4';
  startTimeInput.value = '09:00';
  endTimeInput.value = '12:00';
  startDateInput.value = todayIsoLocal();
  cutoffInput.value = '24';
  activeInput.checked = true;
  activeField.hidden = true;
  cancelEditButton.hidden = true;
  formHeading.textContent = 'Add a weekly pattern';
  formHint.textContent =
    'Shifts are published automatically up to 8 weeks ahead. Days listed under Closure dates are skipped.';
  saveButton.textContent = 'Save pattern and generate shifts';
  clearFormErrors(form);
}

function startEditing(pattern) {
  clearFormErrors(form);
  patternIdInput.value = String(pattern.id);
  titleInput.value = pattern.title || '';
  locationInput.value = pattern.location || '';
  weekdayInput.value = pattern.weekday || 'mon';
  placesInput.value = String(pattern.places ?? pattern.max_volunteers ?? 4);
  startTimeInput.value = pattern.start_time || '09:00';
  endTimeInput.value = pattern.end_time || '12:00';
  startDateInput.value = pattern.start_date || todayIsoLocal();
  endDateInput.value = pattern.end_date || '';
  cutoffInput.value = String(pattern.cancellation_cutoff_hours ?? 24);
  activeInput.checked = Boolean(pattern.active);
  descriptionInput.value = pattern.description || '';
  requirementsInput.value = pattern.requirements || '';

  activeField.hidden = false;
  cancelEditButton.hidden = false;
  formHeading.textContent = `Edit pattern: ${pattern.title}`;
  formHint.textContent =
    'Saving updates only unbooked future shifts. Shifts that already have volunteer or group bookings stay unchanged.';
  saveButton.textContent = 'Save changes to unbooked shifts';
  titleInput.focus();
}

function emptyPatternsNext(state) {
  patternsBody.replaceChildren(el('tr', {}, el('td', { colSpan: 7 }, emptyStateNode(state))));
}

function emptyPatterns(text) {
  patternsBody.replaceChildren(el('tr', {}, el('td', { colSpan: 7, textContent: text })));
}

function renderShifts(pattern, shifts) {
  shiftsHeading.textContent = `Upcoming shifts: ${pattern.title} (${WEEKDAY_LABELS[pattern.weekday] || pattern.weekday} ${pattern.start_time} to ${pattern.end_time})`;
  if (!shifts.length) {
    shiftsBody.replaceChildren(
      el('tr', {}, el('td', { colSpan: 5, textContent: 'No upcoming shifts generated for this pattern yet.' }))
    );
  } else {
    shiftsBody.replaceChildren(
      ...shifts.map((shift) => {
        const filled = Number(shift.spots_filled || 0);
        const cap = shift.max_volunteers == null ? 'Unlimited' : String(shift.max_volunteers);
        const editRule = shift.booked
          ? `Booked (${shift.active_bookings}), kept as booked`
          : shift.status !== 'open'
            ? 'Closed, kept as closed'
            : 'Updates with pattern';
        return el('tr', {}, [
          el('td', { textContent: shift.pattern_occurrence_date || String(shift.start_date || '').slice(0, 10) }),
          el('td', { textContent: formatShiftTimeRange(shift) }),
          el('td', { textContent: `${filled} / ${cap}` }),
          el('td', { textContent: shift.status || 'open' }),
          el('td', { textContent: editRule }),
        ]);
      })
    );
  }
  shiftsSection.hidden = false;
}

async function loadPatternShifts(patternId) {
  selectedPatternId = patternId;
  const res = await apiRequest(`/shift-patterns/${patternId}`, { method: 'GET' });
  if (!res.ok) {
    setMessage(await errorText(res, 'Could not load upcoming shifts for this pattern.'), 'error');
    return;
  }
  const data = await res.json();
  renderShifts(data.item, Array.isArray(data.shifts) ? data.shifts : []);
}

async function handleGenerateOne(pattern, button) {
  button.disabled = true;
  try {
    const res = await apiRequest(`/shift-patterns/${pattern.id}/generate`, {
      method: 'POST',
      body: {},
    });
    if (!res.ok) {
      setMessage(await errorText(res, 'Could not generate shifts for this pattern.'), 'error');
      return;
    }
    const data = await res.json();
    setMessage(data.message || 'Upcoming shifts checked.', 'success');
    await loadPatterns();
    if (String(selectedPatternId) === String(pattern.id)) {
      await loadPatternShifts(pattern.id);
    }
  } finally {
    button.disabled = false;
  }
}

function handleArchive(pattern, button) {
  showConfirm({
    heading: `Archive "${pattern.title}"?`,
    body: 'Future shifts with no bookings will be removed and no more shifts will be generated. Shifts that already have bookings stay on the rota.',
    confirmText: 'Archive pattern',
    cancelText: 'Keep pattern',
    onConfirm: async () => {
      button.disabled = true;
      const res = await apiRequest(`/shift-patterns/${pattern.id}/archive`, {
        method: 'POST',
        body: {},
      });
      if (!res.ok) {
        setMessage(await errorText(res, 'Could not archive this pattern.'), 'error');
        button.disabled = false;
        return;
      }
      const data = await res.json();
      setMessage(data.message || 'Pattern archived.', 'success');
      if (String(patternIdInput.value) === String(pattern.id)) {
        resetFormToCreate();
      }
      if (String(selectedPatternId) === String(pattern.id)) {
        shiftsSection.hidden = true;
        selectedPatternId = null;
      }
      await loadPatterns();
    },
  });
}

function buildRow(pattern) {
  const dayLabel = WEEKDAY_LABELS[pattern.weekday] || pattern.weekday;
  const roleCell = el('td', {}, [
    el('strong', { textContent: pattern.title }),
    pattern.location ? el('div', { className: 'pattern-submeta', textContent: pattern.location }) : null,
  ]);
  const upcomingText = pattern.booked_upcoming_count
    ? `${pattern.upcoming_count} open (${pattern.booked_upcoming_count} booked)`
    : `${pattern.upcoming_count} open`;

  const actions = [];
  const shiftsBtn = el('button', { type: 'button', className: 'secondary', textContent: 'Shifts' });
  shiftsBtn.addEventListener('click', () => loadPatternShifts(pattern.id));
  actions.push(shiftsBtn);

  if (!pattern.archived_at) {
    const editBtn = el('button', { type: 'button', className: 'secondary', textContent: 'Edit' });
    editBtn.addEventListener('click', () => startEditing(pattern));
    actions.push(editBtn);

    if (pattern.active) {
      const genBtn = el('button', { type: 'button', className: 'secondary', textContent: 'Generate' });
      genBtn.addEventListener('click', () => handleGenerateOne(pattern, genBtn));
      actions.push(genBtn);
    }

    const archiveBtn = el('button', { type: 'button', className: 'secondary', textContent: 'Archive' });
    archiveBtn.addEventListener('click', () => handleArchive(pattern, archiveBtn));
    actions.push(archiveBtn);
  }

  return el('tr', {}, [
    roleCell,
    el('td', { textContent: `${dayLabel}, ${pattern.start_time} to ${pattern.end_time}` }),
    el('td', { textContent: String(pattern.places ?? pattern.max_volunteers) }),
    el('td', { textContent: formatDateRange(pattern) }),
    el('td', { textContent: upcomingText }),
    el('td', { textContent: formatStatus(pattern) }),
    el('td', { className: 'row-actions' }, actions),
  ]);
}

async function loadPatterns() {
  try {
    const query = showArchivedInput.checked ? '?include_archived=1' : '';
    const res = await apiRequest(`/shift-patterns${query}`, { method: 'GET' });
    if (!res.ok) {
      emptyPatterns(await errorText(res, 'Could not load shift patterns.'));
      return;
    }
    const data = await res.json();
    cachedPatterns = Array.isArray(data.items) ? data.items : [];
    if (!cachedPatterns.length) {
      emptyPatternsNext({ title: 'No weekly shift patterns yet. Add one and its shifts are created 8 weeks ahead.', actions: [{ label: 'Add a weekly pattern', href: '#patternForm' }] });
      return;
    }
    patternsBody.replaceChildren(...cachedPatterns.map(buildRow));
  } catch (error) {
    emptyPatterns(error.message || 'Could not load shift patterns.');
  }
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearFormErrors(form);
  setMessage('');

  const title = titleInput.value.trim();
  const location = locationInput.value.trim();
  const weekday = weekdayInput.value;
  const places = Number(placesInput.value);
  const start_time = startTimeInput.value;
  const end_time = endTimeInput.value;
  const start_date = startDateInput.value;
  const end_date = endDateInput.value || null;
  const cancellation_cutoff_hours = cutoffInput.value === '' ? 24 : Number(cutoffInput.value);
  const description = descriptionInput.value.trim();
  const requirements = requirementsInput.value.trim();

  const errors = [];
  if (!title) errors.push({ field: 'title', message: 'Enter a role name for this shift.' });
  if (!start_time) errors.push({ field: 'start_time', message: 'Enter a start time.' });
  if (!end_time) errors.push({ field: 'end_time', message: 'Enter an end time.' });
  if (start_time && end_time && end_time <= start_time) {
    errors.push({ field: 'end_time', message: 'End time must be after start time.' });
  }
  if (!Number.isInteger(places) || places < 1 || places > 500) {
    errors.push({ field: 'places', message: 'Enter a whole number of places between 1 and 500.' });
  }
  if (!start_date) errors.push({ field: 'start_date', message: 'Enter a start date.' });
  if (start_date && end_date && end_date < start_date) {
    errors.push({ field: 'end_date', message: 'End date must be on or after the start date.' });
  }

  if (errors.length) {
    showFormErrors(form, errors);
    return;
  }

  const editingId = patternIdInput.value;
  const payload = {
    title,
    location,
    weekday,
    places,
    start_time,
    end_time,
    start_date,
    end_date,
    cancellation_cutoff_hours,
    description,
    requirements,
  };
  if (editingId) {
    payload.active = activeInput.checked;
  }

  saveButton.disabled = true;
  try {
    const endpoint = editingId ? `/shift-patterns/${editingId}` : '/shift-patterns';
    const method = editingId ? 'PUT' : 'POST';
    const res = await apiRequest(endpoint, { method, body: payload });
    if (!res.ok) {
      showFormErrors(form, [{ message: await errorText(res, 'Could not save this shift pattern.') }]);
      return;
    }
    const out = await res.json();
    setMessage(out.message || 'Shift pattern saved.', 'success');
    const savedId = out.item?.id;
    resetFormToCreate();
    await loadPatterns();
    if (savedId && (editingId || String(selectedPatternId) === String(savedId))) {
      await loadPatternShifts(savedId);
    }
  } catch (error) {
    showFormErrors(form, [{ message: error.message || 'Network error. Please try again.' }]);
  } finally {
    saveButton.disabled = false;
  }
});

cancelEditButton.addEventListener('click', () => {
  resetFormToCreate();
  setMessage('');
});

showArchivedInput.addEventListener('change', () => {
  loadPatterns();
});

closeShiftsButton.addEventListener('click', () => {
  shiftsSection.hidden = true;
  selectedPatternId = null;
});

generateAllButton.addEventListener('click', async () => {
  generateAllButton.disabled = true;
  setMessage('');
  try {
    const res = await apiRequest('/shift-patterns/generate', {
      method: 'POST',
      body: {},
    });
    if (!res.ok) {
      setMessage(await errorText(res, 'Could not generate upcoming shifts.'), 'error');
      return;
    }
    const data = await res.json();
    setMessage(data.message || 'Upcoming shifts generated.', 'success');
    await loadPatterns();
    if (selectedPatternId) {
      await loadPatternShifts(selectedPatternId);
    }
  } catch (error) {
    setMessage(error.message || 'Network error. Please try again.', 'error');
  } finally {
    generateAllButton.disabled = false;
  }
});

async function init() {
  const user = await requireAuth();
  if (!user) return;
  if (!isStaffOrAdminRole(user)) {
    window.location.href = '/pages/volunteer/dashboard.html';
    return;
  }
  document.getElementById('logoutButton')?.addEventListener('click', (event) => {
    event.preventDefault();
    logout();
  });
  resetFormToCreate();
  await loadPatterns();
}

init();
