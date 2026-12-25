import { apiRequest } from '../config.js';
import { requireAuth, logout } from '../auth.js';
import { showOpportunityModal, hideOpportunityModal } from '../components/opportunityModal.js';
import { formatShiftWhen, upcomingFirst } from '../utils/dateFormat.js';
import { groupShiftsByPeriod } from '../utils/groupShifts.js';
import { renderClosedDaysList } from '../utils/closures.js';
import {
  getMissingSkills,
  skillIneligibilityReason,
  partitionBySkillEligibility,
} from '../utils/shiftSkills.js';
import { requestWithOverlapCheck } from '../utils/shiftOverlap.js';

const shiftsContainer = document.getElementById('shifts-container');
const coverShiftsSection = document.getElementById('coverShiftsSection');
const coverShiftsContainer = document.getElementById('cover-shifts-container');
const shiftsStatus = document.getElementById('shiftsStatus');
const emptyState = document.getElementById('emptyState');
const emptyStateClearButton = document.getElementById('emptyStateClearButton');
const emptyStateHomeLink = document.getElementById('emptyStateHomeLink');

// No shifts at all: the next step is My shifts, not clearing filters.
function setEmptyNoShifts(noShifts) {
  if (emptyStateClearButton) emptyStateClearButton.hidden = noShifts;
  if (emptyStateHomeLink) emptyStateHomeLink.hidden = !noShifts;
}
const searchInput = document.getElementById('filter_search');
const fromInput = document.getElementById('filter_from');
const toInput = document.getElementById('filter_to');
const hoursSelect = document.getElementById('filter_hours');
const tagSelect = document.getElementById('filter_tag');
const showIneligibleInput = document.getElementById('filter_show_ineligible');
const clearFiltersWrap = document.getElementById('clearFiltersWrap');
const clearFiltersButton = document.getElementById('clearFiltersButton');
const logoutButton = document.getElementById('logoutButton');
const closedDaysEl = document.getElementById('closedDays');

let allOpportunities = [];
let coverSwaps = [];
let myApplications = [];
let myQualifications = [];
let profileApproved = true;
let searchDebounceTimer = null;
const DEBOUNCE_MS = 400;

function asOpportunityList(data) {
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.opportunities)) return data.opportunities;
  if (Array.isArray(data?.data)) return data.data;
  return [];
}

function getMissingQualifications(opportunity) {
  return getMissingSkills(opportunity.required_qualifications || [], myQualifications);
}

function isOpportunityFull(opportunity) {
  if (opportunity.status === 'closed') return true;
  const maxVolunteers = Number(opportunity.max_volunteers ?? opportunity.maxVolunteers);
  const spotsFilled = Number(opportunity.spots_filled ?? opportunity.spotsFilled ?? 0);
  if (!Number.isFinite(maxVolunteers) || maxVolunteers <= 0) return false;
  return spotsFilled >= maxVolunteers;
}


const URL_KEYS = {
  q: 'q',
  from: 'from',
  to: 'to',
  hours: 'hours',
  tag: 'tag',
  showIneligible: 'show_ineligible',
};

function getFiltersFromUrl() {
  const params = new URLSearchParams(window.location.search);
  return {
    q: params.get(URL_KEYS.q) || '',
    from: params.get(URL_KEYS.from) || '',
    to: params.get(URL_KEYS.to) || '',
    hours: params.get(URL_KEYS.hours) || '',
    tag: params.get(URL_KEYS.tag) || '',
    showIneligible: params.get(URL_KEYS.showIneligible) === '1',
  };
}

function applyFiltersToUrl(filters) {
  const params = new URLSearchParams();
  if (filters.q) params.set(URL_KEYS.q, filters.q);
  if (filters.from) params.set(URL_KEYS.from, filters.from);
  if (filters.to) params.set(URL_KEYS.to, filters.to);
  if (filters.hours) params.set(URL_KEYS.hours, filters.hours);
  if (filters.tag) params.set(URL_KEYS.tag, filters.tag);
  if (filters.showIneligible) params.set(URL_KEYS.showIneligible, '1');
  const query = params.toString();
  const newUrl = query ? `${window.location.pathname}?${query}` : window.location.pathname;
  window.history.replaceState({ filters }, '', newUrl);
}

