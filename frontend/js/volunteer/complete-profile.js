import { API_URL, apiRequest } from '../config.js';
import { requireAuth, logoutEverywhere } from '../auth.js';
import { renderTagChips, getSelectedTagIds } from '../components/tagChips.js';
import { showFormErrors, clearFormErrors } from '../utils/formErrors.js';
import { mountPushToggle } from '../components/pushToggle.js';
import { showConfirm } from '../components/confirmDialog.js';
import { mountSignedInDevices, mountChangePassword } from '../components/signedInDevices.js';

const form = document.getElementById('profileForm');
const messageEl = document.getElementById('message');
const dobInput = document.getElementById('date_of_birth');
const submitButton = document.getElementById('submitButton');
const customFieldsContainer = document.getElementById('customFieldsContainer');
const interestTagsEl = document.getElementById('interestTags');
const saveInterestsButton = document.getElementById('saveInterestsButton');
const saveFosterButton = document.getElementById('saveFosterButton');
const saveAwayButton = document.getElementById('saveAwayButton');
const saveUsualAvailabilityButton = document.getElementById('saveUsualAvailabilityButton');
const saveMarketingButton = document.getElementById('saveMarketingButton');
const saveEmergencyContactButton = document.getElementById('saveEmergencyContactButton');
const awayUntilInput = document.getElementById('away_until');
const marketingConsentInput = document.getElementById('marketing_consent');
const usualAvailabilityTable = document.getElementById('usualAvailabilityTable');
const usualAvailabilityStatus = document.getElementById('usualAvailabilityStatus');

const FOSTER_BOOL_FIELDS = [
  'has_garden',
  'garden_secure',
  'has_other_dogs',
  'has_other_cats',
  'has_children_under_16',
  'can_medicate',
];

let activeCustomFields = [];
let allTags = [];

function setDateBounds() {
  if (!dobInput) return;
  const today = new Date();
  const max = today.toISOString().split('T')[0];
  const min = new Date(today);
  min.setFullYear(today.getFullYear() - 80);
  const minString = min.toISOString().split('T')[0];
  dobInput.max = max;
  dobInput.min = minString;
}

function setMessage(type, text) {
  if (!messageEl) return;
  messageEl.replaceChildren();
  if (!text) return;
  const p = document.createElement('p');
  p.className = type === 'error' ? 'error' : 'success';
  p.textContent = text;
  messageEl.appendChild(p);
}

function collectFosterFields(formElement) {
  const data = new FormData(formElement);
  const payload = {
    home_type: data.get('home_type') || null,
    max_foster_size: data.get('max_foster_size') || null,
    foster_notes: data.get('foster_notes') || null,
  };
  FOSTER_BOOL_FIELDS.forEach((key) => {
    const el = formElement.elements.namedItem(key);
    payload[key] = el && el.checked ? 1 : 0;
  });
  return payload;
}

function collectCustomFieldValues() {
  const values = {};
  activeCustomFields.forEach((field) => {
    const el = form?.querySelector(`[data-custom-field-id="${field.id}"]`);
    if (!el) {
      values[field.id] = field.field_type === 'checkbox' ? '0' : '';
      return;
    }
    if (field.field_type === 'checkbox') {
      values[field.id] = el.checked ? '1' : '0';
    } else {
      values[field.id] = el.value;
    }
  });
  return values;
}

