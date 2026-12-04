import { API_URL, apiRequest } from '../config.js';
import { requireAuth, checkAuth, logout, isStaffOrAdminRole, isAdminRole, applyRoleVisibility } from '../auth.js';
import {
  formatDateOnly,
  formatShiftWhen,
  formatTimeLabel,
  parseShiftDate,
  toIsoDateLocal,
} from '../utils/dateFormat.js';
import { buildTodayViewModel, mondayOfIso } from '../utils/todayModel.js';
import { createStatusBadge } from '../components/statusBadge.js';
import { mountInstallPrompt } from '../components/installPrompt.js';
import {
  checkTypeLabel as vettingCheckTypeLabel,
  currentVettingScheme,
  loadVettingScheme,
} from '../utils/vettingScheme.js';
import { ADD_SHIFT_HREF, NO_SHIFTS_THIS_WEEK, emptyStateHtml } from '../utils/emptyStates.js';

const logoutButton = document.getElementById('logoutButton');
const totalVolunteersEl = document.getElementById('totalVolunteers');
const approvedVolunteersEl = document.getElementById('approvedVolunteers');
const pendingApplicationsEl = document.getElementById('pendingApplications');
const activeOpportunitiesEl = document.getElementById('activeOpportunities');
const hoursThisMonthEl = document.getElementById('hoursThisMonth');
const totalHoursAllTimeEl = document.getElementById('totalHoursAllTime');
const recentApplicationsTable = document.getElementById('recentApplicationsTable');
const recentHoursTable = document.getElementById('recentHoursTable');
const exportVolunteersButton = document.getElementById('exportVolunteersButton');
const exportHoursButton = document.getElementById('exportHoursButton');
const hoursExportStartDate = document.getElementById('hoursExportStartDate');
const hoursExportEndDate = document.getElementById('hoursExportEndDate');

const todayState = {
  weekSheet: null,
  weekSheetFailed: false,
  thisWeek: null,
  stats: null,
  pendingHours: [],
};

function formatNumber(num) {
  if (num === null || num === undefined) return '-';
  return Number(num).toLocaleString();
}