function getFiltersFromForm() {
  return {
    q: (searchInput?.value || '').trim(),
    from: fromInput?.value || '',
    to: toInput?.value || '',
    hours: hoursSelect?.value || '',
    tag: tagSelect?.value || '',
    showIneligible: Boolean(showIneligibleInput?.checked),
  };
}

function setFormFromFilters(filters) {
  if (searchInput) searchInput.value = filters.q || '';
  if (fromInput) fromInput.value = filters.from || '';
  if (toInput) toInput.value = filters.to || '';
  if (hoursSelect) hoursSelect.value = filters.hours || '';
  if (tagSelect) tagSelect.value = filters.tag || '';
  if (showIneligibleInput) showIneligibleInput.checked = Boolean(filters.showIneligible);
}

function hasActiveFilters(filters) {
  return !!(
    filters.q ||
    filters.from ||
    filters.to ||
    filters.hours ||
    filters.tag ||
    filters.showIneligible
  );
}

function getHoursValue(opportunity) {
  const h = opportunity.hours_per_week ?? opportunity.hoursPerWeek;
  if (h == null || h === '') return null;
  const n = Number(h);
  return Number.isFinite(n) ? n : null;
}

function matchesHoursFilter(opportunity, hoursFilter) {
  if (!hoursFilter) return true;
  const h = getHoursValue(opportunity);
  if (h == null) return true;
  if (hoursFilter === 'under5') return h < 5;
  if (hoursFilter === '5to15') return h >= 5 && h < 15;
  if (hoursFilter === '15plus') return h >= 15;
  return true;
}

function matchesTextSearch(opportunity, query) {
  if (!query) return true;
  const q = query.toLowerCase();
  const title = (opportunity.title || '').toLowerCase();
  const desc = (opportunity.description || '').toLowerCase();
  const loc = (opportunity.location || '').toLowerCase();
  return title.includes(q) || desc.includes(q) || loc.includes(q);
}

function matchesDateRange(opportunity, from, to) {
  const oppStart = opportunity.start_date || opportunity.start;
  const oppEnd = opportunity.end_date || opportunity.end || oppStart;
  if (!oppStart) return true;
  const startDate = new Date(oppStart);
  const endDate = oppEnd ? new Date(oppEnd) : startDate;

  if (from) {
    const fromDate = new Date(from);
    if (endDate < fromDate) return false;
  }
  if (to) {
    const toDate = new Date(to);
    if (startDate > toDate) return false;
  }
  return true;
}

function matchesTagFilter(opportunity, tagFilter) {
  if (!tagFilter) return true;
  const tags = opportunity.tags || [];
  const key = String(tagFilter).toLowerCase();
  return tags.some(
    (t) => String(t.id) === String(tagFilter) || String(t.name || '').toLowerCase() === key
  );
}

function filterOpportunities(opportunities, filters) {
  return opportunities.filter((opp) => {
    if (!matchesTextSearch(opp, filters.q)) return false;
    if (!matchesDateRange(opp, filters.from, filters.to)) return false;
    if (!matchesHoursFilter(opp, filters.hours)) return false;
    if (!matchesTagFilter(opp, filters.tag)) return false;
    return true;
  });
}

function openOpportunityModal(opportunity) {
  const id = opportunity.id ?? opportunity.opportunity_id;
  const hasApplied = myApplications.some(
    (a) => String(a.opportunity_id ?? a.opportunityId) === String(id)
  );
  const isFull = isOpportunityFull(opportunity);
  const missingQuals = getMissingQualifications(opportunity);

  showOpportunityModal(opportunity, {
    hasApplied,
    isFull,
    profileApproved,
    spotsFilled: opportunity.spots_filled ?? opportunity.spotsFilled,
    spotsTotal: opportunity.max_volunteers ?? opportunity.maxVolunteers,
    missingQualifications: missingQuals,
    onApply: missingQuals.length ? null : handleApplyFromModal,
  });
}