function renderCustomFields(fields = [], valuesById = {}) {
  if (!customFieldsContainer) return;
  activeCustomFields = fields;

  if (!fields.length) {
    customFieldsContainer.hidden = true;
    customFieldsContainer.innerHTML = '';
    return;
  }

  customFieldsContainer.hidden = false;
  customFieldsContainer.innerHTML = '';

  fields.forEach((field) => {
    const wrapper = document.createElement('div');
    wrapper.className =
      field.field_type === 'checkbox' ? 'form-section form-full-width' : 'form-section form-full-width';

    const name = `custom_field_${field.id}`;
    const current = valuesById[field.id] != null ? valuesById[field.id] : '';
    const requiredMark = field.required ? ' *' : '';

    if (field.field_type === 'checkbox') {
      const label = document.createElement('label');
      label.setAttribute('for', name);
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.id = name;
      input.name = name;
      input.dataset.customFieldId = String(field.id);
      input.checked = current === '1' || current === true || current === 1;
      if (field.required) input.required = true;
      label.appendChild(input);
      label.appendChild(document.createTextNode(` ${field.label}${requiredMark}`));
      wrapper.appendChild(label);
    } else if (field.field_type === 'select') {
      const label = document.createElement('label');
      label.setAttribute('for', name);
      label.textContent = `${field.label}${requiredMark}`;
      const select = document.createElement('select');
      select.id = name;
      select.name = name;
      select.dataset.customFieldId = String(field.id);
      if (field.required) select.required = true;

      const placeholder = document.createElement('option');
      placeholder.value = '';
      placeholder.disabled = true;
      placeholder.selected = !current;
      placeholder.textContent = 'Select an option';
      select.appendChild(placeholder);

      (field.options || []).forEach((opt) => {
        const option = document.createElement('option');
        option.value = opt;
        option.textContent = opt;
        if (String(current) === String(opt)) option.selected = true;
        select.appendChild(option);
      });

      label.appendChild(select);
      wrapper.appendChild(label);
    } else if (field.field_type === 'date') {
      const label = document.createElement('label');
      label.setAttribute('for', name);
      label.textContent = `${field.label}${requiredMark}`;
      const input = document.createElement('input');
      input.type = 'date';
      input.id = name;
      input.name = name;
      input.dataset.customFieldId = String(field.id);
      input.value = current ? String(current).slice(0, 10) : '';
      if (field.required) input.required = true;
      label.appendChild(input);
      wrapper.appendChild(label);
    } else {
      const label = document.createElement('label');
      label.setAttribute('for', name);
      label.textContent = `${field.label}${requiredMark}`;
      const input = document.createElement('input');
      input.type = 'text';
      input.id = name;
      input.name = name;
      input.dataset.customFieldId = String(field.id);
      input.value = current != null ? String(current) : '';
      if (field.required) input.required = true;
      label.appendChild(input);
      wrapper.appendChild(label);
    }

    customFieldsContainer.appendChild(wrapper);
  });
}

function collectEmergencyContactFields(formElement) {
  const data = new FormData(formElement);
  return {
    emergency_contact_name: data.get('emergency_contact_name'),
    emergency_contact_relationship: data.get('emergency_contact_relationship'),
    emergency_contact_phone: data.get('emergency_contact_phone'),
  };
}

function formDataToPayload(formElement) {
  const data = new FormData(formElement);
  const payload = {
    date_of_birth: data.get('date_of_birth'),
    address: data.get('address'),
    ...collectEmergencyContactFields(formElement),
    skills: data.get('skills'),
    availability: data.get('availability'),
    marketing_consent: marketingConsentInput?.checked ? 1 : 0,
    custom_fields: collectCustomFieldValues(),
    tag_ids: getSelectedTagIds(interestTagsEl),
    ...collectFosterFields(formElement),
  };
  const refName = String(data.get('referee_name') || '').trim();
  const refEmail = String(data.get('referee_email') || '').trim();
  const refRel = String(data.get('referee_relationship') || '').trim();
  if (refName || refEmail || refRel) {
    payload.referee_name = refName;
    payload.referee_email = refEmail;
    if (refRel) payload.referee_relationship = refRel;
  }
  return payload;
}

