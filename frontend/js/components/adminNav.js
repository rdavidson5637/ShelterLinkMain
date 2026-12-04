import { checkAuth } from '../auth.js';
import { apiRequest } from '../config.js';
import { groupContainsPath, isCurrentPath, navGroupsForRole } from './navConfig.js';
import { mountStaffSearch } from './staffSearch.js';

function linkEl(item, pathname) {
  const a = document.createElement('a');
  a.href = item.href;
  a.textContent = item.label;
  a.dataset.navId = item.id;
  if (isCurrentPath(item.href, pathname)) {
    a.setAttribute('aria-current', 'page');
  }
  return a;
}

/**
 * One of the four top-level items. The label links to the group's home page;
 * the chevron button shows the pages that live under it. The group holding
 * the current page starts open so the current page is always visible.
 */
function createGroup(group, pathname) {
  const wrap = document.createElement('div');
  wrap.className = 'nav-group';
  wrap.dataset.navGroup = group.id;

  const head = document.createElement('div');
  head.className = 'nav-group-head';
  const link = linkEl({ id: `group-${group.id}`, label: group.label, href: group.href }, pathname);
  link.className = 'nav-group-link';
  const inGroup = groupContainsPath(group, pathname);
  if (inGroup) link.classList.add('is-current-group');
  head.appendChild(link);

  const children = group.items.filter((item) => item.href !== group.href);
  if (children.length) {
    const panelId = `admin-nav-${group.id}`;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'nav-disclosure-toggle nav-group-toggle';
    button.setAttribute('aria-controls', panelId);
    button.setAttribute('aria-label', `More in ${group.label}`);

    const panel = document.createElement('div');
    panel.id = panelId;
    panel.className = 'nav-disclosure-panel';
    children.forEach((item) => panel.appendChild(linkEl(item, pathname)));

    button.setAttribute('aria-expanded', String(inGroup));
    panel.hidden = !inGroup;
    button.addEventListener('click', () => {
      const open = button.getAttribute('aria-expanded') === 'true';
      button.setAttribute('aria-expanded', String(!open));
      panel.hidden = open;
    });
    head.appendChild(button);
    wrap.append(head, panel);
  } else {
    wrap.appendChild(head);
  }
  return wrap;
}

/**
 * Escape inside an open group closes that group and returns focus to its
 * toggle, so keyboard users are never left on a hidden link.
 */
function bindGroupEscape(root) {
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    const active = document.activeElement;
    const restoreFocus = active && root.contains(active) ? active.closest('.nav-group') : null;
    if (!restoreFocus) return;
    const focusTarget = restoreFocus.querySelector('.nav-group-toggle');
    const panel = restoreFocus.querySelector('.nav-disclosure-panel');
    if (!focusTarget || !panel || panel.hidden || !panel.contains(active)) return;
    focusTarget.setAttribute('aria-expanded', 'false');
    panel.hidden = true;
    focusTarget.focus();
  });
}

function addRefreshButton() {
  const headerNav = document.querySelector('.site-header .site-nav');
  if (!headerNav || headerNav.querySelector('.nav-refresh')) return;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'nav-refresh';
  btn.setAttribute('aria-label', 'Refresh');
  btn.innerHTML =
    '<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M17.6 6.4A8 8 0 1 0 20 12h-2a6 6 0 1 1-1.8-4.2L14 10h6V4l-2.4 2.4z"/></svg>';
  btn.addEventListener('click', () => window.location.reload());
  const logout = headerNav.querySelector('#logoutButton');
  if (logout) headerNav.insertBefore(btn, logout);
  else headerNav.appendChild(btn);
}

function bindMobileToggle(navRoot) {
  const toggle = document.querySelector('.site-header .nav-toggle');
  if (!toggle || !navRoot || toggle.dataset.navBound === '1') return;
  toggle.dataset.navBound = '1';
  toggle.addEventListener('click', () => {
    const open = navRoot.classList.toggle('nav-open');
    toggle.setAttribute('aria-expanded', String(open));
    document.body.classList.toggle('admin-nav-open', open);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && navRoot.classList.contains('nav-open')) {
      navRoot.classList.remove('nav-open');
      toggle.setAttribute('aria-expanded', 'false');
      document.body.classList.remove('admin-nav-open');
      toggle.focus();
    }
  });
}

export function renderAdminNav(root, role, pathname = window.location.pathname) {
  if (!root) return;
  root.innerHTML = '';
  root.setAttribute('aria-label', 'Staff');

  navGroupsForRole(role).forEach((group) => {
    root.appendChild(createGroup(group, pathname));
  });
  if (root.dataset.escapeBound !== '1') {
    root.dataset.escapeBound = '1';
    bindGroupEscape(root);
  }
}

async function mount() {
  const root = document.getElementById('admin-nav');
  if (!root) return;
  const user = await checkAuth();
  const role = user?.role || '';
  renderAdminNav(root, role);
  bindMobileToggle(root);
  addRefreshButton();
  mountStaffSearch(document.querySelector('.site-header .site-nav'), role);
  try {
    const res = await apiRequest('/threads/unread-count', { method: 'GET' });
    if (!res.ok) return;
    const data = await res.json();
    const count = Number(data.count) || 0;
    if (!count) return;
    const link = root.querySelector('[data-nav-id="messages"]');
    if (!link) return;
    const label = count > 99 ? '99+' : String(count);
    const addBadge = (target) => {
      const badge = document.createElement('span');
      badge.className = 'nav-unread-badge';
      badge.textContent = label;
      badge.setAttribute('aria-label', `${count} unread messages`);
      target.appendChild(badge);
    };
    addBadge(link);
    // Messages may sit in a closed group; show the count on the group too.
    const panel = link.closest('.nav-disclosure-panel');
    const groupLink = link.closest('.nav-group')?.querySelector('.nav-group-link');
    if (panel?.hidden && groupLink) addBadge(groupLink);
  } catch (_) {
    /* ignore */
  }
}

mount();
