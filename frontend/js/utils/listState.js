import { escapeHtml } from './escapeHtml.js';

/**
 * Shared empty and recoverable error panels for list-style pages.
 * Keep copy plain; callers own the wording. An empty state names the next
 * action in its first line and shows the button for it (SL-NEXT-18).
 */

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null || value === false) continue;
    if (key === 'className') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else node.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children) {
    if (child == null) continue;
    node.append(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

export function renderEmptyState({ title, body, actionHref, actionLabel } = {}) {
  const actions = [];
  if (actionHref && actionLabel) {
    actions.push(el('a', { href: actionHref, role: 'button', text: actionLabel }));
  }
  return el('div', { className: 'empty-state', role: 'status' }, [
    title ? el('h2', { text: title }) : null,
    body ? el('p', { text: body }) : null,
    actions.length ? el('p', { className: 'empty-state-actions' }, actions) : null,
  ]);
}

export function renderErrorState({ title, body, onRetry, retryLabel = 'Try again' } = {}) {
  const actions = [];
  if (typeof onRetry === 'function') {
    actions.push(
      el('button', { type: 'button', className: 'secondary', onClick: onRetry, text: retryLabel })
    );
  }
  return el('div', { className: 'error-state', role: 'alert' }, [
    title ? el('h2', { text: title }) : null,
    body ? el('p', { text: body }) : null,
    actions.length ? el('p', { className: 'error-state-actions' }, actions) : null,
  ]);
}

/**
 * HTML string for an empty list: one line naming the next action, then the
 * buttons for it. Actions: { label, href } renders a link styled as a button;
 * { label, id } renders a <button> the caller wires up. The first action is
 * primary; the rest are secondary.
 */
export function emptyStateHtml({ title, actions = [] } = {}) {
  const buttons = (Array.isArray(actions) ? actions : [])
    .filter((action) => action && action.label && (action.href || action.id))
    .map((action, index) => {
      const cls = index === 0 ? '' : ' class="secondary"';
      if (action.href) {
        return `<a href="${escapeHtml(action.href)}" role="button"${cls}>${escapeHtml(action.label)}</a>`;
      }
      return `<button type="button" id="${escapeHtml(action.id)}"${cls}>${escapeHtml(action.label)}</button>`;
    });
  return `<div class="empty-state"><p class="empty-state-title">${escapeHtml(title)}</p>${
    buttons.length ? `<p class="empty-state-actions">${buttons.join('')}</p>` : ''
  }</div>`;
}

/** DOM version of emptyStateHtml, for pages that build nodes without innerHTML. */
export function emptyStateNode({ title, actions = [] } = {}) {
  const buttons = (Array.isArray(actions) ? actions : [])
    .filter((action) => action && action.label && (action.href || action.id))
    .map((action, index) => {
      const className = index === 0 ? null : 'secondary';
      if (action.href) {
        return el('a', { href: action.href, role: 'button', className, text: action.label });
      }
      return el('button', { type: 'button', id: action.id, className, text: action.label });
    });
  return el('div', { className: 'empty-state' }, [
    el('p', { className: 'empty-state-title', text: title }),
    buttons.length ? el('p', { className: 'empty-state-actions' }, buttons) : null,
  ]);
}
