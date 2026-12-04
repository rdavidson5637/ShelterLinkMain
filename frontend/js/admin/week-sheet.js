import { apiRequest, API_URL } from '../config.js';
import { requireAuth, checkAuth, logout, isStaffOrAdminRole, applyRoleVisibility } from '../auth.js';
import { formatShiftWhen, toIsoDateLocal } from '../utils/dateFormat.js';
import {
  buildWeekRotaModel,
  classifyShiftCover,
  classifyDayCover,
} from '../utils/rotaCoverModel.js';
import { ADD_SHIFT_HREF, emptyStateHtml } from '../utils/emptyStates.js';

const weekStartInput = document.getElementById('weekStart');
const loadButton = document.getElementById('loadButton');
const prevWeekButton = document.getElementById('prevWeekButton');
const thisWeekButton = document.getElementById('thisWeekButton');
const nextWeekButton = document.getElementById('nextWeekButton');
const printButton = document.getElementById('printButton');
const icsDownload = document.getElementById('icsDownload');
const contentEl = document.getElementById('weekSheetContent');
const messageEl = document.getElementById('message');
const logoutButton = document.getElementById('logoutButton');
const copyForm = document.getElementById('weekCopyForm');
const copySourceInput = document.getElementById('copySourceWeek');
const copyTargetInput = document.getElementById('copyTargetWeek');
const copyMessageEl = document.getElementById('weekCopyMessage');
const copyPreviewEl = document.getElementById('weekCopyPreview');

function mondayOf(isoDate) {
  // Noon avoids DST-transition edge cases when shifting by whole days.
  const d = new Date(`${isoDate}T12:00:00`);
  const day = d.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diff);
  return toIsoDateLocal(d);
}

function todayMonday() {
  return mondayOf(toIsoDateLocal());
}

