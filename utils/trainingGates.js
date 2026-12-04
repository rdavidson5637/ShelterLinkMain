'use strict';

/**
 * Training gates (SL-NEXT-23). Pure helpers, no database.
 *
 * A "gate" is something a volunteer has to clear before some shifts. This
 * module only READS the records the booking rules already use:
 *   - qualifications a shift requires (opportunity_qualifications), plus the
 *     qualification an animal on the shift requires (animals.requires_
 *     qualification_id). Booking refuses when the award is missing or its
 *     expires_at is before today (Qualification.findMissingOrExpired and
 *     Animal.findMissingQualificationsForUser).
 *   - the background check a shift requires (required_background_check_type).
 *     Booking refuses unless a check of exactly that type is 'clear' and
 *     still valid on the shift date (Vetting.assessRequiredCheck).
 *   - the induction checklist and shadow shift, for progress.
 *
 * Nothing here awards, clears, or loosens anything. `shiftBlockers` mirrors
 * the booking checks so the manager view lists exactly who booking would
 * refuse; it is never used to allow a booking.
 *
 * Four named gates, in the order a new volunteer usually meets them:
 *   induction        qualification named like "induct", else the checklist
 *   shadow_shift     qualification named like "shadow", else a completed
 *                    shadow shift or ticked shadow checklist item
 *   dog_handling     qualifications named like "dog"
 *   background_check AccessNI / DBS, named per shelter location (SL-NEXT-20)
 * Any other qualification an upcoming shift requires is listed as an extra
 * gate so nothing that blocks a shift is hidden.
 */

const { schemeName, checkTypeLabel } = require('./vettingScheme');

const GATE_KEYS = Object.freeze(['induction', 'shadow_shift', 'dog_handling', 'background_check']);

const GATE_PATTERNS = {
  induction: /induct/i,
  shadow_shift: /shadow/i,
  dog_handling: /\bdog/i,
};

const STATUS = Object.freeze({
  CLEARED: 'cleared',
  PENDING: 'pending',
  EXPIRED: 'expired',
  NOT_USED: 'not_used',
});

const EXPIRES_SOON_DAYS = 30;

function dateOnly(value) {
  if (!value) return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return value.toISOString().slice(0, 10);
  }
  const s = String(value).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

