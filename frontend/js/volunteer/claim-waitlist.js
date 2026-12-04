import { apiRequest } from '/js/config.js';
import { requireAuth } from '/js/auth.js';

const statusEl = document.getElementById('claimStatus');
const claimButton = document.getElementById('claimButton');
const params = new URLSearchParams(window.location.search);
const token = (params.get('token') || '').trim();

async function init() {
  await requireAuth();
  if (!token) {
    statusEl.textContent = 'This claim link is missing a token.';
    return;
  }
  statusEl.textContent =
    'A place opened on a shift you waitlisted for. Claim it within 12 hours of the email or notification.';
  claimButton.hidden = false;
  claimButton.addEventListener('click', async () => {
    const hadFocus = document.activeElement === claimButton;
    claimButton.disabled = true;
    try {
      const res = await apiRequest('/applications/waitlist/claim-by-token', {
        method: 'POST',
        body: { token },
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        statusEl.textContent = body?.error || 'Unable to claim this place.';
        claimButton.disabled = false;
        return;
      }
      statusEl.textContent = body.message || 'Place claimed successfully.';
      claimButton.hidden = true;
    } catch (error) {
      console.error(error);
      statusEl.textContent = 'Network error while claiming.';
      claimButton.disabled = false;
    } finally {
      if (hadFocus && document.activeElement === document.body) {
        statusEl.tabIndex = -1;
        statusEl.focus();
      }
    }
  });
}

document.addEventListener('DOMContentLoaded', init);