async function handleApplyFromModal(opportunity, id, options = {}) {
  const waitlist = Boolean(options.waitlist);
  const confirmed = window.confirm(
    waitlist ? 'Join the waitlist for this shift?' : 'Apply for this shift?'
  );
  if (!confirmed) return;

  try {
    const res = await requestWithOverlapCheck('/applications', {
      method: 'POST',
      body: { opportunityId: id },
    });
    if (!res) return;

    if (res.status === 201) {
      const body = await res.json().catch(() => ({}));
      myApplications.push({
        opportunity_id: id,
        status: body.status || (waitlist ? 'waitlisted' : 'pending'),
      });
      hideOpportunityModal();
      applyFiltersAndRender();
      return;
    }

    if (res.status === 403) {
      const err = await res.json().catch(() => ({}));
      alert(err?.error || 'You cannot apply for this shift.');
      return;
    }

    if (res.status === 409) {
      myApplications.push({ opportunity_id: id, status: 'pending' });
      hideOpportunityModal();
      applyFiltersAndRender();
      return;
    }

    const err = await res.json().catch(() => ({}));
    alert(err?.error || 'Unable to apply for this shift. Please try again.');
  } catch (error) {
    console.error('[Volunteer] apply error:', error);
    alert('Network error while submitting application.');
  }
}

function renderOpportunityCard(opportunity) {
  const article = document.createElement('article');
  article.className = 'opportunity-card';

  const missingQuals = getMissingQualifications(opportunity);
  const required = opportunity.required_qualifications || [];
  if (missingQuals.length) {
    article.classList.add('opportunity-card--unqualified');
  }
  if (opportunity.closed_reason) {
    article.classList.add('is-closed-day');
  }

  const title = document.createElement('h3');
  title.textContent = opportunity.title || 'Volunteer Opportunity';
  if (opportunity.closed_reason) {
    const closedLabel = document.createElement('span');
    closedLabel.className = 'shift-closed-label';
    closedLabel.textContent = 'Closed';
    title.appendChild(document.createTextNode(' '));
    title.appendChild(closedLabel);
  } else if (Number(opportunity.is_urgent)) {
    const badge = document.createElement('span');
    badge.className = 'status-badge';
    badge.style.cssText = 'margin-left:0.5rem;background:#fde8e8;color:#7a1f1f;';
    badge.textContent = 'Urgent cover needed';
    title.appendChild(document.createTextNode(' '));
    title.appendChild(badge);
  }

  const meta = document.createElement('div');
  meta.className = 'meta';
  const location = opportunity.location || 'Location TBA';
  const start = opportunity.start_date || '';
  const end = opportunity.end_date || '';

  const locationMeta = document.createElement('span');
  locationMeta.textContent = location;

  const dateMeta = document.createElement('span');
  dateMeta.textContent = formatShiftWhen(start, end);

  const maxVolunteers = opportunity.max_volunteers ?? opportunity.maxVolunteers;
  const spotsFilled = opportunity.spots_filled ?? opportunity.spotsFilled;
  const capacityMeta = document.createElement('span');
  if (maxVolunteers) {
    const filled = Number(spotsFilled || 0);
    const total = Number(maxVolunteers);
    capacityMeta.textContent = `${filled}/${total} spaces filled${filled >= total ? ' (Full)' : ''}`;
  } else {
    capacityMeta.textContent = 'Open spaces';
  }

  meta.appendChild(locationMeta);
  meta.appendChild(dateMeta);
  meta.appendChild(capacityMeta);

  if (required.length) {
    const reqMeta = document.createElement('span');
    reqMeta.className = 'requires-tag';
    reqMeta.textContent = `requires: ${required.map((q) => q.name).join(', ')}`;
    meta.appendChild(reqMeta);
  }

  const oppTags = opportunity.tags || [];
  if (oppTags.length) {
    const tagsMeta = document.createElement('div');
    oppTags.forEach((t) => {
      const chip = document.createElement('span');
      chip.className = 'tag-chip-display';
      chip.textContent = t.name;
      tagsMeta.appendChild(chip);
    });
    meta.appendChild(tagsMeta);
  }

  article.appendChild(title);
  article.appendChild(meta);
  if (missingQuals.length) {
    const reason = document.createElement('p');
    reason.className = 'unqualified-reason';
    reason.textContent = skillIneligibilityReason(missingQuals);
    article.appendChild(reason);
  }

  if (opportunity.closed_reason) {
    const closedNote = document.createElement('p');
    closedNote.className = 'unqualified-reason';
    closedNote.textContent = `The shelter is closed this day (${opportunity.closed_reason}). Not taking bookings.`;
    article.appendChild(closedNote);
  }

  const description = document.createElement('p');
  description.className = 'description';
  const desc = opportunity.description || 'No description provided.';
  description.textContent = desc;

  const actions = document.createElement('div');
  actions.className = 'actions';
  const viewDetailsButton = document.createElement('button');
  viewDetailsButton.type = 'button';
  viewDetailsButton.textContent = missingQuals.length ? 'View (unqualified)' : 'View Details';
  viewDetailsButton.addEventListener('click', () => openOpportunityModal(opportunity));
  actions.appendChild(viewDetailsButton);

  article.appendChild(description);
  article.appendChild(actions);

  return article;
}

