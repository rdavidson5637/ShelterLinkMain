/**
 * Which API status codes should bounce the whole page to /pages/error/*.
 * 404/503 are normal empty states (missing profile, closed shift detail).
 * A 403 that explains itself (a missing check, a waiver, a qualification)
 * stays on the page. A bare "Forbidden" is still an auth failure.
 *
 * A 5xx never redirects. Pages load many panels at once, and one failing
 * panel used to replace the whole page with the error page. Its "Back to
 * ShelterLink" link led to the dashboard, which failed again: a loop an
 * admin could not get out of. errorHandler.js shows a banner instead.
 */
export function shouldRedirectStatus(status, message) {
  if (status === 404 || status === 503) return false;
  if (status === 403) {
    const text = message == null ? '' : String(message).trim();
    if (text && text.toLowerCase() !== 'forbidden') return false;
    return true;
  }
  return false;
}

/** Server faults that should tell the person part of the page is missing. */
export function shouldShowLoadProblem(status) {
  return Number(status) >= 500 && Number(status) < 600 && Number(status) !== 503;
}
