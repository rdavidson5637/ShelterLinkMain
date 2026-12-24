/** What to add after "card posted" when no alert reached anyone. */
export function alertsNote({ recipients = 0, sent = 0, push = {} } = {}) {
  if (!Number(recipients)) return '';
  if (Number(sent) || Number(push?.sent)) return '';
  return ' No email or phone alerts went out, so volunteers will only see it when they open ShelterLink.';
}
