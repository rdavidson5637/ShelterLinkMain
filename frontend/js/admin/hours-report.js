/**
 * Hours by team (SL-NEXT-17): one month of approved volunteer hours, one row
 * per team. The table comes straight from report.table, the same rows the
 * CSV export writes, so the download always matches what is on screen.
 *
 * SL-NEXT-24: the trustee figures (report.figures) and the plain-words
 * summary (report.summary) are built on the server from the same data and
 * shown here as given. This file does no arithmetic of its own.
 */
import { API_URL, apiRequest } from '../config.js';
import { requireAuth, checkAuth, logout, isStaffOrAdminRole } from '../auth.js';
import { renderErrorState } from '../utils/listState.js';

const form = document.getElementById('hoursMonthForm');
const monthInput = document.getElementById('hoursMonth');
const messageEl = document.getElementById('hoursMessage');
const resultsEl = document.getElementById('hoursResults');
const periodEl = document.getElementById('hoursPeriod');
const headlineEl = document.getElementById('hoursHeadline');
const headEl = document.getElementById('hoursHead');
const bodyEl = document.getElementById('hoursBody');
const footEl = document.getElementById('hoursFoot');
const pendingEl = document.getElementById('hoursPending');
const csvLink = document.getElementById('hoursCsvLink');
const figuresEl = document.getElementById('hoursFigures');
const summaryEl = document.getElementById('hoursSummary');
const copyButton = document.getElementById('hoursCopySummary');
const copyStatusEl = document.getElementById('hoursCopyStatus');
const figuresCsvLink = document.getElementById('hoursFiguresCsvLink');
const logoutButton = document.getElementById('logoutButton');

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

function formatMonth(ym) {
  const [y, m] = ym.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('en-GB', {
    month: 'long', year: 'numeric', timeZone: 'UTC',
  });
}

function plural(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}

function setMessage(text) {
  if (!text) {
    messageEl.replaceChildren();
    return;
  }
  const p = document.createElement('p');
  p.className = 'error-message';
  p.textContent = text;
  messageEl.replaceChildren(p);
}

function tableRow(values, cellTag) {
  const tr = document.createElement('tr');
  values.forEach((value, i) => {
    const isLabel = i === 0;
    const td = document.createElement(isLabel && cellTag === 'td' ? 'th' : cellTag);
    if (td.tagName === 'TH' && cellTag === 'td') td.scope = 'row';
    td.textContent = String(value);
    if (!isLabel) td.className = 'num';
    tr.appendChild(td);
  });
  return tr;
}

function renderFigures(figures) {
  const items = [];
  for (const [label, value] of figures.rows) {
    if (label === 'Month') continue;
    const wrap = document.createElement('div');
    const dt = document.createElement('dt');
    dt.textContent = label;
    const dd = document.createElement('dd');
    dd.textContent = String(value);
    wrap.append(dt, dd);
    items.push(wrap);
  }
  figuresEl.replaceChildren(...items);
}

async function copySummary() {
  const text = summaryEl.textContent;
  try {
    await navigator.clipboard.writeText(text);
    copyStatusEl.textContent = 'Summary copied.';
  } catch {
    const range = document.createRange();
    range.selectNodeContents(summaryEl);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    copyStatusEl.textContent = 'Summary selected. Press Ctrl+C or Cmd+C to copy.';
  }
}

function render(report) {
  const monthLabel = formatMonth(report.month);
  periodEl.textContent = monthLabel;

  const t = report.totals;
  headlineEl.textContent = t.hours > 0
    ? `${plural(t.hours, 'hour', 'hours')} from ${plural(t.volunteers, 'volunteer', 'volunteers')} across ${plural(t.shifts, 'shift', 'shifts')}.`
    : `No approved hours yet for ${monthLabel}.`;

  const { columns, rows, total } = report.table;
  headEl.replaceChildren(
    ...columns.map((label, i) => {
      const th = document.createElement('th');
      th.scope = 'col';
      th.textContent = label;
      if (i > 0) th.className = 'num';
      return th;
    })
  );

  if (rows.length) {
    bodyEl.replaceChildren(...rows.map((values) => tableRow(values, 'td')));
  } else {
    const td = document.createElement('td');
    td.colSpan = columns.length;
    td.textContent = 'No team has approved hours this month.';
    const tr = document.createElement('tr');
    tr.appendChild(td);
    bodyEl.replaceChildren(tr);
  }
  footEl.replaceChildren(tableRow(total, 'td'));

  if (report.pending.records > 0) {
    const { records, hours } = report.pending;
    pendingEl.textContent = `${plural(records, 'entry', 'entries')} logged by hand (${plural(hours, 'hour', 'hours')}) ${records === 1 ? 'is' : 'are'} waiting for approval and not counted above. `;
    const link = document.createElement('a');
    link.href = '/pages/admin/approve-hours.html';
    link.textContent = 'Review hours';
    pendingEl.appendChild(link);
    pendingEl.hidden = false;
  } else {
    pendingEl.replaceChildren();
    pendingEl.hidden = true;
  }

  renderFigures(report.figures);
  summaryEl.textContent = report.summary;
  copyStatusEl.textContent = '';

  const query = new URLSearchParams({ month: report.month }).toString();
  csvLink.href = `${API_URL}/admin/reports/hours.csv?${query}`;
  csvLink.setAttribute('download', `hours-by-team-${report.month}.csv`);
  figuresCsvLink.href = `${API_URL}/admin/reports/hours-figures.csv?${query}`;
  figuresCsvLink.setAttribute('download', `trustee-figures-${report.month}.csv`);
  resultsEl.hidden = false;
}

async function loadReport() {
  const month = monthInput.value;
  setMessage('');
  if (!MONTH_RE.test(month)) {
    resultsEl.hidden = true;
    setMessage('Choose a month.');
    return;
  }

  const params = new URLSearchParams({ month });
  history.replaceState(null, '', `?${params.toString()}`);
  try {
    const res = await apiRequest(`/admin/reports/hours?${params.toString()}`, { method: 'GET' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      resultsEl.hidden = true;
      setMessage(data.error || 'The hours could not be loaded.');
      return;
    }
    render(data);
  } catch (error) {
    resultsEl.hidden = true;
    messageEl.replaceChildren(
      renderErrorState({
        title: 'The hours could not be loaded',
        body: error.message || 'Check your connection and try again.',
        onRetry: loadReport,
      })
    );
  }
}

async function init() {
  await requireAuth();
  const user = await checkAuth();
  if (!isStaffOrAdminRole(user)) {
    window.location.href = '/pages/volunteer/dashboard.html';
    return;
  }

  logoutButton?.addEventListener('click', (event) => {
    event.preventDefault();
    logout();
  });

  const requested = new URLSearchParams(window.location.search).get('month');
  if (requested && MONTH_RE.test(requested)) {
    monthInput.value = requested;
  } else {
    const today = new Date();
    monthInput.value = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`;
  }

  copyButton.addEventListener('click', () => {
    copySummary();
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    loadReport();
  });

  await loadReport();
}

document.addEventListener('DOMContentLoaded', () => {
  init().catch((err) => console.error(err));
});
