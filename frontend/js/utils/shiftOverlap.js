import { apiRequest } from '../config.js';
import { showConfirm } from '../components/confirmDialog.js';

export const OVERLAP_CODE = 'shift_overlap';

function askToGoAhead({ message, question, confirmText, cancelText }) {
  return new Promise((resolve) => {
    showConfirm({
      heading: 'These shifts overlap',
      body: `${message} ${question}`,
      confirmText,
      cancelText,
      onConfirm: () => resolve(true),
      onCancel: () => resolve(false),
    });
  });
}

/**
 * Send a booking request. If the server warns that shifts overlap, ask first,
 * then send it again with a yes. Resolves to the final response, or null when
 * the person decides not to go ahead.
 */
export async function requestWithOverlapCheck(endpoint, options, copy = {}) {
  const res = await apiRequest(endpoint, options);
  if (res.status !== 409) return res;
  const body = await res.clone().json().catch(() => ({}));
  if (body?.code !== OVERLAP_CODE) return res;
  const goAhead = await askToGoAhead({
    message: body.error,
    question: copy.question || 'Do you still want this shift?',
    confirmText: copy.confirmText || 'Yes, sign up anyway',
    cancelText: copy.cancelText || 'No, go back',
  });
  if (!goAhead) return null;
  return apiRequest(endpoint, {
    ...options,
    body: { ...(options.body || {}), confirm_overlap: true },
  });
}