function fillForm(profile = {}) {
  Object.entries(profile).forEach(([key, value]) => {
    if (key === 'custom_fields' || key === 'custom_field_values' || key === 'tags' || key === 'tag_ids') {
      return;
    }
    const field = form.elements.namedItem(key);
    if (!field) return;
    if (key === 'away_until') {
      field.value = value ? String(value).slice(0, 10) : '';
      return;
    }
    if (value === undefined || value === null) return;
    if (field.type === 'checkbox') {
      field.checked = value === 1 || value === true || value === '1';
      return;
    }
    field.value = value;
  });
}

function setFormViewOnly(isViewOnly) {
  if (!form) return;
  const elements = form.querySelectorAll('input, textarea, select');
  elements.forEach((el) => {
    if (el.type === 'hidden') return;
    const inFoster = el.closest('#fosterHomeSection');
    const inAway = el.closest('#awayModeSection');
    const inUsual = el.closest('#usualAvailabilitySection');
    const inMarketing = el.closest('#marketingConsentSection');
    const inEmergency = el.closest('#emergencyContactSection');
    if (inFoster || inAway || inUsual || inMarketing || inEmergency) {
      el.readOnly = false;
      el.disabled = false;
      return;
    }
    el.readOnly = isViewOnly && el.tagName !== 'SELECT' && el.type !== 'checkbox';
    el.disabled = isViewOnly && (el.tagName === 'SELECT' || el.type === 'checkbox');
  });
}

async function loadTags(selectedIds = []) {
  try {
    const res = await apiRequest('/tags', { method: 'GET' });
    if (!res.ok) {
      renderTagChips(interestTagsEl, [], []);
      return;
    }
    allTags = await res.json();
    renderTagChips(interestTagsEl, allTags, selectedIds, { disabled: false });
  } catch (error) {
    console.error('[Profile] loadTags error:', error);
    renderTagChips(interestTagsEl, [], []);
  }
}

async function loadCustomFields(profile = null) {
  try {
    const res = await apiRequest('/custom-fields/active', { method: 'GET' });
    if (!res.ok) {
      renderCustomFields([]);
      return;
    }
    const fields = await res.json();
    const valuesById = {};
    if (profile?.custom_fields) {
      profile.custom_fields.forEach((f) => {
        valuesById[f.id] = f.value;
      });
    } else if (profile?.custom_field_values) {
      profile.custom_field_values.forEach((f) => {
        valuesById[f.field_id] = f.value;
      });
    }
    renderCustomFields(fields, valuesById);
  } catch (error) {
    console.error('[Profile] loadCustomFields error:', error);
    renderCustomFields([]);
  }
}

async function saveInterests() {
  setMessage();
  try {
    const response = await apiRequest('/volunteer/profile', {
      method: 'PUT',
      body: { tag_ids: getSelectedTagIds(interestTagsEl) },
    });
    if (!response.ok) {
      const errorBody = await response.json().catch(() => ({}));
      setMessage('error', errorBody?.error || 'Failed to save interests');
      return;
    }
    setMessage('success', 'Interests updated.');
  } catch (error) {
    console.error('[Profile] saveInterests error:', error);
    setMessage('error', 'Network error while saving interests');
  }
}

async function saveFosterHome() {
  setMessage();
  if (!form) return;
  try {
    const response = await apiRequest('/volunteer/profile', {
      method: 'PUT',
      body: collectFosterFields(form),
    });
    if (!response.ok) {
      const errorBody = await response.json().catch(() => ({}));
      setMessage('error', errorBody?.error || 'Failed to save foster home details');
      return;
    }
    setMessage('success', 'Foster home details updated.');
  } catch (error) {
    console.error('[Profile] saveFosterHome error:', error);
    setMessage('error', 'Network error while saving foster home details');
  }
}

async function saveAwayMode() {
  setMessage();
  try {
    const awayUntil = awayUntilInput?.value || null;
    const response = await apiRequest('/volunteer/profile', {
      method: 'PUT',
      body: { away_until: awayUntil || null },
    });
    if (!response.ok) {
      const errorBody = await response.json().catch(() => ({}));
      setMessage('error', errorBody?.error || 'Failed to save away mode');
      return;
    }
    setMessage(
      'success',
      awayUntil ? `Away mode set until ${awayUntil}.` : 'Away mode cleared.'
    );
  } catch (error) {
    console.error('[Profile] saveAwayMode error:', error);
    setMessage('error', 'Network error while saving away mode');
  }
}

