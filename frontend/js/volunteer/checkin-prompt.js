// SL-DAY-28: optional feedback check-in after the 3rd and every 10th completed
// shift. Shown inline on the volunteer home page only when one is due.
import { apiRequest } from '../config.js';
import { escapeHtml } from '../utils/escapeHtml.js';

const section = document.getElementById('checkinSection');
const lede = document.getElementById('checkinLede');
const form = document.getElementById('checkinForm');
const howOptions = document.getElementById('checkinHowOptions');
const helpEl = document.getElementById('checkinHelp');
const freeEl = document.getElementById('checkinFree');
const sendBtn = document.getElementById('checkinSend');
const notNowBtn = document.getElementById('checkinNotNow');
const messageEl = document.getElementById('checkinMessage');

function setMessage(text, tone = 'neutral') {
  if (!messageEl) return;
  messageEl.textContent = text || '';
  messageEl.dataset.tone = tone;
}

function shiftWord(n) {
  return n === 1 ? 'shift' : 'shifts';
}

function renderOptions(options) {
  if (!howOptions) return;
  howOptions.innerHTML = options
    .map(
      (o) => `<label><input type="radio" name="how_it_went" value="${escapeHtml(o.value)}" /> ${escapeHtml(o.label)}</label>`
    )
    .join('');
}

function finish(text) {
  if (form) form.hidden = true;
  if (lede) lede.hidden = true;
  setMessage(text, 'success');
}

async function load() {
  if (!section) return;
  let data;
  try {
    const res = await apiRequest('/volunteer-checkins/me', { method: 'GET' });
    if (!res.ok) return;
    data = await res.json();
  } catch {
    return;
  }
  if (!data || !data.due) return;
  const n = Number(data.checkpoint) || 0;
  if (lede) {
    lede.textContent = `You have now done ${n} ${shiftWord(n)} with us. If you have a minute, tell the team how it is going.`;
  }
  renderOptions(Array.isArray(data.options) ? data.options : []);
  section.hidden = false;
}

async function onSubmit(event) {
  event.preventDefault();
  const checked = form.querySelector('input[name="how_it_went"]:checked');
  const body = {
    how_it_went: checked ? checked.value : null,
    what_would_help: helpEl?.value.trim() || null,
    free_text: freeEl?.value.trim() || null,
  };
  if (!body.how_it_went && !body.what_would_help && !body.free_text) {
    setMessage('Answer at least one question, or choose Not now.', 'error');
    return;
  }
  sendBtn.disabled = true;
  try {
    const res = await apiRequest('/volunteer-checkins/me', { method: 'POST', body });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setMessage(data.error || 'Could not send that. Try again later.', 'error');
      return;
    }
    finish('Thanks. Your shelter team will read this.');
  } catch (error) {
    setMessage(error.message || 'Could not send that. Try again later.', 'error');
  } finally {
    sendBtn.disabled = false;
  }
}

async function onNotNow() {
  notNowBtn.disabled = true;
  try {
    const res = await apiRequest('/volunteer-checkins/me/dismiss', { method: 'POST' });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setMessage(data.error || 'Could not save that. Try again later.', 'error');
      return;
    }
    if (section) section.hidden = true;
  } catch (error) {
    setMessage(error.message || 'Could not save that. Try again later.', 'error');
  } finally {
    notNowBtn.disabled = false;
  }
}

form?.addEventListener('submit', onSubmit);
notNowBtn?.addEventListener('click', onNotNow);
load();