function applyFiltersAndRender() {
  const filters = getFiltersFromForm();
  applyFiltersToUrl(filters);

  const filtered = filterOpportunities(allOpportunities, filters);
  const { eligible, ineligible } = partitionBySkillEligibility(
    filtered,
    getMissingQualifications
  );
  const visible = filters.showIneligible
    ? [...eligible, ...ineligible.map((row) => row.opportunity)]
    : eligible;
  const total = allOpportunities.length;
  const showing = visible.length;
  const hiddenCount = filters.showIneligible ? 0 : ineligible.length;

  if (shiftsStatus) {
    let status = `Showing ${showing} of ${total} available shifts`;
    if (hiddenCount > 0) {
      status += ` (${hiddenCount} hidden because you are missing a required skill)`;
    }
    shiftsStatus.textContent = status;
  }

  if (clearFiltersWrap) {
    clearFiltersWrap.style.display = hasActiveFilters(filters) ? 'block' : 'none';
  }

  if (shiftsContainer) {
    shiftsContainer.innerHTML = '';
    if (visible.length > 0) {
      shiftsContainer.style.display = '';
      if (emptyState) emptyState.style.display = 'none';
      groupShiftsByPeriod(visible).forEach((group) => {
        const section = document.createElement('section');
        section.className = 'shift-group';
        const heading = document.createElement('h2');
        heading.textContent = group.heading;
        const count = document.createElement('p');
        count.className = 'shift-group-count';
        const n = group.shifts.length;
        count.textContent = `${n} shift${n === 1 ? '' : 's'}`;
        section.append(heading, count);
        group.shifts.forEach((opp) => {
          section.appendChild(renderOpportunityCard(opp));
        });
        shiftsContainer.appendChild(section);
      });
    } else {
      shiftsContainer.style.display = 'none';
      if (emptyState) {
        emptyState.style.display = 'block';
        const emptyCopy = emptyState.querySelector('p');
        if (emptyCopy) {
          emptyCopy.textContent =
            total > 0
              ? hiddenCount > 0 && !filters.showIneligible
                ? 'No eligible shifts match your search. Clear filters, or tick "Show shifts I am not eligible for" to see why.'
                : 'No shifts match your search. Try clearing the filters.'
              : 'No open shifts right now. Go to My shifts while staff add more.';
        }
        setEmptyNoShifts(total === 0);
      }
    }
  }
}

function clearAllFilters() {
  setFormFromFilters({
    q: '',
    from: '',
    to: '',
    hours: '',
    tag: '',
    showIneligible: false,
  });
  applyFiltersToUrl({});
  applyFiltersAndRender();
}

function setupDebouncedSearch() {
  if (!searchInput) return;
  searchInput.addEventListener('input', () => {
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = setTimeout(() => {
      applyFiltersAndRender();
    }, DEBOUNCE_MS);
  });
  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      clearTimeout(searchDebounceTimer);
      applyFiltersAndRender();
    }
  });
}

function attachEventListeners() {
  [fromInput, toInput, hoursSelect, tagSelect, showIneligibleInput].forEach((el) => {
    el?.addEventListener('change', applyFiltersAndRender);
  });

  setupDebouncedSearch();

  if (clearFiltersButton) {
    clearFiltersButton.addEventListener('click', clearAllFilters);
  }

  if (emptyStateClearButton) {
    emptyStateClearButton.addEventListener('click', clearAllFilters);
  }

  if (logoutButton) {
    logoutButton.addEventListener('click', (e) => {
      e.preventDefault();
      logout();
    });
  }
}

async function fetchAllOpportunities() {
  try {
    const res = await apiRequest('/opportunities', { method: 'GET' });
    if (!res.ok) return [];
    const data = await res.json().catch(() => []);
    return asOpportunityList(data);
  } catch (error) {
    console.error('[Volunteer] fetchOpportunities error:', error);
    return [];
  }
}