async function saveEmergencyContact() {
  setMessage();
  clearFormErrors(form);
  if (!form) return;
  const payload = collectEmergencyContactFields(form);
  const errors = [];
  if (!payload.emergency_contact_name) {
    errors.push({ field: 'emergency_contact_name', message: 'Enter the emergency contact name.' });
  }
  if (!payload.emergency_contact_relationship) {
    errors.push({
      field: 'emergency_contact_relationship',
      message: 'Enter the relationship to this person.',
    });
  }
  if (!payload.emergency_contact_phone) {
    errors.push({ field: 'emergency_contact_phone', message: 'Enter the emergency contact phone.' });
  }
  if (errors.length) {
    showFormErrors(form, errors);
    return;
  }
  try {
    const response = await apiRequest('/volunteer/profile', {
      method: 'PUT',
      body: payload,
    });
    if (!response.ok) {
      const errorBody = await response.json().catch(() => ({}));
      setMessage('error', errorBody?.error || 'Failed to save emergency contact');
      return;
    }
    setMessage('success', 'Emergency contact updated.');
  } catch (error) {
    console.error('[Profile] saveEmergencyContact error:', error);
    setMessage('error', 'Network error while saving emergency contact');
  }
}

async function saveMarketingConsent() {
  setMessage();
  try {
    const response = await apiRequest('/volunteer/profile', {
      method: 'PUT',
      body: { marketing_consent: marketingConsentInput?.checked ? 1 : 0 },
    });
    if (!response.ok) {
      const errorBody = await response.json().catch(() => ({}));
      setMessage('error', errorBody?.error || 'Failed to save newsletter preference');
      return;
    }
    setMessage(
      'success',
      marketingConsentInput?.checked
        ? 'You are opted in to the shelter newsletter.'
        : 'Newsletter preference cleared. You will not receive marketing emails.'
    );
  } catch (error) {
    console.error('[Profile] saveMarketingConsent error:', error);
    setMessage('error', 'Network error while saving newsletter preference');
  }
}

function collectNotificationPrefs() {
  return {
    prefer_urgent: document.getElementById('prefer_urgent')?.checked ? 1 : 0,
    prefer_reminders: document.getElementById('prefer_reminders')?.checked ? 1 : 0,
    prefer_threads: document.getElementById('prefer_threads')?.checked ? 1 : 0,
    prefer_fosters: document.getElementById('prefer_fosters')?.checked ? 1 : 0,
    quiet_hours_start: document.getElementById('quiet_hours_start')?.value || null,
    quiet_hours_end: document.getElementById('quiet_hours_end')?.value || null,
  };
}

function fillNotificationPrefs(prefs = {}) {
  const map = [
    ['prefer_urgent', 1],
    ['prefer_reminders', 1],
    ['prefer_threads', 0],
    ['prefer_fosters', 0],
  ];
  map.forEach(([id, fallback]) => {
    const el = document.getElementById(id);
    if (!el) return;
    const raw = prefs[id];
    el.checked = raw == null ? Boolean(fallback) : Number(raw) === 1;
  });
  const startEl = document.getElementById('quiet_hours_start');
  const endEl = document.getElementById('quiet_hours_end');
  if (startEl) {
    startEl.value = prefs.quiet_hours_start
      ? String(prefs.quiet_hours_start).slice(0, 5)
      : '';
  }
  if (endEl) {
    endEl.value = prefs.quiet_hours_end
      ? String(prefs.quiet_hours_end).slice(0, 5)
      : '';
  }
}

