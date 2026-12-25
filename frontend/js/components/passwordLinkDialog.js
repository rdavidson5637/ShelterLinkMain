import { apiRequest } from '../config.js';

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

/** Shows the one-time link once. Closing the dialog removes it from the page. */
function showLink(name, link, hours) {
  const input = el('input', { type: 'text', readOnly: true, value: link });
  input.setAttribute('aria-label', 'Password link');
  const status = el('p', { className: 'form-hint' });
  status.setAttribute('role', 'status');
  const copy = el('button', { type: 'button', textContent: 'Copy link' });
  const close = el('button', { type: 'button', className: 'secondary', textContent: 'Done' });
  const title = el('h2', { id: 'passwordLinkTitle', className: 'confirm-dialog-title', textContent: `Password link for ${name}` });
  const dialog = el('dialog', { className: 'confirm-dialog' }, el('div', { className: 'confirm-dialog-card' },
    title,
    el('p', { className: 'confirm-dialog-body', textContent: `Give this to ${name} only. Anyone with it can get into the account. It works once and lasts ${hours} hours. You will not be able to see it again.` }),
    input,
    status,
    el('div', { className: 'confirm-dialog-actions' }, copy, close)));
  dialog.setAttribute('aria-labelledby', 'passwordLinkTitle');
  copy.addEventListener('click', async () => {
    input.select();
    try {
      await navigator.clipboard.writeText(link);
      status.textContent = 'Link copied.';
    } catch (_) {
      status.textContent = 'Link selected. Copy it with your keyboard or the share menu.';
    }
  });
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => dialog.remove());
  document.body.appendChild(dialog);
  dialog.showModal();
  copy.focus();
}

/** Resolves to an error message, or null when the link was shown. */
export async function createPasswordLink(userId, name) {
  try {
    const res = await apiRequest(`/admin/volunteers/${userId}/password-link`, { method: 'POST', body: {} });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return body.error || 'Could not make a password link.';
    showLink(name, body.link, body.expires_in_hours);
    return null;
  } catch (_) {
    return 'Network error while making a password link.';
  }
}
