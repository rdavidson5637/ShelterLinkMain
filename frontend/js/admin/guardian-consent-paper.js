// Staff entering a parent or guardian's consent from a paper form (SL-NEXT-08).
// Shown on the volunteer profile panel next to the consent status. Uses the
// existing staff API: POST /admin/volunteers/:userId/guardian-consent.
// The HTML and body builders are free of DOM access so they can be tested.
import { escapeHtml } from '../utils/escapeHtml.js';

export const PAPER_FORM_ID = 'paperGuardianConsentForm';

/** Today's date as YYYY-MM-DD in the browser's local time. */
export function localTodayIso(now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** Whether staff should be offered the paper form for this status. */
export function canRecordPaperConsent(status) {
  return Boolean(status && status.consent_required && !status.under_min_age && !status.consent);
}

/**
 * The paper-form screen. volunteerName is shown so staff can check they are
 * on the right volunteer before saving.
 */
export function paperConsentFormHtml({ volunteerName = '', today = localTodayIso() } = {}) {
  const who = volunteerName ? escapeHtml(volunteerName) : 'this volunteer';
  return `
    <form id="${PAPER_FORM_ID}" novalidate style="display:grid; gap:0.5rem; margin-top:0.5rem; max-width:32rem;">
      <p style="margin:0;"><strong>Record consent from a paper form</strong><br>
        <small>For ${who}. Copy the details from the form the parent or guardian signed. Keep the paper form as your shelter's policy says.</small></p>
      <label>
        Parent or guardian's full name
        <input type="text" name="guardian_name" maxlength="200" required autocomplete="off">
      </label>
      <label>
        Relationship to the volunteer
        <input type="text" name="guardian_relationship" maxlength="100" required placeholder="For example mother or legal guardian" autocomplete="off">
      </label>
      <label>
        Phone
        <input type="tel" name="guardian_phone" maxlength="40" autocomplete="off">
      </label>
      <label>
        Email
        <input type="email" name="guardian_email" maxlength="254" autocomplete="off">
      </label>
      <p style="margin:0;"><small>Give a phone number, an email address, or both, as written on the form.</small></p>
      <label>
        Date signed on the form
        <input type="date" name="consent_date" max="${escapeHtml(today)}" value="${escapeHtml(today)}" required>
      </label>
      <label style="display:flex; gap:0.5rem; align-items:flex-start;">
        <input type="checkbox" name="confirm" value="true" required>
        <span>I have the signed paper form for ${who} and the details above match it.</span>
      </label>
      <div>
        <button type="submit" class="button-small">Save consent</button>
      </div>
      <p id="paperGuardianConsentStatus" class="form-status" role="status" hidden></p>
    </form>`;
}

/** Turn the form's values into the API body. */
export function paperConsentBody(values = {}) {
  const text = (v) => (typeof v === 'string' ? v.trim() : '');
  const body = {
    guardian_name: text(values.guardian_name),
    guardian_relationship: text(values.guardian_relationship),
    consent_date: text(values.consent_date),
  };
  const phone = text(values.guardian_phone);
  const email = text(values.guardian_email);
  if (phone) body.guardian_phone = phone;
  if (email) body.guardian_email = email;
  if (values.confirm === true || values.confirm === 'true' || values.confirm === 'on') body.confirm = true;
  return body;
}

/** One line per field error from the API, in form order. */
export function paperConsentErrorText(apiBody = {}) {
  const order = ['guardian_name', 'guardian_relationship', 'guardian_phone', 'guardian_email', 'consent_date', 'confirm'];
  const fields = apiBody.fields || {};
  const lines = order.filter((k) => fields[k]).map((k) => fields[k]);
  return lines.length ? lines.join(' ') : apiBody.error || 'Could not save consent.';
}

/** Wire up the form once it is in the page. */
export function bindPaperConsentForm({ userId, apiRequest, onSaved }) {
  const form = document.getElementById(PAPER_FORM_ID);
  if (!form) return;
  const statusEl = document.getElementById('paperGuardianConsentStatus');
  const say = (text, kind) => {
    if (!statusEl) return;
    statusEl.textContent = text;
    statusEl.dataset.kind = kind;
    statusEl.hidden = !text;
  };
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const body = paperConsentBody({
      guardian_name: data.get('guardian_name'),
      guardian_relationship: data.get('guardian_relationship'),
      guardian_phone: data.get('guardian_phone'),
      guardian_email: data.get('guardian_email'),
      consent_date: data.get('consent_date'),
      confirm: data.get('confirm'),
    });
    const button = form.querySelector('button[type="submit"]');
    if (button) button.disabled = true;
    say('Saving…', 'info');
    try {
      const res = await apiRequest(`/admin/volunteers/${userId}/guardian-consent`, {
        method: 'POST',
        body,
      });
      if (res.ok) {
        say('', 'success');
        if (onSaved) await onSaved();
        return;
      }
      const errBody = await res.json().catch(() => ({}));
      say(paperConsentErrorText(errBody), 'error');
    } catch {
      say('Network error while saving consent.', 'error');
    }
    if (button) button.disabled = false;
  });
}