async function loadClosedDays() {
  if (!closedDaysEl) return;
  try {
    const res = await apiRequest('/opportunities/closures', { method: 'GET' });
    if (!res.ok) return;
    const section = renderClosedDaysList(await res.json().catch(() => []));
    if (section) closedDaysEl.replaceChildren(section);
  } catch (error) {
    console.error('[Volunteer] fetchClosures error:', error);
  }
}

async function fetchCoverSwaps() {
  try {
    const res = await apiRequest('/applications/swaps/available', { method: 'GET' });
    if (!res.ok) return [];
    const data = await res.json().catch(() => []);
    return Array.isArray(data) ? data : [];
  } catch (error) {
    console.error('[Volunteer] fetchCoverSwaps error:', error);
    return [];
  }
}

function renderCoverSwapCard(swap) {
  const article = document.createElement('article');
  article.className = 'opportunity-card';

  const title = document.createElement('h3');
  title.textContent = swap.opportunity_title || 'Cover a shift';

  const meta = document.createElement('div');
  meta.className = 'meta';
  const locationMeta = document.createElement('span');
  locationMeta.textContent = swap.opportunity_location || 'Location TBA';
  const dateMeta = document.createElement('span');
  const start = swap.opportunity_start_date || '';
  const end = swap.opportunity_end_date || '';
  dateMeta.textContent = formatShiftWhen(start, end);
  meta.appendChild(locationMeta);
  meta.appendChild(dateMeta);

  const actions = document.createElement('div');
  actions.className = 'actions';
  const claimBtn = document.createElement('button');
  claimBtn.type = 'button';
  claimBtn.textContent = swap.can_claim === false
    ? (swap.claim_block ? 'Cannot cover' : 'Cover (unqualified)')
    : 'Cover this shift';
  claimBtn.disabled = swap.can_claim === false;
  claimBtn.addEventListener('click', async () => {
    if (swap.can_claim === false) return;
    const confirmed = window.confirm(
      'Offer to cover this shift? Trusted volunteers may be confirmed straight away; otherwise staff will review it.'
    );
    if (!confirmed) return;
    try {
      const res = await requestWithOverlapCheck(`/applications/swaps/${swap.id}/claim`, { method: 'POST' }, {
        question: 'Do you still want to cover it?',
        confirmText: 'Yes, cover it anyway',
      });
      if (!res) return;
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(body?.error || 'Unable to claim this shift.');
        return;
      }
      alert(body.message || 'Shift claimed.');
      coverSwaps = await fetchCoverSwaps();
      renderCoverSwaps();
      try {
        const appRes = await apiRequest('/applications/my-applications', { method: 'GET' });
        if (appRes.ok) {
          const data = await appRes.json();
          myApplications = Array.isArray(data) ? data : myApplications;
        }
      } catch {
        // keep existing applications list
      }
      applyFiltersAndRender();
    } catch (error) {
      console.error('[Volunteer] claim swap error:', error);
      alert('Network error while claiming shift.');
    }
  });
  actions.appendChild(claimBtn);

  if (Array.isArray(swap.missing_qualifications) && swap.missing_qualifications.length) {
    const reason = document.createElement('p');
    reason.className = 'unqualified-reason';
    reason.textContent = skillIneligibilityReason(swap.missing_qualifications);
    article.appendChild(title);
    article.appendChild(meta);
    article.appendChild(reason);
  } else {
    article.appendChild(title);
    article.appendChild(meta);
  }
  if (swap.claim_block) {
    const blockNote = document.createElement('p');
    blockNote.textContent = swap.claim_block;
    article.appendChild(blockNote);
  }
  article.appendChild(actions);
  return article;
}

function renderCoverSwaps() {
  if (!coverShiftsSection || !coverShiftsContainer) return;
  coverShiftsContainer.innerHTML = '';
  if (!coverSwaps.length) {
    coverShiftsSection.style.display = 'none';
    return;
  }
  coverShiftsSection.style.display = '';
  coverSwaps.forEach((swap) => {
    coverShiftsContainer.appendChild(renderCoverSwapCard(swap));
  });
}