function addDays(isoDate, days) {
  const d = new Date(`${isoDate}T12:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + Number(days));
  return d.toISOString().slice(0, 10);
}

/** Which named gate a qualification belongs to, or null for "other". */
function gateKeyForQualification(name) {
  const text = String(name || '');
  for (const key of ['induction', 'shadow_shift', 'dog_handling']) {
    if (GATE_PATTERNS[key].test(text)) return key;
  }
  return null;
}

/**
 * Status of one qualification for one volunteer, using the booking rule:
 * missing, or expires_at before today, blocks.
 */
function qualificationStatus(qualificationId, heldById, today) {
  const award = heldById.get(Number(qualificationId));
  if (!award) return { status: STATUS.PENDING, expires_on: null, awarded_on: null };
  const expires = dateOnly(award.expires_at);
  if (expires && expires < today) {
    return { status: STATUS.EXPIRED, expires_on: expires, awarded_on: dateOnly(award.awarded_at) };
  }
  return { status: STATUS.CLEARED, expires_on: expires, awarded_on: dateOnly(award.awarded_at) };
}

function indexHeld(held = []) {
  const map = new Map();
  for (const row of held) map.set(Number(row.qualification_id), row);
  return map;
}

/** True when a clear check of exactly `checkType` is valid on `day`. */
function checkCovers(checks = [], checkType, day) {
  if (!checkType) return true;
  return checks.some(
    (c) =>
      c.check_type === checkType &&
      c.status === 'clear' &&
      (!dateOnly(c.expires_on) || dateOnly(c.expires_on) >= day)
  );
}

/**
 * Coverage day for a background check, as Vetting.shiftCoverageDay: the
 * shift's start date, or today when the start is missing or past.
 */
function coverDay(shift, today) {
  const start = dateOnly(shift && shift.start_date);
  if (!start || start < today) return today;
  return start;
}

/**
 * What would stop this volunteer booking this shift, using the same rules
 * as the booking path. Returns [] when nothing blocks.
 *   shift: { opportunity_id, start_date, required_background_check_type,
 *            required_qualifications: [{ id, name }],
 *            animal_qualifications: [{ id, name, animal_name }] }
 */
function shiftBlockers(shift, { heldById, checks = [], today, schemeKey = 'either' }) {
  const blockers = [];
  const seen = new Set();
  for (const req of shift.required_qualifications || []) {
    const id = Number(req.id);
    const st = qualificationStatus(id, heldById, today);
    if (st.status !== STATUS.CLEARED) {
      seen.add(id);
      blockers.push({
        kind: 'qualification',
        gate: gateKeyForQualification(req.name) || 'other',
        qualification_id: id,
        label: req.name,
        reason: st.status === STATUS.EXPIRED ? 'expired' : 'missing',
      });
    }
  }
  for (const req of shift.animal_qualifications || []) {
    const id = Number(req.id);
    if (seen.has(id)) continue;
    const st = qualificationStatus(id, heldById, today);
    if (st.status !== STATUS.CLEARED) {
      seen.add(id);
      blockers.push({
        kind: 'qualification',
        gate: gateKeyForQualification(req.name) || 'other',
        qualification_id: id,
        label: req.name,
        animal_name: req.animal_name || null,
        reason: st.status === STATUS.EXPIRED ? 'expired' : 'missing',
      });
    }
  }
  const checkType = shift.required_background_check_type || null;
  if (checkType) {
    const day = coverDay(shift, today);
    if (!checkCovers(checks, checkType, day)) {
      blockers.push({
        kind: 'background_check',
        gate: 'background_check',
        check_type: checkType,
        label: checkTypeLabel(checkType, schemeKey),
        reason: checkCovers(checks, checkType, today) ? 'expires_before_shift' : 'missing',
      });
    }
  }
  return blockers;
}

function shiftSummary(shift) {
  return {
    opportunity_id: Number(shift.opportunity_id),
    title: shift.title || 'Shift',
    start_date: shift.start_date ? String(shift.start_date instanceof Date ? shift.start_date.toISOString() : shift.start_date) : null,
  };
}

function worstStatus(statuses) {
  if (statuses.includes(STATUS.EXPIRED)) return STATUS.EXPIRED;
  if (statuses.includes(STATUS.PENDING)) return STATUS.PENDING;
  if (statuses.includes(STATUS.CLEARED)) return STATUS.CLEARED;
  return STATUS.NOT_USED;
}

function earliest(dates) {
  const list = dates.filter(Boolean).sort();
  return list.length ? list[0] : null;
}

/**
 * Background check gate. Shows the best clear check; pending when one is
 * requested or with staff; expired when the only checks have lapsed.
 */
function backgroundGate({ checks, schemeKey, today, requiredTypes }) {
  const name = schemeName(schemeKey);
  const valid = checks
    .filter((c) => c.status === 'clear' && (!dateOnly(c.expires_on) || dateOnly(c.expires_on) >= today))
    .sort((a, b) => String(dateOnly(b.expires_on) || '9999').localeCompare(String(dateOnly(a.expires_on) || '9999')));
  const inProgress = checks.filter((c) => ['requested', 'pending', 'flagged'].includes(c.status));
  const lapsed = checks.filter(
    (c) => c.status === 'expired' || (c.status === 'clear' && dateOnly(c.expires_on) && dateOnly(c.expires_on) < today)
  );
  const missingTypes = requiredTypes.filter((t) => !valid.some((c) => c.check_type === t));

  const gate = {
    key: 'background_check',
    label: `${name} check`,
    status: STATUS.NOT_USED,
    detail: '',
    expires_on: null,
    items: [],
  };

  for (const c of valid) {
    gate.items.push({
      label: checkTypeLabel(c.check_type, schemeKey),
      status: STATUS.CLEARED,
      expires_on: dateOnly(c.expires_on),
    });
  }
  for (const t of missingTypes) {
    gate.items.push({ label: checkTypeLabel(t, schemeKey), status: STATUS.PENDING, expires_on: null });
  }

  if (valid.length && !missingTypes.length) {
    gate.status = STATUS.CLEARED;
    gate.expires_on = earliest(valid.map((c) => dateOnly(c.expires_on)));
    gate.detail = gate.expires_on ? `Clear until ${gate.expires_on}.` : 'Clear. No expiry date on file.';
  } else if (inProgress.length) {
    gate.status = STATUS.PENDING;
    gate.detail = inProgress.some((c) => c.status === 'flagged')
      ? `The ${name} check is with staff.`
      : `The ${name} check has been requested and is not back yet.`;
  } else if (lapsed.length && !valid.length) {
    gate.status = STATUS.EXPIRED;
    gate.expires_on = dateOnly(lapsed.map((c) => dateOnly(c.expires_on)).filter(Boolean).sort().pop());
    gate.detail = `The ${name} check has expired. Staff will request a new one.`;
  } else if (missingTypes.length) {
    gate.status = STATUS.PENDING;
    gate.detail = `Some shifts need ${/^[AEIOU]/i.test(name) ? 'an' : 'a'} ${name} check. Staff request it; you do not apply yourself.`;
  } else {
    gate.detail = `No upcoming shift needs ${/^[AEIOU]/i.test(name) ? 'an' : 'a'} ${name} check yet.`;
  }
  return gate;
}

/**
 * Build the gate list for one volunteer.
 *
 * input:
 *   qualifications  all shelter qualifications [{ id, name }]
 *   held            this volunteer's awards [{ qualification_id, expires_at, awarded_at }]
 *   checks          this volunteer's background checks [{ check_type, status, expires_on }]
 *   induction       { total, done, next_item } non-shadow checklist items
 *   shadow          { checklist_total, checklist_done, completed, booked_date }
 *   shifts          upcoming shifts with requirements (see shiftBlockers)
 *   schemeKey       'accessni' | 'dbs' | 'either'
 *   today           'YYYY-MM-DD'
 */
function buildVolunteerGates({
  qualifications = [],
  held = [],
  checks = [],
  induction = { total: 0, done: 0, next_item: null },
  shadow = { checklist_total: 0, checklist_done: 0, completed: 0, booked_date: null },
  shifts = [],
  schemeKey = 'either',
  today,
}) {
  const day = dateOnly(today) || dateOnly(new Date());
  const soon = addDays(day, EXPIRES_SOON_DAYS);
  const heldById = indexHeld(held);

  // Which shifts each gate blocks, using the booking rules.
  const blocked = [];
  for (const shift of shifts) {
    const blockers = shiftBlockers(shift, { heldById, checks, today: day, schemeKey });
    if (blockers.length) blocked.push({ ...shiftSummary(shift), blockers });
  }
  const blockedByGate = new Map();
  for (const shift of blocked) {
    for (const b of shift.blockers) {
      const list = blockedByGate.get(b.gate) || [];
      if (!list.some((s) => s.opportunity_id === shift.opportunity_id)) list.push(shift);
      blockedByGate.set(b.gate, list);
    }
  }

  // Qualifications required by an upcoming shift, by id.
  const requiredIds = new Set();
  for (const shift of shifts) {
    for (const q of shift.required_qualifications || []) requiredIds.add(Number(q.id));
    for (const q of shift.animal_qualifications || []) requiredIds.add(Number(q.id));
  }

  const qualsByGate = { induction: [], shadow_shift: [], dog_handling: [], other: [] };
  for (const q of qualifications) {
    const key = gateKeyForQualification(q.name);
    if (key) qualsByGate[key].push(q);
    else if (requiredIds.has(Number(q.id)) || heldById.has(Number(q.id))) qualsByGate.other.push(q);
  }

  function qualItems(list) {
    return list.map((q) => {
      const st = qualificationStatus(q.id, heldById, day);
      return { label: q.name, qualification_id: Number(q.id), ...st };
    });
  }

  function fromQualifications(key, label, list, fallback) {
    const items = qualItems(list);
    const gate = { key, label, status: STATUS.NOT_USED, detail: '', expires_on: null, items };
    if (items.length) {
      gate.status = worstStatus(items.map((i) => i.status));
      gate.expires_on = earliest(items.filter((i) => i.status === STATUS.CLEARED).map((i) => i.expires_on));
      if (gate.status === STATUS.CLEARED) {
        gate.detail = gate.expires_on ? `Cleared. Valid until ${gate.expires_on}.` : 'Cleared. Does not expire.';
      } else if (gate.status === STATUS.EXPIRED) {
        gate.expires_on = items
          .filter((i) => i.status === STATUS.EXPIRED)
          .map((i) => i.expires_on)
          .sort()
          .pop() || null;
        const lapsed = items.filter((i) => i.status === STATUS.EXPIRED).map((i) => i.label);
        gate.detail = `Expired: ${lapsed.join(', ')}. Ask staff about a refresher.`;
      } else {
        const missing = items.filter((i) => i.status === STATUS.PENDING).map((i) => i.label);
        gate.detail = `Not yet recorded: ${missing.join(', ')}.`;
      }
      return gate;
    }
    return fallback ? fallback(gate) : gate;
  }

  const gates = [];

  gates.push(
    fromQualifications('induction', 'Induction', qualsByGate.induction, (gate) => {
      const total = Number(induction.total) || 0;
      const done = Math.min(Number(induction.done) || 0, total);
      if (!total) {
        gate.detail = 'This shelter has no induction checklist set up.';
        return gate;
      }
      gate.items = [{ label: `Checklist items ticked: ${done} of ${total}`, status: done >= total ? STATUS.CLEARED : STATUS.PENDING, expires_on: null }];
      if (done >= total) {
        gate.status = STATUS.CLEARED;
        gate.detail = 'Induction checklist complete. Does not expire.';
      } else {
        gate.status = STATUS.PENDING;
        gate.detail = induction.next_item
          ? `${done} of ${total} done. Next: ${induction.next_item}.`
          : `${done} of ${total} done.`;
      }
      return gate;
    })
  );

  gates.push(
    fromQualifications('shadow_shift', 'Shadow shift', qualsByGate.shadow_shift, (gate) => {
      const checklistTotal = Number(shadow.checklist_total) || 0;
      const checklistDone = Number(shadow.checklist_done) || 0;
      const completed = Number(shadow.completed) || 0;
      if (completed > 0 || (checklistTotal > 0 && checklistDone >= checklistTotal)) {
        gate.status = STATUS.CLEARED;
        gate.detail = 'Shadow shift done. Does not expire.';
      } else if (shadow.booked_date) {
        gate.status = STATUS.PENDING;
        gate.detail = `Shadow shift booked for ${dateOnly(shadow.booked_date) || 'a date to be confirmed'}.`;
      } else if (checklistTotal > 0) {
        gate.status = STATUS.PENDING;
        gate.detail = 'Book a shadow shift with an experienced volunteer.';
      } else {
        gate.detail = 'This shelter does not track shadow shifts.';
      }
      return gate;
    })
  );

  gates.push(
    fromQualifications('dog_handling', 'Dog handling', qualsByGate.dog_handling, (gate) => {
      gate.detail = 'This shelter has no dog-handling qualification set up.';
      return gate;
    })
  );

  const requiredTypes = [
    ...new Set(shifts.map((s) => s.required_background_check_type).filter(Boolean)),
  ];
  gates.push(backgroundGate({ checks, schemeKey, today: day, requiredTypes }));

  if (qualsByGate.other.length) {
    gates.push(fromQualifications('other', 'Other shift skills', qualsByGate.other));
  }

  for (const gate of gates) {
    const list = blockedByGate.get(gate.key) || [];
    gate.blocked_shifts = list.map((s) => ({
      opportunity_id: s.opportunity_id,
      title: s.title,
      start_date: s.start_date,
    }));
    gate.expires_soon = Boolean(
      gate.status === STATUS.CLEARED && gate.expires_on && gate.expires_on <= soon
    );
    // A gate that blocks a shift is never shown as "not used".
    if (gate.blocked_shifts.length && gate.status === STATUS.NOT_USED) gate.status = STATUS.PENDING;
  }

  const cleared = gates.filter((g) => g.status === STATUS.CLEARED);
  const pending = gates.filter((g) => g.status === STATUS.PENDING || g.status === STATUS.EXPIRED);
  // Next: the first gate in order that blocks a shift, else the first pending.
  const next = pending.find((g) => g.blocked_shifts.length) || pending[0] || null;

  return {
    today: day,
    scheme: schemeName(schemeKey),
    gates,
    summary: {
      cleared: cleared.map((g) => g.key),
      pending: pending.map((g) => g.key),
      next: next ? { key: next.key, label: next.label, detail: next.detail } : null,
      expiring_soon: gates.filter((g) => g.expires_soon).map((g) => ({ key: g.key, expires_on: g.expires_on })),
    },
    blocked_shifts: blocked,
  };
}

/**
 * Manager view: every volunteer who is blocked from at least one upcoming
 * shift, and which shifts, with the gate that blocks each one.
 *   volunteers: [{ user_id, name, held: [...], checks: [...] }]
 */
function buildBlockedRoster({ volunteers = [], shifts = [], schemeKey = 'either', today }) {
  const day = dateOnly(today) || dateOnly(new Date());
  const rows = [];
  const byShift = new Map();
  for (const v of volunteers) {
    const heldById = indexHeld(v.held || []);
    const blocked = [];
    for (const shift of shifts) {
      const blockers = shiftBlockers(shift, { heldById, checks: v.checks || [], today: day, schemeKey });
      if (!blockers.length) continue;
      blocked.push({ ...shiftSummary(shift), blockers });
      const s = byShift.get(Number(shift.opportunity_id)) || { ...shiftSummary(shift), blocked_count: 0 };
      s.blocked_count += 1;
      byShift.set(Number(shift.opportunity_id), s);
    }
    if (!blocked.length) continue;
    const gates = [...new Set(blocked.flatMap((s) => s.blockers.map((b) => b.gate)))];
    rows.push({
      user_id: Number(v.user_id),
      name: v.name,
      blocked_shift_count: blocked.length,
      gates: GATE_KEYS.concat(['other']).filter((k) => gates.includes(k)),
      shifts: blocked,
      href: `/pages/admin/training-gates.html?user=${encodeURIComponent(v.user_id)}`,
    });
  }
  rows.sort((a, b) => b.blocked_shift_count - a.blocked_shift_count || String(a.name).localeCompare(String(b.name)));
  return {
    today: day,
    scheme: schemeName(schemeKey),
    shifts_checked: shifts.length,
    volunteers_checked: volunteers.length,
    volunteers: rows,
    shifts: [...byShift.values()].sort((a, b) => String(a.start_date).localeCompare(String(b.start_date))),
  };
}

module.exports = {
  GATE_KEYS,
  STATUS,
  EXPIRES_SOON_DAYS,
  gateKeyForQualification,
  qualificationStatus,
  checkCovers,
  coverDay,
  shiftBlockers,
  buildVolunteerGates,
  buildBlockedRoster,
  dateOnly,
  addDays,
};
