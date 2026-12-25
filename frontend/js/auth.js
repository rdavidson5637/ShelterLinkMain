import { apiRequest } from './config.js';
import { isAdminRole, isStaffOrAdminRole } from './utils/roles.js';
import { clearUserCache } from './pwa.js';
import { isTemporaryAuthStatus } from './utils/apiErrorPolicy.js';
import { showBanner } from './components/statusBanner.js';

export { isAdminRole, isStaffOrAdminRole };

/**
 * The signed-in user, or null when the server says nobody is signed in.
 *
 * A rate limit (429) or server fault (5xx) says nothing about who is signed
 * in. Those throw, so callers stop instead of sending a signed-in person to
 * the login page. No access is granted: the page simply does not load.
 */
export async function checkAuth() {
  let res;
  try {
    res = await apiRequest('/auth/me', { method: 'GET' });
  } catch (_) {
    return null;
  }
  if (isTemporaryAuthStatus(res.status)) {
    showBanner({
      id: 'session-check',
      message: res.status === 429
        ? 'ShelterLink is getting too many requests from here. You have not been signed out. Wait a few minutes, then reload.'
        : 'ShelterLink could not load your account just now. You have not been signed out. Try again in a minute.',
      actionLabel: 'Reload page',
      tone: 'warning',
      onAction: () => window.location.reload(),
    });
    throw new Error(`Could not check sign-in (${res.status})`);
  }
  if (!res.ok) return null;
  try {
    return (await res.json()) || null;
  } catch (_) {
    return null;
  }
}

async function unsubscribePushBestEffort() {
  try {
    // Ask for the registration that exists now. navigator.serviceWorker.ready
    // waits for one to appear, which held logout up for 3 seconds.
    const reg = await navigator.serviceWorker?.getRegistration('/');
    const subscription = await reg?.pushManager?.getSubscription();
    if (!subscription) return;
    await apiRequest('/push/unsubscribe', {
      method: 'POST',
      body: { endpoint: subscription.endpoint },
    });
    await subscription.unsubscribe();
  } catch (_) {
    /* swallow */
  }
}

async function endClientSession() {
  await Promise.race([
    unsubscribePushBestEffort(),
    new Promise((resolve) => setTimeout(resolve, 3000)),
  ]).catch(() => {});
  await clearUserCache();
  try {
    sessionStorage.clear();
  } catch (_) {}
}

/** True only when the server confirms. 401 means there was no session left to end. */
async function endServerSession(endpoint) {
  try {
    const res = await apiRequest(endpoint, { method: 'POST', keepalive: true });
    return res.ok || res.status === 401;
  } catch (_) {
    return false;
  }
}

function showStillSignedIn(retry) {
  showBanner({
    id: 'logout-failed',
    message: 'You are still signed in. ShelterLink could not log you out. Check your connection and try again before you leave this device.',
    actionLabel: 'Try again',
    tone: 'warning',
    onAction: retry,
  });
}

export async function logout() {
  await endClientSession();
  if (!(await endServerSession('/auth/logout'))) {
    showStillSignedIn(logout);
    return;
  }
  window.location.href = '/index.html';
}

export async function logoutEverywhere() {
  await endClientSession();
  if (!(await endServerSession('/auth/logout-all'))) {
    showStillSignedIn(logoutEverywhere);
    return;
  }
  window.location.href = '/login.html';
}

export async function hasPendingWaivers() {
  try {
    const res = await apiRequest('/waivers/pending', { method: 'GET' });
    if (!res.ok) return false;
    const pending = await res.json();
    return Array.isArray(pending) && pending.length > 0;
  } catch (_) {
    return false;
  }
}

/**
 * Redirect volunteers with unaccepted waivers to the blocking accept screen.
 * Returns true if a redirect was triggered.
 */
export async function redirectIfPendingWaivers() {
  const onAcceptPage = window.location.pathname.includes('accept-waiver');
  if (onAcceptPage) return false;
  const pending = await hasPendingWaivers();
  if (!pending) return false;
  window.location.href = '/pages/volunteer/accept-waiver.html';
  return true;
}

export async function checkSession() {
  try {
    const res = await apiRequest('/auth/session', { method: 'GET' });
    if (!res.ok) return { authenticated: false, kiosk: false, user: null };
    const data = await res.json();
    return {
      authenticated: Boolean(data?.authenticated),
      kiosk: Boolean(data?.kiosk),
      user: data?.user || null,
    };
  } catch (_) {
    return { authenticated: false, kiosk: false, user: null };
  }
}

export async function redirectIfAuthenticated() {
  const session = await checkSession();
  const user = session.authenticated ? session.user : null;
  if (!user) return;
  if (user.role === 'admin' || user.role === 'staff') {
    window.location.href = '/pages/admin/dashboard.html';
    return;
  }
  const redirected = await redirectIfPendingWaivers();
  if (redirected) return;
  window.location.href = '/pages/volunteer/dashboard.html';
}

export async function requireAuth() {
  const user = await checkAuth();
  if (!user) {
    window.location.href = '/login.html';
    return null;
  }
  if (user.role === 'volunteer') {
    await redirectIfPendingWaivers();
  }
  return user;
}

/**
 * Hide elements marked data-admin-only when the user is not a full admin.
 */
export function applyRoleVisibility(user) {
  const admin = isAdminRole(user);
  document.querySelectorAll('[data-admin-only]').forEach((el) => {
    el.hidden = !admin;
    if (!admin) el.setAttribute('aria-hidden', 'true');
    else el.removeAttribute('aria-hidden');
  });
}


