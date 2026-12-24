/**
 * Global fetch error interceptor for API calls.
 * - Redirects to the calm error page on a bare 403.
 * - Keeps the page and shows a banner when the server fails (5xx).
 * - Leaves 404/503 to the calling page (empty states, optional resources).
 * - Shows toast notifications for recoverable API failures (e.g. 400/409/429).
 */

import { API_URL } from '../config.js';
import { shouldRedirectStatus, shouldShowLoadProblem } from './apiErrorPolicy.js';
import { showBanner } from '../components/statusBanner.js';

let installed = false;

export function showToast(message = 'Something went wrong.', type = 'error') {
  const toast = document.createElement('div');
  toast.setAttribute('role', 'status');
  toast.setAttribute('aria-live', 'polite');
  toast.style.cssText = `
    position: fixed;
    top: 1rem;
    right: 1rem;
    z-index: 10002;
    padding: 1rem;
    max-width: 360px;
    background: ${type === 'success' ? 'var(--green)' : 'var(--danger)'};
    color: ${type === 'success' ? 'var(--on-primary)' : 'var(--on-danger)'};
    border-radius: 8px;
    box-shadow: 0 10px 25px rgba(0, 0, 0, 0.18);
    font-weight: 600;
  `;
  toast.textContent = message;
  document.body.appendChild(toast);

  setTimeout(() => {
    try {
      toast.remove();
    } catch (_) {}
  }, 3500);
}

function getUrl(input) {
  if (!input) return '';
  if (typeof input === 'string') return input;
  return input.url || '';
}

function isApiRequest(url) {
  if (!url) return false;
  return url.includes(`${API_URL}/api/`) || url.includes('/api/');
}

function redirectToErrorPage(status) {
  const map = {
    403: '/pages/error/403.html',
    404: '/pages/error/404.html',
    500: '/pages/error/500.html',
  };
  const target = map[status] || map[500];

  if (window.__shelterlinkErrorRedirected) return;
  window.__shelterlinkErrorRedirected = true;
  window.location.href = target;
}

async function readErrorMessageFromResponse(res) {
  try {
    const clone = res.clone();
    const ct = clone.headers.get('content-type') || '';
    if (ct.includes('application/json')) {
      const data = await clone.json();
      return data?.error || data?.message || null;
    }
    return null;
  } catch (_) {
    return null;
  }
}

/** The page asks about overlapping shifts itself, so no error toast as well. */
async function isOverlapWarning(res) {
  const body = await res.clone().json().catch(() => null);
  return body?.code === 'shift_overlap';
}

function showLoadProblem() {
  showBanner({
    id: 'load-problem',
    message: 'Something did not load or save. The rest of this page still works.',
    actionLabel: 'Reload page',
    tone: 'warning',
    onAction: () => window.location.reload(),
  });
}

function shouldToastStatus(status) {
  return status === 400 || status === 409 || status === 422 || status === 429;
}

if (!installed) {
  installed = true;
  const originalFetch = window.fetch.bind(window);

  // eslint-disable-next-line no-global-assign
  window.fetch = async (...args) => {
    const res = await originalFetch(...args);

    const url = getUrl(args[0]);
    const api = isApiRequest(url);
    if (!api) return res;

    const status = res.status;
    const explained = status === 403 ? await readErrorMessageFromResponse(res) : null;
    if (shouldRedirectStatus(status, explained)) {
      redirectToErrorPage(status);
      return res;
    }

    if (shouldShowLoadProblem(status)) {
      showLoadProblem();
      return res;
    }

    if (shouldToastStatus(status)) {
      if (status === 409 && (await isOverlapWarning(res))) return res;
      const msg = await readErrorMessageFromResponse(res);
      if (msg) showToast(msg, 'error');
      else showToast(`Request failed (${status}).`, 'error');
    }

    return res;
  };
}