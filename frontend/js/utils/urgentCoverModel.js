/**
 * Pure urgent-cover card view-model helpers (SL-NEXT-14).
 * Zero DOM dependency so every targeting and formatting rule is unit-tested.
 */

import { parseShiftDate } from './dateFormat.js';
import { formatPlainDay, formatShortTime12h } from './myShiftsModel.js';
import { getMissingSkills } from './shiftSkills.js';

/**
 * Number of volunteers still needed on a shift.
 * Uses explicit `places_needed` when provided by the API, otherwise computes
 * `max_volunteers - spots_filled`. Returns 0 when full or uncapped.
 */
export function getPlacesNeeded(card) {
  if (!card) return 0;
  if (card.places_needed != null && card.places_needed !== '') {
    const n = Number(card.places_needed);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  }
  const rawMax = card.max_volunteers ?? card.maxVolunteers;
  if (rawMax == null || rawMax === '') return 0;
  const max = Number(rawMax);
  if (!Number.isFinite(max) || max <= 0) return 0;
  const filled = Math.max(0, Number(card.spots_filled ?? card.spotsFilled ?? 0) || 0);
  return Math.max(0, Math.floor(max) - Math.floor(filled));
}

export function normalizeCardQualifications(card) {
  const list = Array.isArray(card?.required_qualifications)
    ? card.required_qualifications
    : [];
  const seen = new Set();
  const out = [];
  for (const q of list) {
    const id = Number(q?.id ?? q?.qualification_id);
    const name = String(q?.name || '').trim();
    if (!Number.isFinite(id) || id <= 0 || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name: name || `Qualification #${id}` });
  }
  return out;
}

export function formatNeedCount(count) {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  return `Need ${n} ${n === 1 ? 'person' : 'people'}`;
}

export function formatQualificationRule(qualifications = []) {
  const names = (Array.isArray(qualifications) ? qualifications : [])
    .map((q) => (typeof q === 'string' ? q : q?.name))
    .map((s) => String(s || '').trim())
    .filter(Boolean);
  if (!names.length) return '';
  return `${names.join(' + ')} only`;
}

/**
 * Plain human card line naming time, job, number needed, and required
 * qualification, e.g.
 * "Saturday 9am, Kennels, need 2 people, Dog Walking Level 1 only".
 */
export function formatUrgentCoverHeadline(card, now = new Date()) {
  if (!card) return '';
  const start = parseShiftDate(card.start_date);
  let when = '';
  if (start) {
    const day = formatPlainDay(start, now);
    const time = formatShortTime12h(start);
    when = [day, time].filter(Boolean).join(' ');
  }
  const job = String(card.title || 'Shift').trim();
  const needed = getPlacesNeeded(card);
  const needPart = needed > 0 ? `need ${needed} ${needed === 1 ? 'person' : 'people'}` : '';
  const quals = normalizeCardQualifications(card);
  const qualNames = quals.length
    ? quals.map((q) => q.name)
    : Array.isArray(card.qualification_names)
      ? card.qualification_names
      : [];
  const qualPart = formatQualificationRule(qualNames);

  return [when, job, needPart, qualPart].filter(Boolean).join(', ');
}

/**
 * Client-side defence-in-depth filter matching backend targeting rules:
 * - urgent, open, upcoming, not closed day
 * - still needs at least 1 volunteer (disappears once filled)
 * - has >= 1 required qualification (never shown untargeted)
 * - volunteer has not already applied
 * - volunteer holds every required qualification (non-expired)
 */
export function filterActiveUrgentCards(
  cards = [],
  { heldQualifications = [], appliedOpportunityIds = [], now = new Date() } = {}
) {
  const list = Array.isArray(cards) ? cards : [];
  const held = Array.isArray(heldQualifications) ? heldQualifications : [];
  const appliedSet = new Set(Array.from(appliedOpportunityIds || [], (id) => String(id)));

  return list
    .filter((card) => {
      if (!card) return false;
      const oppId = card.opportunity_id ?? card.id;
      if (oppId == null) return false;
      if (appliedSet.has(String(oppId))) return false;
      if (!Boolean(Number(card.is_urgent ?? 1))) return false;
      if (card.status && String(card.status).toLowerCase() !== 'open') return false;
      if (card.closed_reason) return false;
      if (getPlacesNeeded(card) < 1) return false;

      const required = normalizeCardQualifications(card);
      if (!required.length) return false;

      if (getMissingSkills(required, held, now).length > 0) return false;
      const shiftStart = parseShiftDate(card.start_date);
      if (shiftStart && shiftStart.getTime() > now.getTime()) {
        if (getMissingSkills(required, held, shiftStart).length > 0) return false;
      }
      return true;
    })
    .map((card) => {
      const oppId = card.opportunity_id ?? card.id;
      const required = normalizeCardQualifications(card);
      const needed = getPlacesNeeded(card);
      return {
        ...card,
        id: oppId,
        opportunity_id: oppId,
        places_needed: needed,
        required_qualifications: required,
        qualification_rule: formatQualificationRule(required),
        need_label: formatNeedCount(needed),
        headline: formatUrgentCoverHeadline(
          { ...card, places_needed: needed, required_qualifications: required },
          now
        ),
      };
    });
}

/**
 * Build a live preview card object from the manager composer inputs.
 */
export function buildUrgentCoverPreview({
  title = '',
  location = '',
  startDate = '',
  endDate = '',
  placesNeeded = 1,
  qualifications = [],
  now = new Date(),
} = {}) {
  const cleanTitle = String(title || '').trim() || 'Shift job';
  const cleanLocation = String(location || '').trim();
  const needed = Math.max(1, Math.min(100, Math.floor(Number(placesNeeded) || 1)));
  const quals = (Array.isArray(qualifications) ? qualifications : [])
    .map((q) => ({
      id: Number(q?.id ?? q?.qualification_id) || 0,
      name: String(typeof q === 'string' ? q : q?.name || '').trim(),
    }))
    .filter((q) => q.name);

  const card = {
    title: cleanTitle,
    location: cleanLocation,
    start_date: startDate || null,
    end_date: endDate || null,
    places_needed: needed,
    required_qualifications: quals,
    qualification_names: quals.map((q) => q.name),
  };

  return {
    title: cleanTitle,
    location: cleanLocation,
    places_needed: needed,
    need_label: formatNeedCount(needed),
    qualification_rule: quals.length
      ? formatQualificationRule(quals)
      : 'Select a required qualification',
    has_qualification: quals.length > 0,
    headline: formatUrgentCoverHeadline(card, now),
  };
}