async function loadNotificationPrefs() {
  try {
    const res = await apiRequest('/push/prefs', { method: 'GET' });
    if (!res.ok) return;
    const prefs = await res.json();
    fillNotificationPrefs(prefs);
    const status = document.getElementById('pushStatus');
    const pushConfigured = prefs.configured === true;
    if (status && !pushConfigured) {
      // The notifications panel above already says phone alerts are off.
      status.textContent = 'Your choices are saved for when alerts are switched on.';
    }
  } catch (error) {
    console.error('[Profile] loadNotificationPrefs error:', error);
  }
}

async function saveNotificationPrefs() {
  setMessage();
  try {
    const res = await apiRequest('/push/prefs', {
      method: 'PUT',
      body: collectNotificationPrefs(),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      setMessage('error', body.error || 'Failed to save notification preferences');
      return;
    }
    setMessage('success', 'Notification preferences saved.');
  } catch (error) {
    console.error('[Profile] saveNotificationPrefs error:', error);
    setMessage('error', 'Network error saving notification preferences');
  }
}

function collectUsualAvailabilitySlots() {
  if (!usualAvailabilityTable) return [];
  const slots = [];
  usualAvailabilityTable.querySelectorAll('tbody tr[data-weekday]').forEach((row) => {
    const weekday = row.getAttribute('data-weekday');
    row.querySelectorAll('input[type="checkbox"][data-part]').forEach((input) => {
      if (input.checked) {
        slots.push({ weekday, part_of_day: input.getAttribute('data-part') });
      }
    });
  });
  return slots;
}

function fillUsualAvailability(slots = []) {
  if (!usualAvailabilityTable) return;
  const selected = new Set(
    (slots || []).map((s) => `${s.weekday}:${s.part_of_day}`)
  );
  usualAvailabilityTable.querySelectorAll('tbody tr[data-weekday]').forEach((row) => {
    const weekday = row.getAttribute('data-weekday');
    row.querySelectorAll('input[type="checkbox"][data-part]').forEach((input) => {
      const key = `${weekday}:${input.getAttribute('data-part')}`;
      input.checked = selected.has(key);
    });
  });
}

async function loadUsualAvailability() {
  try {
    const res = await apiRequest('/volunteer/usual-availability', { method: 'GET' });
    if (!res.ok) return;
    const body = await res.json();
    fillUsualAvailability(body.slots || []);
  } catch (error) {
    console.error('[Profile] loadUsualAvailability error:', error);
  }
}

async function saveUsualAvailability() {
  setMessage();
  if (usualAvailabilityStatus) usualAvailabilityStatus.textContent = '';
  try {
    const res = await apiRequest('/volunteer/usual-availability', {
      method: 'PUT',
      body: { slots: collectUsualAvailabilitySlots() },
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      setMessage('error', body.error || 'Failed to save usual days');
      return;
    }
    fillUsualAvailability(body.slots || []);
    const count = (body.slots || []).length;
    const note =
      count === 0
        ? 'Usual days cleared.'
        : `Saved ${count} usual day${count === 1 ? '' : 's'}.`;
    setMessage('success', note);
    if (usualAvailabilityStatus) usualAvailabilityStatus.textContent = note;
  } catch (error) {
    console.error('[Profile] saveUsualAvailability error:', error);
    setMessage('error', 'Network error while saving usual days');
  }
}

async function checkExistingProfile() {
  try {
    const res = await apiRequest('/volunteer/profile', { method: 'GET' });
    if (!res.ok) return null;
    const profile = await res.json();
    if (!profile) return null;

    fillForm(profile);
    await loadCustomFields(profile);
    const selected =
      profile.tag_ids ||
      (profile.tags || []).map((t) => t.id);
    await loadTags(selected);

    if (profile.approved) {
      setMessage('success', 'Your profile is approved. Your details are shown below.');
      setFormViewOnly(true);
      if (submitButton) {
        submitButton.disabled = true;
        submitButton.textContent = 'Profile verified';
      }
      if (saveInterestsButton) saveInterestsButton.hidden = false;
      if (saveFosterButton) saveFosterButton.hidden = false;
      if (saveAwayButton) saveAwayButton.hidden = false;
      if (saveMarketingButton) saveMarketingButton.hidden = false;
      if (saveEmergencyContactButton) saveEmergencyContactButton.hidden = false;
      return profile;
    }

    setMessage('success', 'Profile pending approval. We will notify you once approved.');
    if (submitButton) submitButton.disabled = true;
    setFormViewOnly(true);
    if (saveInterestsButton) saveInterestsButton.hidden = false;
    if (saveFosterButton) saveFosterButton.hidden = false;
    if (saveAwayButton) saveAwayButton.hidden = false;
    if (saveMarketingButton) saveMarketingButton.hidden = false;
    if (saveEmergencyContactButton) saveEmergencyContactButton.hidden = false;
    return profile;
  } catch (error) {
    console.error('[Profile] checkExistingProfile error:', error);
    return null;
  }
}

async function handleSubmit(event) {
  event.preventDefault();
  setMessage();
  clearFormErrors(form);

  if (!form) return;

  const payload = formDataToPayload(form);
  const errors = [];
  if (!payload.date_of_birth) errors.push({ field: 'date_of_birth', message: 'Enter your date of birth.' });
  if (!payload.emergency_contact_name) {
    errors.push({ field: 'emergency_contact_name', message: 'Enter the emergency contact name.' });
  }
  if (!payload.emergency_contact_relationship) {
    errors.push({
      field: 'emergency_contact_relationship',
      message: 'Enter the relationship to this person.',
    });
  }
  if (!payload.emergency_contact_phone) {
    errors.push({ field: 'emergency_contact_phone', message: 'Enter the emergency contact phone.' });
  }
  if (!payload.address) errors.push({ field: 'address', message: 'Enter your address.' });
  if (!payload.availability) errors.push({ field: 'availability', message: 'Select your availability.' });
  if ((payload.referee_name && !payload.referee_email) || (!payload.referee_name && payload.referee_email)) {
    errors.push({
      field: payload.referee_name ? 'referee_email' : 'referee_name',
      message: 'Enter both your referee name and email address, or leave both blank.',
    });
  }
  if (errors.length) {
    showFormErrors(form, errors);
    return;
  }

  try {
    const response = await apiRequest('/volunteer/profile', {
      method: 'POST',
      body: payload,
    });

    if (!response.ok) {
      const errorBody = await response.json().catch(() => ({}));
      const errorMessage = errorBody?.error || 'Failed to save profile';
      showFormErrors(form, [{ message: errorMessage }]);
      return;
    }

    setMessage('success', 'Profile completed! Redirecting to dashboard...');
    setTimeout(() => {
      window.location.href = '/pages/volunteer/dashboard.html';
    }, 1500);
  } catch (error) {
    console.error('[Profile] submit error:', error);
    showFormErrors(form, [{ message: 'Network error while saving profile' }]);
  }
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function loadBuddy() {
  const card = document.getElementById('buddyProfileCard');
  const el = document.getElementById('buddyProfileDetails');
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
      lines.push(`<p>You are a buddy for <strong>${names}</strong>.</p>`);
    }
    if (!lines.length) {
      card.hidden = true;
      return;
    }
    card.hidden = false;
    el.innerHTML = lines.join('');
  } catch (error) {
    console.error('[Profile] buddy error:', error);
    card.hidden = true;
  }
}

function referenceStatusLabel(status) {
  switch (status) {
    case 'pending':
      return 'Not yet requested';
    case 'requested':
      return 'Request sent';
    case 'received':
      return 'Received';
    case 'declined':
      return 'Declined';
    case 'expired':
      return 'Expired';
    default:
      return String(status || 'Unknown');
  }
}

function setRefMessage(type, text) {
  const el = document.getElementById('volunteerReferencesMessage');
  if (!el) return;
  el.replaceChildren();
  if (!text) return;
  const p = document.createElement('p');
  p.className = type === 'error' ? 'error' : 'success';
  p.textContent = text;
  el.appendChild(p);
}

async function loadMyReferences() {
  const section = document.getElementById('volunteerReferencesSection');
  const listEl = document.getElementById('volunteerReferencesList');
  if (!section || !listEl) return;
  section.hidden = false;
  try {
    const res = await apiRequest('/vetting/me/references', { method: 'GET' });
    if (!res.ok) {
      listEl.textContent = 'Unable to load your referees right now.';
      return;
    }
    const refs = await res.json();
    listEl.replaceChildren();
    if (!Array.isArray(refs) || !refs.length) {
      const empty = document.createElement('p');
      empty.className = 'ref-meta';
      empty.textContent = 'No referees listed yet.';
      listEl.appendChild(empty);
      return;
    }
    const ul = document.createElement('ul');
    ul.className = 'ref-list';
    refs.forEach((ref) => {
      const li = document.createElement('li');
      li.className = 'ref-row';

      const header = document.createElement('div');
      header.className = 'ref-row-header';
      const strong = document.createElement('strong');
      strong.textContent = ref.referee_name || 'Referee';
      const status = document.createElement('span');
      status.className = 'ref-status';
      status.textContent = referenceStatusLabel(ref.status);
      header.append(strong, status);
      li.appendChild(header);

      const meta = document.createElement('p');
      meta.className = 'ref-meta';
      const parts = [ref.referee_email || ''];
      if (ref.referee_relationship) parts.push(ref.referee_relationship);
      if (ref.status === 'requested' && ref.expires_at) {
        parts.push(`link expires ${String(ref.expires_at).slice(0, 10)}`);
      }
      meta.textContent = parts.filter(Boolean).join(' · ');
      li.appendChild(meta);

      if (ref.status === 'pending') {
        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'secondary button-small';
        removeBtn.textContent = 'Remove';
        removeBtn.addEventListener('click', async () => {
          removeBtn.disabled = true;
          setRefMessage('', '');
          try {
            const delRes = await apiRequest(`/vetting/me/references/${ref.id}`, {
              method: 'DELETE',
            });
            if (!delRes.ok) {
              const body = await delRes.json().catch(() => ({}));
              setRefMessage('error', body.error || 'Unable to remove referee.');
              removeBtn.disabled = false;
              return;
            }
            setRefMessage('success', 'Referee removed.');
            await loadMyReferences();
          } catch (error) {
            console.error('[Profile] remove referee error:', error);
            setRefMessage('error', 'Network error while removing referee.');
            removeBtn.disabled = false;
          }
        });
        li.appendChild(removeBtn);
      }

      ul.appendChild(li);
    });
    listEl.appendChild(ul);
  } catch (error) {
    console.error('[Profile] loadMyReferences error:', error);
    listEl.textContent = 'Unable to load your referees right now.';
  }
}

function bindRefereeForm() {
  const addForm = document.getElementById('addRefereeForm');
  const submitBtn = document.getElementById('addRefereeButton');
  if (!addForm) return;
  addForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    setRefMessage('', '');
    const data = new FormData(addForm);
    const referee_name = String(data.get('referee_name') || '').trim();
    const referee_email = String(data.get('referee_email') || '').trim();
    const referee_relationship = String(data.get('referee_relationship') || '').trim();
    if (!referee_name || !referee_email) {
      setRefMessage('error', 'Enter both your referee name and email address.');
      return;
    }
    if (submitBtn) submitBtn.disabled = true;
    try {
      const res = await apiRequest('/vetting/me/references', {
        method: 'POST',
        body: {
          referee_name,
          referee_email,
          ...(referee_relationship ? { referee_relationship } : {}),
        },
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setRefMessage('error', body.error || 'Could not save referee.');
        return;
      }
      addForm.reset();
      setRefMessage('success', body.message || 'Referee saved.');
      await loadMyReferences();
    } catch (error) {
      console.error('[Profile] add referee error:', error);
      setRefMessage('error', 'Network error while saving referee.');
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });
}

async function init() {
  await requireAuth();
  setDateBounds();
  const existingProfile = await checkExistingProfile();
  await loadBuddy();
  await loadUsualAvailability();

  const inlineRefSection = document.getElementById('profileRefereeSection');
  if (existingProfile) {
    if (inlineRefSection) inlineRefSection.hidden = true;
    await loadMyReferences();
    bindRefereeForm();
  } else {
    if (inlineRefSection) inlineRefSection.hidden = false;
    await loadCustomFields();
    await loadTags([]);
    if (form) {
      form.addEventListener('submit', handleSubmit);
    }
  }

  saveInterestsButton?.addEventListener('click', (event) => {
    event.preventDefault();
    saveInterests();
  });

  saveFosterButton?.addEventListener('click', (event) => {
    event.preventDefault();
    saveFosterHome();
  });

  saveUsualAvailabilityButton?.addEventListener('click', (event) => {
    event.preventDefault();
    saveUsualAvailability();
  });

  saveAwayButton?.addEventListener('click', (event) => {
    event.preventDefault();
    saveAwayMode();
  });

  saveMarketingButton?.addEventListener('click', (event) => {
    event.preventDefault();
    saveMarketingConsent();
  });

  saveEmergencyContactButton?.addEventListener('click', (event) => {
    event.preventDefault();
    saveEmergencyContact();
  });

  document.getElementById('savePrefsButton')?.addEventListener('click', (event) => {
    event.preventDefault();
    saveNotificationPrefs();
  });
  document.getElementById('logoutAllButton')?.addEventListener('click', (event) => {
    event.preventDefault();
    showConfirm({
      heading: 'Sign out of all devices?',
      body: 'This ends every signed-in session, including this one.',
      confirmText: 'Sign out everywhere',
      cancelText: 'Stay signed in',
      onConfirm: () => logoutEverywhere(),
    });
  });
  await mountPushToggle(document.getElementById('pushToggle'));
  mountChangePassword(document.getElementById('changePassword'));
  mountSignedInDevices(document.getElementById('signedInDevices')).catch(() => {});

  await loadNotificationPrefs();
  if (existingProfile) {
    fillNotificationPrefs(existingProfile);
  }

  bindMyDataExport();
}

function getFilenameFromDisposition(contentDisposition) {
  const match = /filename="?([^"]+)"?/i.exec(contentDisposition || '');
  return match?.[1] || null;
}

async function downloadMyData(format) {
  const jsonBtn = document.getElementById('exportMyDataJsonButton');
  const zipBtn = document.getElementById('exportMyDataZipButton');
  const msg = document.getElementById('exportMyDataMessage');
  const buttons = [jsonBtn, zipBtn].filter(Boolean);
  buttons.forEach((btn) => {
    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
  });
  if (msg) msg.textContent = 'Preparing download…';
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
    if (msg) msg.textContent = 'Download started.';
  } catch (error) {
    console.error('[Profile] downloadMyData error:', error);
    if (msg) msg.textContent = 'Unable to download your data right now. Please try again.';
  } finally {
    buttons.forEach((btn) => {
      btn.disabled = false;
      btn.setAttribute('aria-busy', 'false');
    });
  }
}

function bindMyDataExport() {
  document.getElementById('exportMyDataJsonButton')?.addEventListener('click', (event) => {
    event.preventDefault();
    downloadMyData('json');
  });
  document.getElementById('exportMyDataZipButton')?.addEventListener('click', (event) => {
    event.preventDefault();
    downloadMyData('zip');
  });
}

document.addEventListener('DOMContentLoaded', init);
