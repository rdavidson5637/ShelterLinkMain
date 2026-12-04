// Training gates rendering shared by the volunteer and staff pages (SL-NEXT-23).
// Display only. Every value is set with textContent.
import { formatDateOnly, formatShiftWhen } from './dateFormat.js';

export const STATUS_LABELS = {
  cleared: 'Cleared',
  pending: 'Pending',
  expired: 'Expired',
  not_used: 'Not used here',
};

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

export function statusLabel(status) {
  return STATUS_LABELS[status] || 'Pending';
}

function dateText(value) {
  return formatDateOnly(value) || value || '';
}

function shiftText(shift) {
  const when = shift.start_date ? formatShiftWhen(shift.start_date) : '';
  return when ? `${shift.title} (${when})` : shift.title;
}

/** Summary line: next step, then counts. */
export function renderSummary(container, data) {
  if (!container) return;
  container.replaceChildren();
  const gates = data.gates || [];
  const cleared = gates.filter((g) => g.status === 'cleared').length;
  const open = gates.filter((g) => g.status === 'pending' || g.status === 'expired').length;
  const next = data.summary && data.summary.next;

  const lead = el('p', 'gates-next');
  if (next) {
    lead.append(el('strong', null, `Next: ${next.label}. `), document.createTextNode(next.detail || ''));
  } else {
    lead.textContent = 'Nothing outstanding. Every gate in use here is cleared.';
  }
  container.append(lead);
  container.append(
    el('p', 'gates-counts', `${cleared} cleared, ${open} still to do. Shifts checked: next ${data.days} days.`)
  );
}

/** One row per gate, in the order a new volunteer meets them. */
export function renderGateList(list, data) {
  if (!list) return;
  list.replaceChildren();
  for (const gate of data.gates || []) {
    const li = el('li', `gate gate--${gate.status}`);
    li.dataset.gate = gate.key;

    const head = el('div', 'gate-head');
    head.append(el('h3', 'gate-name', gate.label));
    head.append(el('span', 'gate-status', statusLabel(gate.status)));
    li.append(head);

    if (gate.detail) li.append(el('p', 'gate-detail', gate.detail));

    if (gate.expires_on) {
      const exp = el('p', gate.expires_soon ? 'gate-expiry gate-expiry--soon' : 'gate-expiry');
      const word = gate.status === 'expired' ? 'Expired' : 'Expires';
      exp.textContent = `${word} ${dateText(gate.expires_on)}${gate.expires_soon ? ' (within 30 days)' : ''}`;
      li.append(exp);
    }

    const items = (gate.items || []).filter((i) => i && i.label);
    if (items.length > 1 || (items.length === 1 && items[0].label !== gate.label)) {
      const ul = el('ul', 'gate-items');
      for (const item of items) {
        const parts = [item.label, statusLabel(item.status).toLowerCase()];
        if (item.expires_on) parts.push(`${item.status === 'expired' ? 'expired' : 'until'} ${dateText(item.expires_on)}`);
        ul.append(el('li', null, parts.join(' · ')));
      }
      li.append(ul);
    }

    if (gate.blocked_shifts && gate.blocked_shifts.length) {
      const p = el('p', 'gate-blocks');
      const n = gate.blocked_shifts.length;
      p.textContent = `Blocks ${n} upcoming shift${n === 1 ? '' : 's'}: `;
      p.append(document.createTextNode(gate.blocked_shifts.slice(0, 5).map(shiftText).join('; ')));
      if (n > 5) p.append(document.createTextNode(`; and ${n - 5} more`));
      li.append(p);
    }
    list.append(li);
  }
}

export const GATE_LABELS = {
  induction: 'Induction',
  shadow_shift: 'Shadow shift',
  dog_handling: 'Dog handling',
  background_check: 'Background check',
  other: 'Other skill',
};

export function blockerText(blocker) {
  const why =
    blocker.reason === 'expired'
      ? 'expired'
      : blocker.reason === 'expires_before_shift'
        ? 'expires before the shift'
        : 'not recorded';
  const animal = blocker.animal_name ? ` for ${blocker.animal_name}` : '';
  return `${blocker.label}${animal}: ${why}`;
}

export { shiftText };