async function loadTagFilterOptions() {
  if (!tagSelect) return;
  try {
    const res = await apiRequest('/tags', { method: 'GET' });
    if (!res.ok) return;
    const tags = await res.json();
    const current = tagSelect.value;
    tagSelect.innerHTML = '<option value="">Any tag</option>';
    (Array.isArray(tags) ? tags : []).forEach((t) => {
      const opt = document.createElement('option');
      opt.value = String(t.id);
      opt.textContent = t.name;
      tagSelect.appendChild(opt);
    });
    if (current) tagSelect.value = current;
  } catch (error) {
    console.error('[Volunteer] loadTagFilterOptions error:', error);
  }
}

function showBrowseLoadError() {
  if (shiftsStatus) shiftsStatus.textContent = 'Unable to load shifts. Please refresh.';
  if (shiftsContainer) {
    shiftsContainer.innerHTML = '';
    shiftsContainer.style.display = 'none';
  }
  if (emptyState) {
    const emptyCopy = emptyState.querySelector('p');
    if (emptyCopy) emptyCopy.textContent = 'Unable to load shifts right now. Please try again.';
    emptyState.style.display = 'block';
  }
}

function renderOpportunityList() {
  if (allOpportunities.length === 0) {
    if (shiftsStatus) shiftsStatus.textContent = 'Showing 0 of 0 available shifts';
    if (shiftsContainer) {
      shiftsContainer.innerHTML = '';
      shiftsContainer.style.display = 'none';
    }
    if (emptyState) {
      const emptyCopy = emptyState.querySelector('p');
      if (emptyCopy) emptyCopy.textContent = 'No open shifts right now. Go to My shifts while staff add more.';
      setEmptyNoShifts(true);
      emptyState.style.display = 'block';
    }
    if (clearFiltersWrap) clearFiltersWrap.style.display = 'none';
    return;
  }
  applyFiltersAndRender();
}

async function init() {
  const user = await requireAuth();
  if (!user) return;

  if (shiftsStatus) shiftsStatus.textContent = 'Loading shifts…';
  if (shiftsContainer) shiftsContainer.innerHTML = '<p>Loading shifts...</p>';

  attachEventListeners();
  loadClosedDays();
  const urlFilters = getFiltersFromUrl();
  setFormFromFilters(urlFilters);
  // On a phone the filters filled the whole first screen. Keep them folded
  // there, unless one is in use.
  const moreFilters = document.getElementById('moreFilters');
  if (moreFilters) {
    moreFilters.open = window.matchMedia('(min-width: 769px)').matches
      || hasActiveFilters({ ...urlFilters, q: '' });
  }

  try {
    const [profileRes, appRes, qualsRes, opportunities] = await Promise.all([
      apiRequest('/volunteer/profile', { method: 'GET' }).catch(() => null),
      apiRequest('/applications/my-applications', { method: 'GET' }).catch(() => null),
      apiRequest('/qualifications/mine', { method: 'GET' }).catch(() => null),
      fetchAllOpportunities(),
    ]);

    if (profileRes?.ok) {
      const profile = await profileRes.json().catch(() => ({}));
      profileApproved = Boolean(profile?.approved);
    } else {
      // Covers both a real error response and the fetch itself throwing
      // (.catch(() => null) above) — either way, don't assume approved.
      profileApproved = false;
    }

    if (appRes?.ok) {
      const data = await appRes.json().catch(() => []);
      myApplications = Array.isArray(data) ? data : [];
    } else {
      myApplications = [];
    }

    if (qualsRes?.ok) {
      const data = await qualsRes.json().catch(() => []);
      myQualifications = Array.isArray(data) ? data : [];
    } else {
      myQualifications = [];
    }

    await loadTagFilterOptions();
    allOpportunities = upcomingFirst(opportunities);
    renderOpportunityList();
  } catch (error) {
    console.error('[Volunteer] browse init error:', error);
    showBrowseLoadError();
  }

  fetchCoverSwaps()
    .then((swaps) => {
      coverSwaps = swaps;
      renderCoverSwaps();
    })
    .catch((error) => {
      console.error('[Volunteer] fetchCoverSwaps error:', error);
    });
}

window.addEventListener('popstate', () => {
  const filters = getFiltersFromUrl();
  setFormFromFilters(filters);
  applyFiltersAndRender();
});

function start() {
  init().catch((err) => {
    console.error('[Volunteer] browse-shifts start error:', err);
    showBrowseLoadError();
  });
}

// A deferred module script can still run after DOMContentLoaded already
// fired (slow module fetch) — listening unconditionally would then wait
// forever for an event that's already happened.
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', start);
} else {
  start();
}