function formatLongDate(isoDate) {
  const d = new Date(`${isoDate}T12:00:00`);
  if (Number.isNaN(d.getTime())) return isoDate;
  return d.toLocaleDateString('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

function formatWeekdayShort(isoDate) {
  const d = new Date(`${isoDate}T12:00:00`);
  if (Number.isNaN(d.getTime())) return isoDate;
  return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric' });
}

function formatShiftTimeOnly(startValue, endValue) {
  const start = parseShiftDate(startValue);
  if (!start) return 'Time TBA';
  const end = parseShiftDate(endValue);
  const startLabel = formatTimeLabel(start);
  if (!end) return startLabel;
  return `${startLabel} - ${formatTimeLabel(end)}`;
}

function plural(n, singular, pluralWord = `${singular}s`) {
  return `${n} ${n === 1 ? singular : pluralWord}`;
}

function createCoverBadge(cover) {
  const badge = document.createElement('span');
  badge.className = `cover-badge cover-badge--${cover.level || 'uncapped_empty'}`;

  const count = document.createElement('span');
  count.className = 'cover-badge-count';
  count.textContent = cover.coverNumber;

  const label = document.createElement('span');
  label.className = 'cover-badge-label';
  label.textContent = cover.levelLabel;

  badge.append(count, label);
  return badge;
}

function createUrgentTag() {
  const tag = document.createElement('span');
  tag.className = 'cover-urgent-tag';
  tag.textContent = 'Urgent';
  return tag;
}

function renderTodayGlance(vm) {
  const onValue = document.getElementById('todayOnValue');
  const onNote = document.getElementById('todayOnNote');
  const coverValue = document.getElementById('todayCoverValue');
  const coverNote = document.getElementById('todayCoverNote');
  const coverCell = document.getElementById('todayCoverCell');
  const shortValue = document.getElementById('todayShortValue');
  const shortNote = document.getElementById('todayShortNote');
  const shortCell = document.getElementById('todayShortCell');
  const urgentValue = document.getElementById('todayUrgentValue');
  const urgentNote = document.getElementById('todayUrgentNote');
  const urgentCell = document.getElementById('todayUrgentCell');

  const totals = vm.todayTotals;
  if (onValue) {
    onValue.textContent = String(totals.volunteerCount);
  }
  if (onNote) {
    if (totals.shiftCount === 0) {
      onNote.textContent = 'No shifts today';
    } else if (totals.checkedInCount > 0) {
      onNote.textContent = `${plural(totals.shiftCount, 'shift')} · ${totals.checkedInCount} checked in`;
    } else {
      onNote.textContent = `across ${plural(totals.shiftCount, 'shift')}`;
    }
  }

  if (coverValue) {
    coverValue.textContent = totals.coverNumber;
  }
  if (coverNote) {
    if (totals.shiftCount === 0) {
      coverNote.textContent = 'Nothing scheduled';
    } else if (totals.cappedShifts === 0) {
      coverNote.textContent = 'No place cap set';
    } else if (totals.open === 0) {
      coverNote.textContent = 'Full cover today';
    } else {
      coverNote.textContent = `${plural(totals.open, 'place')} open today`;
    }
  }
  if (coverCell) {
    coverCell.classList.toggle('is-attention', totals.shortCount > 0);
  }

  const shortCount = vm.shortShifts.length;
  if (shortValue) {
    shortValue.textContent = String(shortCount);
  }
  if (shortNote) {
    if (shortCount === 0) {
      shortNote.textContent =
        vm.partialShiftsCount > 0
          ? `${plural(vm.partialShiftsCount, 'partly filled shift')}`
          : 'All shifts covered';
    } else {
      const todayShort = vm.shortShifts.filter((s) => s.isToday).length;
      shortNote.textContent =
        todayShort > 0
          ? `${todayShort} today · ${shortCount} this week`
          : 'This week (under 50%)';
    }
  }
  if (shortCell) {
    shortCell.classList.toggle('is-attention', shortCount > 0);
  }

  const urgentCount = vm.urgentItems.length;
  if (urgentValue) {
    urgentValue.textContent = String(urgentCount);
  }
  if (urgentNote) {
    urgentNote.textContent =
      urgentCount === 0 ? 'All clear' : 'Needs attention now';
  }
  if (urgentCell) {
    urgentCell.classList.toggle('is-urgent', urgentCount > 0);
  }
}

function renderTodayRoster(vm) {
  const body = document.getElementById('todayRosterBody');
  const summary = document.getElementById('todayRosterSummary');
  const daySheetLink = document.getElementById('todayDaySheetLink');
  if (!body) return;

  if (daySheetLink && vm.today) {
    daySheetLink.href = `/pages/admin/day-sheet.html?date=${encodeURIComponent(vm.today)}`;
  }

  if (todayState.weekSheetFailed && !todayState.weekSheet) {
    if (summary) summary.textContent = 'Could not load today\'s rota.';
    body.replaceChildren();
    const err = document.createElement('p');
    err.className = 'today-empty';
    err.textContent = 'Could not load today\'s rota. Try refreshing or open the day sheet.';
    body.appendChild(err);
    return;
  }

  const shifts = vm.todayShifts;
  const totals = vm.todayTotals;
  if (summary) {
    if (!shifts.length) {
      summary.textContent = 'No shifts scheduled for today.';
    } else {
      summary.textContent = `${plural(shifts.length, 'shift')} · ${totals.coverNumber} places filled`;
    }
  }

  body.replaceChildren();
  if (!shifts.length) {
    body.innerHTML = emptyStateHtml({
      title: 'No shifts today. Add a shift, or check this week below.',
      actions: [{ label: 'Add a shift', href: ADD_SHIFT_HREF }],
    });
    return;
  }

  const list = document.createElement('ul');
  list.className = 'today-shift-list';

  shifts.forEach((shift) => {
    const li = document.createElement('li');
    li.className = `today-shift-row is-${shift.cover.level}`;

    const head = document.createElement('div');
    head.className = 'today-shift-head';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'today-shift-title-wrap';

    const titleLink = document.createElement('a');
    titleLink.className = 'today-shift-title';
    titleLink.href = shift.href;
    titleLink.textContent = shift.title;
    titleWrap.appendChild(titleLink);

    const meta = document.createElement('p');
    meta.className = 'today-shift-meta';
    const metaParts = [formatShiftTimeOnly(shift.start_date, shift.end_date)];
    if (shift.location) metaParts.push(shift.location);
    if (shift.check_in_code) metaParts.push(`Code ${shift.check_in_code}`);
    if (shift.waitlist_count > 0) {
      metaParts.push(`${shift.waitlist_count} waitlisted`);
    }
    meta.textContent = metaParts.join(' · ');
    titleWrap.appendChild(meta);

    const badges = document.createElement('div');
    badges.className = 'today-shift-badges';
    if (shift.is_urgent) badges.appendChild(createUrgentTag());
    badges.appendChild(createCoverBadge(shift.cover));

    head.append(titleWrap, badges);
    li.appendChild(head);

    if (shift.volunteers.length) {
      const volList = document.createElement('ul');
      volList.className = 'today-volunteer-list';
      volList.setAttribute('aria-label', `Volunteers on ${shift.title}`);
      shift.volunteers.forEach((v) => {
        const vItem = document.createElement('li');
        vItem.className = `today-volunteer-chip is-${v.check_in_status}`;
        const vLink = document.createElement('a');
        vLink.href = v.href;
        vLink.textContent = v.name;
        const vStatus = document.createElement('span');
        vStatus.className = 'today-volunteer-status';
        vStatus.textContent = v.statusLabel;
        vItem.append(vLink, vStatus);
        volList.appendChild(vItem);
      });
      li.appendChild(volList);
    } else {
      const none = document.createElement('p');
      none.className = 'today-shift-empty-volunteers';
      none.textContent = 'No volunteers booked yet.';
      li.appendChild(none);
    }

    if (shift.animals.length) {
      const animalsNote = document.createElement('p');
      animalsNote.className = 'today-shift-animals';
      const names = shift.animals.map((a) => a.name).filter(Boolean).join(', ');
      if (names) {
        animalsNote.textContent = `Animals: ${names}`;
        li.appendChild(animalsNote);
      }
    }

    list.appendChild(li);
  });

  body.appendChild(list);
}

function renderTodayUrgent(vm) {
  const body = document.getElementById('todayUrgentBody');
  const summary = document.getElementById('todayUrgentSummary');
  if (!body) return;

  const items = vm.urgentItems;
  if (summary) {
    summary.textContent =
      items.length === 0
        ? 'Nothing urgent waiting on you.'
        : `${plural(items.length, 'item')} need attention.`;
  }

  body.replaceChildren();
  if (!items.length) {
    const empty = document.createElement('p');
    empty.className = 'today-empty';
    empty.textContent = 'Nothing urgent right now.';
    body.appendChild(empty);
    return;
  }

  const list = document.createElement('ul');
  list.className = 'action-list today-action-list';

  items.forEach((item) => {
    const li = document.createElement('li');
    const link = document.createElement('a');
    link.href = item.href || vm.weekSheetHref;

    const copy = document.createElement('span');
    copy.className = 'today-action-copy';

    const topRow = document.createElement('span');
    topRow.className = 'today-action-top';
    const title = document.createElement('strong');
    title.textContent = item.title;
    topRow.appendChild(title);

    if (item.kind === 'shift' && item.cover) {
      const inlineBadges = document.createElement('span');
      inlineBadges.className = 'today-inline-badges';
      if (item.is_urgent) inlineBadges.appendChild(createUrgentTag());
      inlineBadges.appendChild(createCoverBadge(item.cover));
      topRow.appendChild(inlineBadges);
    }

    const detail = document.createElement('span');
    detail.className = 'this-week-detail';
    if (item.kind === 'shift' && item.cover) {
      const parts = [formatShiftWhen(item.start_date, item.end_date)];
      if (item.cover.open != null && item.cover.open > 0) {
        parts.push(`${plural(item.cover.open, 'place')} needed`);
      }
      detail.textContent = parts.join(' · ');
    } else {
      detail.textContent = item.detail || '';
    }

    copy.append(topRow, detail);

    const arrow = document.createElement('span');
    arrow.className = 'choice-arrow';
    arrow.setAttribute('aria-hidden', 'true');
    arrow.textContent = '→';

    link.append(copy, arrow);
    li.appendChild(link);
    list.appendChild(li);
  });

  body.appendChild(list);
}

function renderTodayShort(vm) {
  const body = document.getElementById('todayShortBody');
  const summary = document.getElementById('todayShortSummary');
  const weekLink = document.getElementById('todayShortWeekLink');
  if (!body) return;

  if (weekLink && vm.weekSheetHref) {
    weekLink.href = vm.weekSheetHref;
  }

  if (todayState.weekSheetFailed && !todayState.weekSheet) {
    if (summary) summary.textContent = 'Could not load shift cover.';
    body.replaceChildren();
    const err = document.createElement('p');
    err.className = 'today-empty';
    err.textContent = 'Open the week sheet to check shift cover.';
    body.appendChild(err);
    return;
  }

  const shifts = vm.shortShifts;
  if (summary) {
    if (!shifts.length) {
      summary.textContent = 'No unfilled or short shifts left this week.';
    } else {
      summary.textContent = `${plural(shifts.length, 'shift')} under half cover from today to Sunday.`;
    }
  }

  body.replaceChildren();
  if (!shifts.length) {
    const empty = document.createElement('p');
    empty.className = 'today-empty';
    empty.textContent =
      vm.partialShiftsCount > 0
        ? `No shifts are short or unfilled. ${plural(vm.partialShiftsCount, 'partly filled shift')} still have open places on the week sheet.`
        : 'Every upcoming shift this week is covered.';
    body.appendChild(empty);
    return;
  }

  const list = document.createElement('ul');
  list.className = 'action-list today-action-list';

  shifts.forEach((shift) => {
    const li = document.createElement('li');
    const link = document.createElement('a');
    link.href = shift.href;

    const copy = document.createElement('span');
    copy.className = 'today-action-copy';

    const topRow = document.createElement('span');
    topRow.className = 'today-action-top';
    const title = document.createElement('strong');
    title.textContent = shift.title;
    const inlineBadges = document.createElement('span');
    inlineBadges.className = 'today-inline-badges';
    if (shift.is_urgent) inlineBadges.appendChild(createUrgentTag());
    inlineBadges.appendChild(createCoverBadge(shift.cover));
    topRow.append(title, inlineBadges);

    const detail = document.createElement('span');
    detail.className = 'this-week-detail';
    const parts = [formatShiftWhen(shift.start_date, shift.end_date)];
    if (shift.cover.open != null && shift.cover.open > 0) {
      parts.push(`${plural(shift.cover.open, 'place')} needed`);
    }
    detail.textContent = parts.join(' · ');

    copy.append(topRow, detail);

    const arrow = document.createElement('span');
    arrow.className = 'choice-arrow';
    arrow.setAttribute('aria-hidden', 'true');
    arrow.textContent = '→';

    link.append(copy, arrow);
    li.appendChild(link);
    list.appendChild(li);
  });

  body.appendChild(list);

  if (vm.partialShiftsCount > 0) {
    const note = document.createElement('p');
    note.className = 'today-partial-note';
    note.textContent = `Plus ${plural(vm.partialShiftsCount, 'partly filled shift')} with open places. `;
    const moreLink = document.createElement('a');
    moreLink.href = vm.weekSheetHref;
    moreLink.textContent = 'See full week sheet';
    note.appendChild(moreLink);
    body.appendChild(note);
  }
}

function renderTodayHeatmap(vm) {
  const body = document.getElementById('todayHeatmapBody');
  const summary = document.getElementById('todayHeatmapSummary');
  const weekLink = document.getElementById('todayHeatmapWeekLink');
  const nextWeekLink = document.getElementById('todayHeatmapNextWeekLink');
  if (!body) return;

  if (weekLink && vm.weekSheetHref) weekLink.href = vm.weekSheetHref;
  if (nextWeekLink && vm.nextWeekSheetHref) nextWeekLink.href = vm.nextWeekSheetHref;

  if (!vm.heatDays.length) {
    if (summary) {
      summary.textContent = todayState.weekSheetFailed
        ? 'Could not load week cover.'
        : 'No shifts scheduled this week.';
    }
    body.innerHTML = todayState.weekSheetFailed
      ? emptyStateHtml({
          title: 'Week cover did not load. Open the week sheet to see it.',
          actions: [{ label: 'Open the week sheet', href: '/pages/admin/week-sheet.html' }],
        })
      : emptyStateHtml(NO_SHIFTS_THIS_WEEK);
    return;
  }

  if (summary) {
    const week = vm.weekCoverage || {};
    const range =
      vm.weekStart && vm.weekEnd
        ? `${formatDateOnly(vm.weekStart)} to ${formatDateOnly(vm.weekEnd)}`
        : 'This week';
    const totalsText =
      week.capped_shifts > 0
        ? `${week.level_label || 'Cover'}: ${week.filled} / ${week.capacity} places filled (${week.open} open)`
        : `${week.shift_count || 0} shifts`;
    summary.textContent = `${range} · ${totalsText}`;
  }

  const table = document.createElement('table');
  table.className = 'coverage-heat-table today-heatmap-table';

  const caption = document.createElement('caption');
  caption.className = 'visually-hidden';
  caption.textContent = 'Fill level for each day of the week';
  table.appendChild(caption);

  const thead = document.createElement('thead');
  const tr = document.createElement('tr');

  vm.heatDays.forEach((day) => {
    const cover = day.rotaCover || null;
    const th = document.createElement('th');
    th.scope = 'col';
    const toneClass = cover ? ` is-cover-${cover.tone}` : '';
    th.className = `coverage-heat-cell is-${day.level || 'none'}${toneClass}${day.isToday ? ' is-today' : ''}`;
    if (cover) {
      th.dataset.coverState = cover.state;
      th.dataset.coverTone = cover.tone;
    }

    const link = document.createElement('a');
    link.className = 'today-heat-link';
    link.href = day.href;

    const dayLabel = document.createElement('span');
    dayLabel.className = 'coverage-heat-day';
    dayLabel.textContent = day.isToday
      ? `${formatWeekdayShort(day.date)} · Today`
      : formatWeekdayShort(day.date);

    const levelLabel = document.createElement('span');
    levelLabel.className = 'coverage-heat-level';
    levelLabel.textContent = cover ? cover.label : day.level_label || 'Cover';

    const counts = document.createElement('span');
    counts.className = 'coverage-heat-counts';
    counts.textContent =
      cover && cover.shiftCount > 0
        ? `${cover.neededText} · ${day.coverNumber}`
        : day.coverNumber;

    link.append(dayLabel, levelLabel, counts);
    th.appendChild(link);
    tr.appendChild(th);
  });

  thead.appendChild(tr);
  table.appendChild(thead);
  body.replaceChildren(table);
}

function renderTodayScreen() {
  const todayIso = toIsoDateLocal();
  const dateLine = document.getElementById('todayDateLine');
  if (dateLine) {
    dateLine.textContent = formatLongDate(todayIso);
  }

  const vm = buildTodayViewModel({
    weekSheet: todayState.weekSheet,
    thisWeek: todayState.thisWeek,
    stats: todayState.stats,
    pendingHours: todayState.pendingHours,
    todayIso,
  });

  renderTodayGlance(vm);
  renderTodayRoster(vm);
  renderTodayUrgent(vm);
  renderTodayShort(vm);
  renderTodayHeatmap(vm);
}

async function loadWeekRota() {
  const todayIso = toIsoDateLocal();
  const weekStart = mondayOfIso(todayIso);
  try {
    const res = await apiRequest(
      `/admin/week-sheet?week_start=${encodeURIComponent(weekStart)}`,
      { method: 'GET' }
    );
    if (!res.ok) {
      todayState.weekSheet = null;
      todayState.weekSheetFailed = true;
      return;
    }
    todayState.weekSheet = await res.json();
    todayState.weekSheetFailed = false;
  } catch (error) {
    console.error('[Today] loadWeekRota error:', error);
    todayState.weekSheet = null;
    todayState.weekSheetFailed = true;
  }
}

async function loadStats() {
  try {
    const res = await apiRequest('/admin/stats', { method: 'GET' });
    if (!res.ok) {
      console.error('[Dashboard] Failed to load stats');
      return;
    }

    const stats = await res.json();
    todayState.stats = stats;

    if (totalVolunteersEl) {
      totalVolunteersEl.textContent = formatNumber(stats.totalVolunteers);
    }
    if (approvedVolunteersEl) {
      approvedVolunteersEl.textContent = formatNumber(stats.totalApprovedVolunteers);
    }
    if (pendingApplicationsEl) {
      pendingApplicationsEl.textContent = formatNumber(stats.pendingApplications);
    }
    if (activeOpportunitiesEl) {
      activeOpportunitiesEl.textContent = formatNumber(stats.activeOpportunities);
    }
    if (hoursThisMonthEl) {
      hoursThisMonthEl.textContent = formatNumber(stats.totalHoursThisMonth);
    }
    if (totalHoursAllTimeEl) {
      totalHoursAllTimeEl.textContent = formatNumber(stats.totalHoursAllTime);
    }
  } catch (error) {
    console.error('[Dashboard] loadStats error:', error);
  }
}

async function loadRecentApplications() {
  if (!recentApplicationsTable) return;

  try {
    const res = await apiRequest('/applications?limit=5', { method: 'GET' });
    if (!res.ok) {
      recentApplicationsTable.innerHTML = '<tr><td colspan="4">Failed to load applications</td></tr>';
      return;
    }

    const applications = await res.json();
    const recent = applications.slice(0, 5);

    if (!recent.length) {
      recentApplicationsTable.innerHTML = `<tr><td colspan="4">${emptyStateHtml({ title: 'No applications yet. See your shifts, where volunteers can apply.', actions: [{ label: 'See your shifts', href: '/pages/admin/opportunities.html' }] })}</td></tr>`;
      return;
    }

    recentApplicationsTable.innerHTML = '';

    recent.forEach((app) => {
      const tr = document.createElement('tr');

      const volunteerTd = document.createElement('td');
      const fullName = `${app.first_name || ''} ${app.last_name || ''}`.trim() || app.email || 'N/A';
      volunteerTd.textContent = fullName;

      const opportunityTd = document.createElement('td');
      opportunityTd.textContent = app.opportunity_title || 'N/A';

      const dateTd = document.createElement('td');
      dateTd.textContent = formatDateOnly(app.created_at) || 'N/A';

      const statusTd = document.createElement('td');
      statusTd.appendChild(createStatusBadge(app.status));

      tr.appendChild(volunteerTd);
      tr.appendChild(opportunityTd);
      tr.appendChild(dateTd);
      tr.appendChild(statusTd);

      recentApplicationsTable.appendChild(tr);
    });
  } catch (error) {
    console.error('[Dashboard] loadRecentApplications error:', error);
    recentApplicationsTable.innerHTML = '<tr><td colspan="4">Error loading applications</td></tr>';
  }
}

async function loadRecentHours() {
  if (!recentHoursTable) return;

  try {
    const res = await apiRequest('/hours/pending?limit=5', { method: 'GET' });
    if (!res.ok) {
      todayState.pendingHours = [];
      recentHoursTable.innerHTML = '<tr><td colspan="4">Failed to load hours</td></tr>';
      return;
    }

    const hours = await res.json();
    todayState.pendingHours = Array.isArray(hours) ? hours : [];
    const recent = todayState.pendingHours.slice(-5).reverse();

    if (!recent.length) {
      recentHoursTable.innerHTML = `<tr><td colspan="4">${emptyStateHtml({ title: 'No hours waiting. See hours by team while you wait for volunteers to check out.', actions: [{ label: 'See hours by team', href: '/pages/admin/hours-report.html' }] })}</td></tr>`;
      return;
    }

    recentHoursTable.innerHTML = '';

    recent.forEach((entry) => {
      const tr = document.createElement('tr');

      const volunteerTd = document.createElement('td');
      const fullName = `${entry.first_name || ''} ${entry.last_name || ''}`.trim() || entry.email || 'N/A';
      volunteerTd.textContent = fullName;

      const opportunityTd = document.createElement('td');
      opportunityTd.textContent = entry.opportunity_title || 'N/A';

      const dateTd = document.createElement('td');
      dateTd.textContent = formatDateOnly(entry.date || entry.created_at) || 'N/A';

      const hoursTd = document.createElement('td');
      hoursTd.textContent = entry.hours || 0;

      tr.appendChild(volunteerTd);
      tr.appendChild(opportunityTd);
      tr.appendChild(dateTd);
      tr.appendChild(hoursTd);

      recentHoursTable.appendChild(tr);
    });
  } catch (error) {
    console.error('[Dashboard] loadRecentHours error:', error);
    todayState.pendingHours = [];
    recentHoursTable.innerHTML = '<tr><td colspan="4">Error loading hours</td></tr>';
  }
}

// Scheme name follows the shelter's location: AccessNI, DBS, or both (SL-NEXT-20).
function checkTypeLabel(value) {
  return vettingCheckTypeLabel(value, currentVettingScheme());
}

const THIS_WEEK_GROUPS = [
  {
    key: 'unfilled',
    title: 'Unfilled shifts',
    empty: 'Every shift this week has at least one place filled.',
  },
  {
    key: 'short_staffed',
    title: 'Short-staffed shifts',
    empty: 'No partly filled shifts need more volunteers this week.',
  },
  {
    key: 'pending_bookings',
    title: 'Pending bookings',
    empty: 'No bookings for this week are waiting on approval.',
  },
  {
    key: 'training_expiring',
    title: 'Training expiring soon',
    empty: 'No volunteer training expires in the next 30 days.',
  },
  {
    key: 'waitlist_offers',
    title: 'Waitlist offers outstanding',
    empty: 'No timed waitlist offers are open for this week.',
  },
];

function appendThisWeekItem(list, item) {
  const li = document.createElement('li');
  const link = document.createElement('a');
  link.href = item.href || '/pages/admin/week-sheet.html';

  const copy = document.createElement('span');
  const title = document.createElement('strong');
  title.textContent = item.title || 'Action';
  const detail = document.createElement('span');
  detail.className = 'this-week-detail';
  detail.textContent = item.detail || '';
  copy.appendChild(title);
  copy.appendChild(detail);

  const arrow = document.createElement('span');
  arrow.className = 'choice-arrow';
  arrow.setAttribute('aria-hidden', 'true');
  arrow.textContent = '→';

  link.appendChild(copy);
  link.appendChild(arrow);
  li.appendChild(link);
  list.appendChild(li);
}

function renderThisWeek(summary) {
  const body = document.getElementById('thisWeekBody');
  const lede = document.getElementById('thisWeekSummary');
  if (!body) return;

  if (!summary) {
    body.replaceChildren();
    const message = document.createElement('p');
    message.textContent = 'Could not load this week\'s actions.';
    body.appendChild(message);
    if (lede) lede.textContent = 'Could not load this week.';
    return;
  }

  const counts = summary.counts || {};
  const total =
    (counts.unfilled || 0) +
    (counts.short_staffed || 0) +
    (counts.pending_bookings || 0) +
    (counts.training_expiring || 0) +
    (counts.waitlist_offers || 0);

  if (lede) {
    const range =
      summary.week_start && summary.week_end
        ? `${formatDateOnly(summary.week_start)} to ${formatDateOnly(summary.week_end)}`
        : 'This week';
    lede.textContent =
      total === 0
        ? `${range}. Nothing needs action right now.`
        : `${range}. ${total} item${total === 1 ? '' : 's'} need attention.`;
  }

  body.replaceChildren();
  THIS_WEEK_GROUPS.forEach((group) => {
    const items = Array.isArray(summary[group.key]) ? summary[group.key] : [];
    const section = document.createElement('section');
    section.className = 'this-week-group';
    section.setAttribute('aria-labelledby', `thisWeek-${group.key}`);

    const heading = document.createElement('h3');
    heading.id = `thisWeek-${group.key}`;
    heading.textContent = group.title;
    section.appendChild(heading);

    if (!items.length) {
      const empty = document.createElement('p');
      empty.className = 'this-week-empty';
      empty.textContent = group.empty;
      section.appendChild(empty);
    } else {
      const list = document.createElement('ul');
      list.className = 'action-list';
      items.forEach((item) => appendThisWeekItem(list, item));
      section.appendChild(list);
    }
    body.appendChild(section);
  });
}

async function loadThisWeek() {
  const body = document.getElementById('thisWeekBody');
  try {
    const res = await apiRequest('/admin/this-week', { method: 'GET' });
    if (!res.ok) {
      todayState.thisWeek = null;
      renderThisWeek(null);
      return;
    }
    const summary = await res.json();
    todayState.thisWeek = summary;
    renderThisWeek(summary);
  } catch (error) {
    console.error('[Dashboard] loadThisWeek error:', error);
    todayState.thisWeek = null;
    if (body) {
      body.replaceChildren();
      const message = document.createElement('p');
      message.textContent = 'Could not load this week\'s actions.';
      body.appendChild(message);
    }
  }
}

function renderMilestones(summary) {
  const body = document.getElementById('milestonesBody');
  const lede = document.getElementById('milestonesSummary');
  if (!body) return;

  if (!summary) {
    body.replaceChildren();
    const message = document.createElement('p');
    message.textContent = 'Could not load volunteer milestones.';
    body.appendChild(message);
    if (lede) lede.textContent = 'Could not load milestones.';
    return;
  }

  const pending = Array.isArray(summary.pending) ? summary.pending : [];
  if (lede) {
    lede.textContent =
      pending.length === 0
        ? 'No one-year or 50-shift thank-yous waiting to send.'
        : `${pending.length} volunteer${pending.length === 1 ? '' : 's'} reached a milestone you can thank by email.`;
  }

  body.replaceChildren();
  if (!pending.length) {
    const empty = document.createElement('p');
    empty.className = 'this-week-empty';
    empty.textContent = 'Nothing to send right now.';
    body.appendChild(empty);
    return;
  }

  const list = document.createElement('ul');
  list.className = 'action-list';
  pending.forEach((item) => {
    appendThisWeekItem(list, {
      title: item.name || 'Volunteer',
      detail: item.detail || item.label || '',
      href: item.href || '/pages/admin/volunteers.html',
    });
  });
  body.appendChild(list);
}

async function loadMilestones() {
  const body = document.getElementById('milestonesBody');
  try {
    const res = await apiRequest('/admin/milestones', { method: 'GET' });
    if (!res.ok) {
      renderMilestones(null);
      return;
    }
    renderMilestones(await res.json());
  } catch (error) {
    console.error('[Dashboard] loadMilestones error:', error);
    if (body) {
      body.replaceChildren();
      const message = document.createElement('p');
      message.textContent = 'Could not load volunteer milestones.';
      body.appendChild(message);
    }
  }
}

async function loadExpiringChecks() {
  const host = document.getElementById('expiringChecks');
  if (!host) return;
  try {
    const res = await apiRequest('/vetting/admin/expiring', { method: 'GET' });
    if (!res.ok) {
      host.replaceChildren();
      const message = document.createElement('p');
      message.textContent = 'Could not load expiring checks.';
      host.appendChild(message);
      return;
    }
    const rows = await res.json();
    host.replaceChildren();
    if (!Array.isArray(rows) || !rows.length) {
      const message = document.createElement('p');
      message.textContent = 'No clear checks expire in the next 60 days.';
      host.appendChild(message);
      return;
    }
    const list = document.createElement('ul');
    rows.forEach((row) => {
      const item = document.createElement('li');
      const link = document.createElement('a');
      const name = `${row.first_name || ''} ${row.last_name || ''}`.trim() || 'Volunteer';
      link.href = `/pages/admin/volunteers.html?user=${encodeURIComponent(row.user_id)}`;
      link.textContent = name;
      item.appendChild(link);
      const detail = document.createElement('span');
      detail.textContent = ` · ${checkTypeLabel(row.check_type)} · ${row.status || 'clear'} · expires ${formatDateOnly(row.expires_on) || 'unknown'}`;
      item.appendChild(detail);
      list.appendChild(item);
    });
    host.appendChild(list);
  } catch (error) {
    console.error('[Dashboard] loadExpiringChecks error:', error);
  }
}

async function enforceAdmin() {
  const user = await checkAuth();
  if (!isStaffOrAdminRole(user)) {
    window.location.href = '/login.html';
    return null;
  }
  applyRoleVisibility(user);
  return user;
}

function renderSetupChecklist(checklist) {
  const section = document.getElementById('setupChecklistSection');
  const summary = document.getElementById('setupChecklistSummary');
  const list = document.getElementById('setupChecklistList');
  const dismissBtn = document.getElementById('setupChecklistDismiss');
  if (!section || !summary || !list) return;

  if (!checklist || !checklist.visible) {
    section.hidden = true;
    list.replaceChildren();
    return;
  }

  section.hidden = false;
  summary.textContent = checklist.complete
    ? 'Every setup step is done. You can dismiss this list.'
    : `${checklist.doneCount} of ${checklist.total} setup steps done.`;

  if (dismissBtn) {
    dismissBtn.hidden = !checklist.complete;
    dismissBtn.disabled = false;
  }

  list.replaceChildren();
  (checklist.items || []).forEach((item) => {
    const li = document.createElement('li');
    if (item.done) {
      const row = document.createElement('div');
      row.className = 'setup-checklist-done';
      const title = document.createElement('strong');
      title.textContent = item.title;
      const detail = document.createElement('span');
      detail.textContent = ' Done';
      row.appendChild(title);
      row.appendChild(detail);
      li.appendChild(row);
    } else {
      const link = document.createElement('a');
      link.href = item.href;
      const copy = document.createElement('span');
      const title = document.createElement('strong');
      title.textContent = item.title;
      const detail = document.createElement('span');
      detail.className = 'setup-checklist-detail';
      detail.textContent = item.detail;
      copy.appendChild(title);
      copy.appendChild(detail);
      const arrow = document.createElement('span');
      arrow.className = 'choice-arrow';
      arrow.setAttribute('aria-hidden', 'true');
      arrow.textContent = '→';
      link.appendChild(copy);
      link.appendChild(arrow);
      li.appendChild(link);
    }
    list.appendChild(li);
  });
}

async function loadSetupChecklist() {
  const section = document.getElementById('setupChecklistSection');
  try {
    const res = await apiRequest('/admin/setup-checklist', { method: 'GET' });
    if (res.status === 403) {
      if (section) section.hidden = true;
      return;
    }
    if (!res.ok) {
      if (section) {
        section.hidden = false;
        const summary = document.getElementById('setupChecklistSummary');
        if (summary) summary.textContent = 'Could not load setup progress.';
      }
      return;
    }
    renderSetupChecklist(await res.json());
  } catch (error) {
    console.error('[Dashboard] loadSetupChecklist error:', error);
  }
}

async function dismissSetupChecklist() {
  const dismissBtn = document.getElementById('setupChecklistDismiss');
  if (dismissBtn) dismissBtn.disabled = true;
  try {
    const res = await apiRequest('/admin/setup-checklist/dismiss', { method: 'POST', body: {} });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const summary = document.getElementById('setupChecklistSummary');
      if (summary) summary.textContent = body.error || 'Could not dismiss the checklist.';
      if (dismissBtn) dismissBtn.disabled = false;
      return;
    }
    renderSetupChecklist(body);
  } catch (error) {
    console.error('[Dashboard] dismissSetupChecklist error:', error);
    if (dismissBtn) dismissBtn.disabled = false;
  }
}

function attachExportHandlers() {
  if (exportVolunteersButton) {
    exportVolunteersButton.addEventListener('click', (event) => {
      event.preventDefault();
      window.location.href = `${API_URL}/export/volunteers`;
    });
  }

  if (exportHoursButton) {
    exportHoursButton.addEventListener('click', (event) => {
      event.preventDefault();
      const params = new URLSearchParams();
      const start = hoursExportStartDate?.value;
      const end = hoursExportEndDate?.value;
      if (start) params.set('startDate', start);
      if (end) params.set('endDate', end);
      const query = params.toString();
      const url = `${API_URL}/export/hours${query ? `?${query}` : ''}`;
      window.location.href = url;
    });
  }
}

async function init() {
  mountInstallPrompt(document.getElementById('installPrompt'));
  await requireAuth();
  const user = await enforceAdmin();
  if (!user) return;
  await loadVettingScheme();

  if (logoutButton) {
    logoutButton.addEventListener('click', (event) => {
      event.preventDefault();
      logout();
    });
  }

  attachExportHandlers();

  const dismissBtn = document.getElementById('setupChecklistDismiss');
  dismissBtn?.addEventListener('click', (event) => {
    event.preventDefault();
    dismissSetupChecklist();
  });

  const loads = [
    loadWeekRota(),
    loadThisWeek(),
    loadMilestones(),
    loadStats(),
    loadRecentApplications(),
    loadRecentHours(),
    loadExpiringChecks(),
  ];
  if (isAdminRole(user)) {
    loads.push(loadSetupChecklist());
  }
  await Promise.all(loads);
  renderTodayScreen();

  setInterval(async () => {
    await loadStats();
    renderTodayScreen();
  }, 60000);
}

document.addEventListener('DOMContentLoaded', init);
