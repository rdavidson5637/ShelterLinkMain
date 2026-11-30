import { apiRequest } from '../config.js';
import {
  DEBOUNCE_MS,
  MIN_QUERY_LENGTH,
  flattenResultGroups,
  isStaffRole,
  isTypingTarget,
  nextActiveIndex,
} from '../utils/staffSearchModel.js';

export function mountStaffSearch(headerNav, role) {
  if (!headerNav || !isStaffRole(role)) return null;
  if (headerNav.querySelector('.staff-search')) {
    return headerNav.querySelector('#staffSearchInput');
  }

  const wrap = document.createElement('div');
  wrap.className = 'staff-search';
  wrap.setAttribute('role', 'search');

  const label = document.createElement('label');
  label.className = 'visually-hidden';
  label.setAttribute('for', 'staffSearchInput');
  label.textContent = 'Search volunteers, shifts, animals and events';

  const field = document.createElement('div');
  field.className = 'staff-search-field';

  const input = document.createElement('input');
  input.id = 'staffSearchInput';
  input.type = 'search';
  input.className = 'staff-search-input';
  input.placeholder = 'Search volunteers, shifts, animals, events...';
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-expanded', 'false');
  input.setAttribute('aria-controls', 'staffSearchResults');
  input.setAttribute('aria-activedescendant', '');
  input.setAttribute('autocomplete', 'off');
  input.setAttribute('spellcheck', 'false');

  const hint = document.createElement('span');
  hint.className = 'staff-search-shortcut';
  hint.setAttribute('aria-hidden', 'true');
  hint.textContent = '/';

  field.append(input, hint);

  const panel = document.createElement('div');
  panel.id = 'staffSearchResults';
  panel.className = 'staff-search-panel';
  panel.setAttribute('role', 'listbox');
  panel.setAttribute('aria-label', 'Search results');
  panel.hidden = true;

  const live = document.createElement('p');
  live.id = 'staffSearchLive';
  live.className = 'visually-hidden';
  live.setAttribute('role', 'status');
  live.setAttribute('aria-live', 'polite');
  live.setAttribute('aria-atomic', 'true');

  wrap.append(label, field, panel, live);

  const insertBefore =
    headerNav.querySelector('.nav-toggle') ||
    headerNav.querySelector('.nav-refresh') ||
    headerNav.querySelector('#logoutButton');
  if (insertBefore) {
    headerNav.insertBefore(wrap, insertBefore);
  } else {
    headerNav.appendChild(wrap);
  }

  let flatItems = [];
  let activeIndex = -1;
  let debounceTimer = null;
  let requestSeq = 0;
  let lastQuery = '';

  function openPanel() {
    panel.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  }

  function closePanel() {
    panel.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    setActiveIndex(-1);
  }

  function setActiveIndex(nextIdx) {
    const prev = activeIndex >= 0 ? panel.querySelector(`#staff-search-opt-${activeIndex}`) : null;
    if (prev) {
      prev.setAttribute('aria-selected', 'false');
      prev.classList.remove('is-active');
    }
    activeIndex = nextIdx;
    if (activeIndex >= 0 && activeIndex < flatItems.length) {
      const current = panel.querySelector(`#staff-search-opt-${activeIndex}`);
      if (current) {
        current.setAttribute('aria-selected', 'true');
        current.classList.add('is-active');
        input.setAttribute('aria-activedescendant', current.id);
        if (typeof current.scrollIntoView === 'function') {
          current.scrollIntoView({ block: 'nearest' });
        }
        return;
      }
    }
    activeIndex = -1;
    input.setAttribute('aria-activedescendant', '');
  }

  function renderStatusMessage(text, announce = true) {
    flatItems = [];
    setActiveIndex(-1);
    panel.replaceChildren();
    const p = document.createElement('p');
    p.className = 'staff-search-status';
    p.textContent = text;
    panel.appendChild(p);
    openPanel();
    if (announce) live.textContent = text;
  }

  function renderResults(payload) {
    const { sections, items } = flattenResultGroups(payload && payload.groups);
    flatItems = items;
    setActiveIndex(-1);
    panel.replaceChildren();

    if (!items.length) {
      renderStatusMessage('No matching volunteers, shifts, animals or events.');
      return;
    }

    sections.forEach((section) => {
      const groupEl = document.createElement('div');
      groupEl.className = 'staff-search-group';
      groupEl.setAttribute('role', 'group');
      const headingId = `staff-search-group-${section.key}`;
      groupEl.setAttribute('aria-labelledby', headingId);

      // Plain paragraph label so we never introduce a heading ahead of the page h1.
      const groupLabel = document.createElement('p');
      groupLabel.id = headingId;
      groupLabel.className = 'staff-search-group-label';
      groupLabel.textContent = `${section.label} (${section.items.length})`;
      groupEl.appendChild(groupLabel);

      const list = document.createElement('ul');
      list.className = 'staff-search-list';

      section.items.forEach((entry) => {
        const li = document.createElement('li');
        li.className = 'staff-search-item';

        const link = document.createElement('a');
        link.id = entry.optionId;
        link.className = 'staff-search-option';
        link.href = entry.href;
        link.setAttribute('role', 'option');
        link.setAttribute('aria-selected', 'false');

        const title = document.createElement('span');
        title.className = 'staff-search-title';
        title.textContent = entry.title;
        link.appendChild(title);

        if (entry.meta) {
          const meta = document.createElement('span');
          meta.className = 'staff-search-meta';
          meta.textContent = entry.meta;
          link.appendChild(meta);
        }

        link.addEventListener('mouseenter', () => setActiveIndex(entry.index));
        link.addEventListener('mousedown', (event) => event.preventDefault());
        link.addEventListener('click', () => closePanel());

        li.appendChild(link);
        list.appendChild(li);
      });

      groupEl.appendChild(list);
      panel.appendChild(groupEl);
    });

    openPanel();
    const groupWord = sections.length === 1 ? 'group' : 'groups';
    const resultWord = items.length === 1 ? 'result' : 'results';
    live.textContent = `${items.length} ${resultWord} across ${sections.length} ${groupWord}. Use arrow keys to move and Enter to open.`;
  }

  async function runSearch(raw) {
    const query = String(raw || '').trim();
    lastQuery = query;
    if (!query) {
      flatItems = [];
      panel.replaceChildren();
      closePanel();
      live.textContent = '';
      return;
    }
    if (query.length < MIN_QUERY_LENGTH) {
      renderStatusMessage(`Type at least ${MIN_QUERY_LENGTH} characters to search.`);
      return;
    }

    const seq = ++requestSeq;
    renderStatusMessage('Searching...', false);

    try {
      const res = await apiRequest(`/admin/search?q=${encodeURIComponent(query)}`, {
        method: 'GET',
      });
      if (seq !== requestSeq) return;
      if (!res.ok) {
        renderStatusMessage('Search is unavailable right now.');
        return;
      }
      const data = await res.json();
      if (seq !== requestSeq) return;
      renderResults(data);
    } catch (_) {
      if (seq !== requestSeq) return;
      renderStatusMessage('Search is unavailable right now.');
    }
  }

  input.addEventListener('input', () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    const val = input.value;
    if (!val.trim()) {
      requestSeq += 1;
      runSearch('');
      return;
    }
    debounceTimer = setTimeout(() => {
      runSearch(val);
    }, DEBOUNCE_MS);
  });

  input.addEventListener('focus', () => {
    const q = input.value.trim();
    if (!q) return;
    if (q === lastQuery && panel.childNodes.length) {
      openPanel();
    } else {
      runSearch(q);
    }
  });

  input.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!flatItems.length) return;
      event.preventDefault();
      if (panel.hidden) openPanel();
      setActiveIndex(nextActiveIndex(activeIndex, event.key, flatItems.length));
      return;
    }
    if (event.key === 'Enter') {
      if (!panel.hidden && flatItems.length) {
        event.preventDefault();
        const target = flatItems[activeIndex >= 0 ? activeIndex : 0];
        if (target && target.href) {
          closePanel();
          window.location.href = target.href;
        }
      } else if (input.value.trim().length >= MIN_QUERY_LENGTH) {
        event.preventDefault();
        if (debounceTimer) clearTimeout(debounceTimer);
        runSearch(input.value);
      }
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      if (!panel.hidden) {
        closePanel();
      } else if (input.value) {
        input.value = '';
        requestSeq += 1;
        lastQuery = '';
        flatItems = [];
        panel.replaceChildren();
        live.textContent = '';
      }
    }
  });

  document.addEventListener('keydown', (event) => {
    const isSlash =
      event.key === '/' &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      !isTypingTarget(event.target);
    const isCmdK =
      (event.key === 'k' || event.key === 'K') &&
      (event.metaKey || event.ctrlKey) &&
      !event.altKey;
    if (!isSlash && !isCmdK) return;
    event.preventDefault();
    input.focus();
    input.select();
  });

  document.addEventListener('click', (event) => {
    if (!wrap.contains(event.target)) {
      closePanel();
    }
  });

  wrap.addEventListener('focusout', (event) => {
    if (!wrap.contains(event.relatedTarget)) {
      closePanel();
    }
  });

  return input;
}