function setMessage(type, text) {
  if (!messageEl) return;
  if (!text) {
    messageEl.innerHTML = '';
    return;
  }
  const css = type === 'error' ? 'error-message' : 'success-message';
  const note = document.createElement('p');
  note.className = css;
  note.textContent = text;
  messageEl.replaceChildren(note);
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatDayHeading(dateIso) {
  const d = new Date(`${dateIso}T12:00:00`);
  return d.toLocaleDateString('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

function formatShortRangeDate(dateIso) {
  if (!dateIso) return '';
  const d = new Date(`${dateIso}T12:00:00`);
  if (Number.isNaN(d.getTime())) return String(dateIso);
  return d.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
  });
}

function updateIcsLink(weekStart) {
  if (!icsDownload) return;
  icsDownload.href = `${API_URL}/admin/week-sheet.ics?week_start=${encodeURIComponent(weekStart)}`;
}

function syncWeekQuery(weekStart) {
  if (typeof window === 'undefined' || !window.history?.replaceState) return;
  const url = new URL(window.location.href);
  url.searchParams.set('week_start', weekStart);
  window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
}

function renderVolunteerRow(v) {
  return `<tr>
    <td>${escapeHtml(v.name)}</td>
    <td>${escapeHtml(v.phone || '\u2014')}</td>
    <td>${escapeHtml(v.check_in_status || '\u2014')}</td>
  </tr>`;
}

function renderAnimal(a) {
  const photo = a.photo_filename
    ? `<img class="animal-thumb" src="/api/animals/${Number(a.id)}/photo" alt="" aria-hidden="true" width="40" height="40" />`
    : '';
  const handling = a.handling_notes
    ? ` \u00b7 <span class="handling-warn">${escapeHtml(a.handling_notes)}</span>`
    : '';
  return `<li>${photo}<span><strong>${escapeHtml(a.name)}</strong> (${escapeHtml(a.species)})${
    a.kennel_ref ? ` \u00b7 ${escapeHtml(a.kennel_ref)}` : ''
  }${handling}</span></li>`;
}

function isShortStaffedShift(opp) {
  const filled = (opp.volunteers || []).length;
  const max =
    opp.max_volunteers == null || opp.max_volunteers === ''
      ? null
      : Number(opp.max_volunteers);
  if (max == null) return filled === 0;
  return filled < max;
}

function renderCoverPill(cover) {
  return `<span class="rota-cover-pill is-cover-${escapeHtml(cover.tone)}" data-cover-state="${escapeHtml(cover.state)}" data-cover-tone="${escapeHtml(cover.tone)}">
    <span class="rota-cover-pill-state">${escapeHtml(cover.label)}</span>
    <span class="rota-cover-pill-needed">${escapeHtml(cover.neededText)}</span>
    <span class="rota-cover-pill-count">${escapeHtml(cover.countText)}</span>
  </span>`;
}

function renderShift(opp) {
  const animals = (opp.animals || []).map(renderAnimal).join('');
  const volunteers = opp.volunteers || [];
  const tableBody = volunteers.length
    ? volunteers.map(renderVolunteerRow).join('')
    : '<tr><td colspan="3">No accepted volunteers yet.</td></tr>';
  const cover = classifyShiftCover(opp);
  const shortStaffed = isShortStaffedShift(opp);
  const shiftId = Number(opp.opportunity_id || opp.id);
  const urgentCoverAction =
    shortStaffed && String(opp.status || 'open').toLowerCase() === 'open'
      ? `<p class="week-sheet-urgent-action no-print"><a class="text-link" href="/pages/admin/urgent-cover.html?shift=${shiftId}">Post urgent cover for this shift</a></p>`
      : '';
  const usualPanel = shortStaffed
    ? `<div
         class="usual-availability-panel no-print"
         data-opportunity-id="${shiftId}"
         aria-live="polite"
       >
         <p class="usual-availability-loading">Looking up usual availability\u2026</p>
       </div>`
    : '';

  return `
    <article
      class="week-sheet-shift is-cover-${escapeHtml(cover.tone)}"
      id="shift-${shiftId}"
      data-cover-state="${escapeHtml(cover.state)}"
      data-cover-tone="${escapeHtml(cover.tone)}"
    >
      <div class="week-sheet-shift-head">
        <h3>${escapeHtml(opp.title || 'Shift')}</h3>
        ${renderCoverPill(cover)}
      </div>
      <p class="week-sheet-meta">
        ${escapeHtml(formatShiftWhen(opp.start_date, opp.end_date))}
        \u00b7 ${escapeHtml(opp.location || 'Location TBA')}
        \u00b7 Code: <code>${escapeHtml(opp.check_in_code || '\u2014')}</code>
        \u00b7 Waitlist: ${Number(opp.waitlist_count) || 0}
        \u00b7 Spots: ${volunteers.length}${
          opp.max_volunteers != null ? ` / ${opp.max_volunteers}` : ''
        }
      </p>
      ${urgentCoverAction}
      ${animals ? `<ul class="week-sheet-animals">${animals}</ul>` : ''}
      <div class="table-wrapper">
        <table>
          <caption>Accepted volunteers</caption>
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Phone</th>
              <th scope="col">Check-in</th>
            </tr>
          </thead>
          <tbody>${tableBody}</tbody>
        </table>
      </div>
      ${usualPanel}
    </article>
  `;
}

function renderUsualAvailabilityPanel(panel, summary) {
  const match = summary.match || {};
  const volunteers = Array.isArray(summary.volunteers) ? summary.volunteers : [];
  const matchLabel = [match.weekday_label, match.part_label]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  if (!volunteers.length) {
    panel.innerHTML = `<p class="usual-availability-empty">No approved volunteers marked usual availability for ${escapeHtml(
      matchLabel || 'this part of the day'
    )}.</p>`;
    return;
  }

  const rows = volunteers
    .map((v) => {
      const name = escapeHtml(v.name || 'Volunteer');
      const email = escapeHtml(v.email || '');
      const disabled = v.email ? '' : ' disabled';
      return `<li class="usual-availability-row">
        <div>
          <strong>${name}</strong>
          ${email ? `<span class="usual-availability-email">${email}</span>` : ''}
        </div>
        <button
          type="button"
          class="secondary button-secondary button-small"
          data-email-user="${Number(v.user_id)}"
          ${disabled}
        >Email about this shift</button>
      </li>`;
    })
    .join('');

  panel.innerHTML = `
    <h4 class="usual-availability-heading">Usually available (${escapeHtml(matchLabel)})</h4>
    <p class="usual-availability-lede">Same shelter only. Email sends only when you click.</p>
    <ul class="usual-availability-list">${rows}</ul>
  `;

  panel.querySelectorAll('[data-email-user]').forEach((button) => {
    button.addEventListener('click', () => {
      emailUsualAvailability(
        Number(panel.getAttribute('data-opportunity-id')),
        Number(button.getAttribute('data-email-user')),
        button
      );
    });
  });
}

async function loadUsualAvailabilityPanels() {
  if (!contentEl) return;
  const panels = Array.from(
    contentEl.querySelectorAll('.usual-availability-panel[data-opportunity-id]')
  );
  await Promise.all(
    panels.map(async (panel) => {
      const id = Number(panel.getAttribute('data-opportunity-id'));
      try {
        const res = await apiRequest(`/opportunities/${id}/usual-availability`, {
          method: 'GET',
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          panel.innerHTML = `<p class="usual-availability-empty">${escapeHtml(
            err.error || 'Could not load usual availability.'
          )}</p>`;
          return;
        }
        const summary = await res.json();
        renderUsualAvailabilityPanel(panel, summary);
      } catch (error) {
        console.error('[WeekSheet] usual availability error:', error);
        panel.innerHTML =
          '<p class="usual-availability-empty">Could not load usual availability.</p>';
      }
    })
  );
}

async function emailUsualAvailability(opportunityId, userId, button) {
  if (!opportunityId || !userId) return;
  const original = button?.textContent || 'Email about this shift';
  if (button) {
    button.disabled = true;
    button.textContent = 'Sending\u2026';
  }
  try {
    const res = await apiRequest(`/opportunities/${opportunityId}/usual-availability/email`, {
      method: 'POST',
      body: { user_id: userId },
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      setMessage('error', body.error || 'Could not send email.');
      if (button) {
        button.disabled = false;
        button.textContent = original;
      }
      return;
    }
    setMessage('success', 'Email sent.');
    if (button) button.textContent = 'Emailed';
  } catch (error) {
    console.error('[WeekSheet] email usual availability error:', error);
    setMessage('error', 'Network error while sending email.');
    if (button) {
      button.disabled = false;
      button.textContent = original;
    }
  }
}

function coverageLabel(row) {
  if (!row || row.level === 'none') return 'No shifts';
  if (row.capped_shifts === 0) {
    return `${row.filled} booked \u00b7 no capacity set`;
  }
  return `${row.open} needed \u00b7 ${row.filled}/${row.capacity} filled`;
}

function renderRotaCell(cell) {
  const c = cell.cover;
  const neededAttr = c.needed != null ? String(c.needed) : '';
  return `<a
    class="rota-cell is-cover-${escapeHtml(c.tone)} is-state-${escapeHtml(c.state)}"
    href="#${escapeHtml(cell.anchorId)}"
    data-opportunity-id="${escapeHtml(cell.id)}"
    data-cover-state="${escapeHtml(c.state)}"
    data-cover-tone="${escapeHtml(c.tone)}"
    data-needed="${escapeHtml(neededAttr)}"
    aria-label="${escapeHtml(cell.ariaLabel)}"
  >
    <span class="rota-cell-top">
      <span class="rota-cell-state">${escapeHtml(c.label)}</span>
      <span class="rota-cell-count">${escapeHtml(c.countText)}</span>
    </span>
    <span class="rota-cell-needed">${escapeHtml(c.neededText)}</span>
    <span class="rota-cell-time">${escapeHtml(cell.timeLabel)}</span>
    <span class="rota-cell-type">${escapeHtml(cell.shiftType)}</span>
  </a>`;
}

function renderRotaDayColumn(day) {
  const c = day.cover;
  const cellsHtml = day.cells.length
    ? day.cells.map(renderRotaCell).join('')
    : '<p class="rota-day-empty">No shifts</p>';

  return `<div
    class="rota-day-col is-cover-${escapeHtml(c.tone)}${day.isToday ? ' is-today' : ''}"
    data-date="${escapeHtml(day.date)}"
    data-cover-state="${escapeHtml(c.state)}"
    data-cover-tone="${escapeHtml(c.tone)}"
  >
    <div class="rota-day-head">
      <a class="rota-day-link" href="#${escapeHtml(day.anchorId)}">
        <span class="rota-day-weekday">${escapeHtml(day.weekdayLabel)}${
          day.isToday ? ' \u00b7 Today' : ''
        }</span>
        <span class="rota-day-date">${escapeHtml(day.dateLabel)}</span>
      </a>
      <div class="rota-day-cover">
        <span class="rota-day-state">${escapeHtml(c.label)}</span>
        ${
          c.state !== 'none'
            ? `<span class="rota-day-needed">${escapeHtml(c.neededText)}</span>`
            : ''
        }
      </div>
    </div>
    <div class="rota-day-cells">${cellsHtml}</div>
  </div>`;
}

function renderCoverageDayCell(dayModel) {
  const legacy = dayModel.legacyCoverage || { level: 'none' };
  const level = legacy.level || 'none';
  const cover = dayModel.cover || classifyDayCover(null, legacy);
  const countLine =
    cover.shiftCount > 0
      ? `${cover.neededText} \u00b7 ${cover.countText}`
      : 'No shifts';
  return `<th scope="col" class="coverage-heat-cell is-${escapeHtml(level)} is-cover-${escapeHtml(cover.tone)}" data-cover-state="${escapeHtml(cover.state)}" data-cover-tone="${escapeHtml(cover.tone)}">
    <span class="coverage-heat-day">${escapeHtml(dayModel.weekdayLabel)} ${escapeHtml(dayModel.dateLabel)}</span>
    <span class="coverage-heat-level">${escapeHtml(cover.label)}</span>
    <span class="coverage-heat-counts">${escapeHtml(countLine)}</span>
  </th>`;
}

function renderCoverageRoleRow(role) {
  const cover = classifyDayCover(null, role);
  const places =
    role.capped_shifts === 0
      ? `${role.filled} booked`
      : `${role.open} needed (${role.filled}/${role.capacity})`;
  return `<tr class="coverage-role-row is-${escapeHtml(role.level || 'none')} is-cover-${escapeHtml(cover.tone)}">
    <th scope="row">${escapeHtml(role.title)}</th>
    <td><span class="rota-inline-state is-cover-${escapeHtml(cover.tone)}">${escapeHtml(cover.label)}</span></td>
    <td>${escapeHtml(places)}</td>
    <td>${Number(role.shift_count) || 0}</td>
  </tr>`;
}

function renderCoverage(coverage, rota) {
  if (!coverage && !rota) return '';
  const roles = coverage?.roles || [];
  const roleBody = roles.length
    ? roles.map(renderCoverageRoleRow).join('')
    : '<tr><td colspan="4">No shifts this week.</td></tr>';
  const range =
    rota?.weekStart && rota?.weekEnd
      ? `${formatShortRangeDate(rota.weekStart)} \u2013 ${formatShortRangeDate(rota.weekEnd)}`
      : 'This week';
  const summaryLine = rota?.summary?.headline || coverageLabel(coverage?.week);

  return `
    <section class="coverage-heat rota-week no-print" aria-labelledby="coverageHeatHeading">
      <header class="coverage-heat-header rota-week-header">
        <div>
          <h2 id="coverageHeatHeading">Week rota (${escapeHtml(range)})</h2>
          <p class="rota-week-summary" id="rotaWeekSummary">${escapeHtml(summaryLine)}</p>
        </div>
        <ul class="rota-legend" aria-label="Cover state key">
          <li class="rota-legend-item is-cover-green">
            <span class="rota-legend-swatch" aria-hidden="true"></span>
            <span><strong>Covered</strong> (0 needed)</span>
          </li>
          <li class="rota-legend-item is-cover-amber">
            <span class="rota-legend-swatch" aria-hidden="true"></span>
            <span><strong>Short</strong> (places needed)</span>
          </li>
          <li class="rota-legend-item is-cover-red">
            <span class="rota-legend-swatch" aria-hidden="true"></span>
            <span><strong>Uncovered or urgent</strong></span>
          </li>
        </ul>
      </header>
      <div class="rota-grid" id="rotaWeekGrid" role="region" aria-label="Weekly rota cells by cover state">
        ${(rota?.days || []).map(renderRotaDayColumn).join('')}
      </div>
      <details class="rota-breakdown">
        <summary class="rota-breakdown-summary">Daily cover totals and breakdown by shift title</summary>
        <div class="rota-breakdown-body">
          <table class="coverage-heat-table">
            <caption class="visually-hidden">Cover state and open places for each day of the week</caption>
            <thead>
              <tr>${(rota?.days || []).map(renderCoverageDayCell).join('')}</tr>
            </thead>
          </table>
          <h3 class="coverage-roles-heading">By shift title</h3>
          <p class="coverage-roles-lede">Shift titles are the roles on the rota. Sorted with the most people needed first.</p>
          <div class="table-wrapper">
            <table class="coverage-roles-table">
              <caption class="visually-hidden">Open places by shift title</caption>
              <thead>
                <tr>
                  <th scope="col">Shift</th>
                  <th scope="col">Cover state</th>
                  <th scope="col">People needed</th>
                  <th scope="col">Shifts</th>
                </tr>
              </thead>
              <tbody>${roleBody}</tbody>
            </table>
          </div>
        </div>
      </details>
    </section>
  `;
}

function renderDay(day, dayModel) {
  const shifts = day.opportunities || [];
  const body = shifts.length
    ? shifts.map(renderShift).join('')
    : '<p class="week-sheet-empty-day">No shifts this day.</p>';
  const cover = dayModel?.cover || classifyDayCover(day);
  const coverNote =
    cover.shiftCount > 0
      ? `<p class="week-sheet-day-coverage">
          <span class="rota-inline-state is-cover-${escapeHtml(cover.tone)}">${escapeHtml(cover.label)}</span>
          <span>${escapeHtml(cover.neededText)} \u00b7 ${escapeHtml(cover.countText)} filled</span>
          <a class="no-print" href="${escapeHtml(dayModel?.daySheetHref || `/pages/admin/day-sheet.html?date=${encodeURIComponent(day.date)}`)}">Open day sheet</a>
        </p>`
      : '';
  return `
    <section class="week-sheet-day" id="day-${escapeHtml(day.date)}">
      <h2>${escapeHtml(formatDayHeading(day.date))}</h2>
      ${coverNote}
      ${body}
    </section>
  `;
}

async function loadSheet() {
  let weekStart = weekStartInput?.value || todayMonday();
  weekStart = mondayOf(weekStart);
  if (weekStartInput) weekStartInput.value = weekStart;
  updateIcsLink(weekStart);
  syncWeekQuery(weekStart);
  setMessage();
  if (contentEl) contentEl.innerHTML = '<p>Loading\u2026</p>';
  try {
    const res = await apiRequest(
      `/admin/week-sheet?week_start=${encodeURIComponent(weekStart)}`
    );
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      setMessage('error', err.error || 'Unable to load week sheet.');
      if (contentEl) contentEl.innerHTML = '';
      return;
    }
    const sheet = await res.json();
    const rota = buildWeekRotaModel(sheet, { todayIso: toIsoDateLocal() });
    const dayModelByDate = new Map(rota.days.map((d) => [d.date, d]));
    const shiftCount = (sheet.days || []).reduce(
      (n, day) => n + (Array.isArray(day.opportunities) ? day.opportunities.length : 0),
      0
    );
    const emptyWeek = shiftCount
      ? ''
      : emptyStateHtml({
          title:
            weekStart === todayMonday()
              ? "No open shifts this week. Add a shift, or copy last week's rota."
              : "No shifts in this week. Add a shift, or copy the week before.",
          actions: [
            { label: 'Add a shift', href: ADD_SHIFT_HREF },
            {
              label: weekStart === todayMonday() ? "Copy last week's rota" : 'Copy the week before',
              id: 'copyPreviousWeekButton',
            },
          ],
        });
    contentEl.innerHTML = `
      ${emptyWeek}
      ${renderCoverage(sheet.coverage, rota)}
      ${(sheet.days || [])
        .map((day) => renderDay(day, dayModelByDate.get(day.date)))
        .join('')}
    `;
    document.getElementById('copyPreviousWeekButton')?.addEventListener('click', () => {
      if (copySourceInput) copySourceInput.value = addDaysIso(weekStart, -7);
      if (copyTargetInput) copyTargetInput.value = weekStart;
      document.getElementById('weekCopySection')?.scrollIntoView?.({ block: 'start' });
      previewCopy().catch(() => {});
    });
    await loadUsualAvailabilityPanels();
  } catch (error) {
    console.error('[WeekSheet] load error:', error);
    setMessage('error', 'Network error loading week sheet.');
  }
}

// ---- Copy a week (SL-LATER-31) -------------------------------------------

function addDaysIso(isoDate, days) {
  const d = new Date(`${isoDate}T12:00:00`);
  d.setDate(d.getDate() + days);
  return toIsoDateLocal(d);
}

function setCopyMessage(type, text) {
  if (!copyMessageEl) return;
  if (!text) {
    copyMessageEl.replaceChildren();
    return;
  }
  const note = document.createElement('p');
  note.className = type === 'error' ? 'error-message' : 'success-message';
  note.textContent = text;
  copyMessageEl.replaceChildren(note);
}

function copyWeeks() {
  const source = copySourceInput?.value ? mondayOf(copySourceInput.value) : '';
  const target = copyTargetInput?.value ? mondayOf(copyTargetInput.value) : '';
  if (copySourceInput && source) copySourceInput.value = source;
  if (copyTargetInput && target) copyTargetInput.value = target;
  return { source, target };
}

function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

function renderCopyRow(row) {
  const animals = row.animals.length
    ? row.animals.map((a) => escapeHtml(a.name)).join(', ')
    : '\u2014';
  const needs = row.qualifications.map((q) => escapeHtml(q.name));
  if (row.required_background_check_type) {
    needs.push(`Check: ${escapeHtml(row.required_background_check_type)}`);
  }
  const result =
    row.action === 'create'
      ? '<span class="badge badge--open">Create</span>'
      : `<span class="badge badge--neutral">Skip</span><span class="reason">${escapeHtml(
          row.skip_reason || ''
        )}</span>`;
  return `<tr class="${row.action === 'create' ? 'is-create' : 'is-skip'}">
    <td>${escapeHtml(formatShiftWhen(row.start_date, row.end_date))}</td>
    <td>${escapeHtml(row.title || 'Shift')}${
      row.location ? `<span class="reason">${escapeHtml(row.location)}</span>` : ''
    }</td>
    <td>${row.max_volunteers != null ? Number(row.max_volunteers) : '\u2014'}</td>
    <td>${animals}</td>
    <td>${needs.length ? needs.join(', ') : '\u2014'}</td>
    <td>${result}</td>
  </tr>`;
}

function renderCopyPreview(plan) {
  if (!copyPreviewEl) return;
  const { counts } = plan;
  if (!counts.source) {
    copyPreviewEl.innerHTML = `<p class="week-copy-summary">No shifts in the week of ${escapeHtml(
      plan.source_week
    )}. Nothing to copy.</p>`;
    return;
  }
  const summary = `${plural(counts.create, 'shift')} to create in the week of ${escapeHtml(
    plan.target_week
  )}${counts.skip ? `, ${counts.skip} skipped as already there` : ''}.`;
  const confirm = counts.create
    ? `<button type="button" id="copyConfirmButton">Create ${plural(counts.create, 'shift')}</button>`
    : '';
  copyPreviewEl.innerHTML = `
    <p class="week-copy-summary">${summary}</p>
    <div class="table-wrapper">
      <table class="week-copy-table">
        <caption>Copy from ${escapeHtml(plan.source_week)} to ${escapeHtml(plan.target_week)}</caption>
        <thead>
          <tr>
            <th scope="col">New time</th>
            <th scope="col">Shift</th>
            <th scope="col">Spots</th>
            <th scope="col">Animals</th>
            <th scope="col">Requires</th>
            <th scope="col">Result</th>
          </tr>
        </thead>
        <tbody>${plan.rows.map(renderCopyRow).join('')}</tbody>
      </table>
    </div>
    <div class="week-copy-actions">
      ${confirm}
      <button type="button" id="copyCancelButton" class="secondary">Cancel</button>
    </div>
  `;
  document
    .getElementById('copyConfirmButton')
    ?.addEventListener('click', () => confirmCopy(plan.source_week, plan.target_week));
  document.getElementById('copyCancelButton')?.addEventListener('click', () => {
    copyPreviewEl.replaceChildren();
    setCopyMessage();
  });
}

async function previewCopy() {
  const { source, target } = copyWeeks();
  setCopyMessage();
  if (!source || !target) {
    setCopyMessage('error', 'Pick both weeks.');
    return;
  }
  if (copyPreviewEl) copyPreviewEl.innerHTML = '<p>Loading preview\u2026</p>';
  try {
    const res = await apiRequest(
      `/admin/week-sheet/copy-preview?source_week=${encodeURIComponent(
        source
      )}&target_week=${encodeURIComponent(target)}`
    );
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      copyPreviewEl?.replaceChildren();
      setCopyMessage('error', body.error || 'Unable to preview the copy.');
      return;
    }
    renderCopyPreview(body);
  } catch (error) {
    console.error('[WeekSheet] copy preview error:', error);
    copyPreviewEl?.replaceChildren();
    setCopyMessage('error', 'Network error loading the preview.');
  }
}

async function confirmCopy(source, target) {
  const button = document.getElementById('copyConfirmButton');
  if (button) {
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
  }
  try {
    const res = await apiRequest('/admin/week-sheet/copy', {
      method: 'POST',
      body: { source_week: source, target_week: target },
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      setCopyMessage('error', body.error || 'Unable to copy the week.');
      if (button) {
        button.disabled = false;
        button.removeAttribute('aria-busy');
      }
      return;
    }
    copyPreviewEl?.replaceChildren();
    const skipped = body.counts?.skip || 0;
    setCopyMessage(
      'success',
      `Created ${plural(body.counts?.create || 0, 'shift')} in the week of ${target}${
        skipped ? `; skipped ${skipped}` : ''
      }.`
    );
    if (weekStartInput) weekStartInput.value = target;
    await loadSheet();
  } catch (error) {
    console.error('[WeekSheet] copy error:', error);
    setCopyMessage('error', 'Network error copying the week.');
    if (button) {
      button.disabled = false;
      button.removeAttribute('aria-busy');
    }
  }
}

async function init() {
  await requireAuth();
  const user = await checkAuth();
  if (!isStaffOrAdminRole(user)) {
    window.location.href = '/pages/volunteer/dashboard.html';
    return;
  }
  applyRoleVisibility(user);
  const params = new URLSearchParams(window.location.search);
  const fromQuery = params.get('week_start');
  const initialWeek =
    fromQuery && /^\d{4}-\d{2}-\d{2}$/.test(fromQuery)
      ? mondayOf(fromQuery)
      : todayMonday();
  if (weekStartInput) weekStartInput.value = initialWeek;
  updateIcsLink(weekStartInput?.value || initialWeek);
  loadButton?.addEventListener('click', () => loadSheet().catch(() => {}));
  prevWeekButton?.addEventListener('click', () => {
    const base = weekStartInput?.value ? mondayOf(weekStartInput.value) : todayMonday();
    if (weekStartInput) weekStartInput.value = addDaysIso(base, -7);
    loadSheet().catch(() => {});
  });
  thisWeekButton?.addEventListener('click', () => {
    if (weekStartInput) weekStartInput.value = todayMonday();
    loadSheet().catch(() => {});
  });
  nextWeekButton?.addEventListener('click', () => {
    const base = weekStartInput?.value ? mondayOf(weekStartInput.value) : todayMonday();
    if (weekStartInput) weekStartInput.value = addDaysIso(base, 7);
    loadSheet().catch(() => {});
  });
  printButton?.addEventListener('click', () => window.print());
  weekStartInput?.addEventListener('change', () => {
    if (!weekStartInput.value) return;
    weekStartInput.value = mondayOf(weekStartInput.value);
    updateIcsLink(weekStartInput.value);
  });
  logoutButton?.addEventListener('click', () => logout());
  // ?copy=last (from the empty Shifts list): last week into this week, preview shown.
  const copyLast = params.get('copy') === 'last';
  if (copySourceInput) copySourceInput.value = copyLast ? addDaysIso(initialWeek, -7) : initialWeek;
  if (copyTargetInput) copyTargetInput.value = copyLast ? initialWeek : addDaysIso(initialWeek, 7);
  copyForm?.addEventListener('submit', (event) => {
    event.preventDefault();
    previewCopy().catch(() => {});
  });
  await loadSheet();
  if (copyLast) {
    document.getElementById('weekCopySection')?.scrollIntoView?.({ block: 'start' });
    await previewCopy().catch(() => {});
  }
}

document.addEventListener('DOMContentLoaded', () => {
  init().catch((err) => console.error(err));
});
