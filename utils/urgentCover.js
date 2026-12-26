'use strict';

/**
 * Pure urgent-cover card rules and formatting (SL-NEXT-14).
 *
 * Guardrails:
 * - Every urgent-cover card MUST name at least one required qualification.
 *   Untargeted shifts are never shown as urgent-cover cards and never broadcast
 *   to all volunteers.
 * - A card stays active only while the shift is open, upcoming, not on a closed
 *   shelter day, and has at least one unfilled place (spots_filled < max_volunteers).
 *   The moment the shift is filled, it disappears automatically.
 */

const Qualification = require('../models/Qualification');
const { shiftInstant } = require('./shelterTime');

function toDateOnly(value) {
  if (!value) return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return value.toISOString().slice(0, 10);
  }
  const s = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

function parseDate(value) {
  if (!value) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  const s = String(value).trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/);
  if (m && !/[zZ]|[+-]\d{2}:?\d{2}$/.test(s)) {
    const [, y, mo, da, hh = '0', mi = '0', se = '0'] = m;
    const d = new Date(Number(y), Number(mo) - 1, Number(da), Number(hh), Number(mi), Number(se));
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Number of volunteers still needed on a capped shift.
 * Returns 0 when full or when no positive capacity cap is set.
 */
function placesNeeded(opportunity) {
  if (!opportunity) return 0;
  const rawMax = opportunity.max_volunteers ?? opportunity.maxVolunteers;
  if (rawMax == null || rawMax === '') return 0;
  const max = Number(rawMax);
  if (!Number.isFinite(max) || max <= 0) return 0;
  const filled = Array.isArray(opportunity.volunteers)
    ? opportunity.volunteers.length
    : Math.max(0, Number(opportunity.spots_filled ?? opportunity.spotsFilled ?? 0) || 0);
  return Math.max(0, Math.floor(max) - Math.floor(filled));
}

function isUpcomingShift(opportunity, now = new Date()) {
  if (!opportunity) return false;
  const end = opportunity.end_date || opportunity.start_date;
  if (!end) return true;
  const endDate = shiftInstant(end);
  if (!endDate) return true;
  return endDate.getTime() >= now.getTime() - 60 * 60 * 1000;
}

function normalizeRequiredQualifications(opportunity) {
  const raw = Array.isArray(opportunity?.required_qualifications)
    ? opportunity.required_qualifications
    : [];
  const seen = new Set();
  const out = [];
  for (const q of raw) {
    const id = Number(q?.id ?? q?.qualification_id);
    const name = String(q?.name || '').trim();
    if (!Number.isFinite(id) || id <= 0 || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name: name || `Qualification #${id}` });
  }
  return out;
}

/**
 * True only when the opportunity is an active, qualification-targeted
 * urgent-cover card that still needs at least one volunteer.
 */
function isActiveUrgentCoverCard(opportunity, now = new Date()) {
  if (!opportunity) return false;
  if (!Number(opportunity.is_urgent)) return false;
  if (String(opportunity.status || '').toLowerCase() !== 'open') return false;
  if (opportunity.closed_reason) return false;
  if (!isUpcomingShift(opportunity, now)) return false;
  if (placesNeeded(opportunity) < 1) return false;
  const required = normalizeRequiredQualifications(opportunity);
  if (required.length === 0) return false;
  return true;
}

/**
 * Check whether a volunteer qualifies to see and claim a specific urgent-cover card.
 * Enforces:
 * - Card is active & has >= 1 required qualification
 * - Volunteer has not already applied
 * - Volunteer holds every required qualification (valid today AND on shift date)
 * - Volunteer holds any animal-specific qualification required on the shift
 */
function isVolunteerQualifiedForCard(
  opportunity,
  heldQualifications = [],
  { now = new Date(), appliedOpportunityIds = null } = {}
) {
  if (!isActiveUrgentCoverCard(opportunity, now)) return false;

  const oppId = Number(opportunity.opportunity_id ?? opportunity.id);
  if (appliedOpportunityIds) {
    if (appliedOpportunityIds instanceof Set) {
      if (appliedOpportunityIds.has(oppId) || appliedOpportunityIds.has(String(oppId))) {
        return false;
      }
    } else if (Array.isArray(appliedOpportunityIds)) {
      if (appliedOpportunityIds.some((id) => Number(id) === oppId)) return false;
    }
  }

  const required = normalizeRequiredQualifications(opportunity);
  const held = Array.isArray(heldQualifications) ? heldQualifications : [];
  const todayDay = toDateOnly(now);
  const shiftDay = toDateOnly(opportunity.start_date) || todayDay;

  if (Qualification.findMissingOrExpired(required, held, todayDay).length > 0) {
    return false;
  }
  if (shiftDay && shiftDay > todayDay) {
    if (Qualification.findMissingOrExpired(required, held, shiftDay).length > 0) {
      return false;
    }
  }

  const animals = Array.isArray(opportunity.animals) ? opportunity.animals : [];
  const animalRequired = [];
  for (const animal of animals) {
    const qid = Number(animal?.requires_qualification_id);
    if (Number.isFinite(qid) && qid > 0) {
      animalRequired.push({
        id: qid,
        name: animal.requires_qualification_name || `Qualification #${qid}`,
      });
    }
  }
  if (animalRequired.length > 0) {
    if (Qualification.findMissingOrExpired(animalRequired, held, todayDay).length > 0) {
      return false;
    }
    if (shiftDay && shiftDay > todayDay) {
      if (Qualification.findMissingOrExpired(animalRequired, held, shiftDay).length > 0) {
        return false;
      }
    }
  }

  return true;
}

function formatShortTime12h(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return '';
  const hours24 = date.getHours();
  const minutes = date.getMinutes();
  const suffix = hours24 >= 12 ? 'pm' : 'am';
  const hours12 = hours24 % 12 === 0 ? 12 : hours24 % 12;
  if (minutes === 0) return `${hours12}${suffix}`;
  return `${hours12}:${String(minutes).padStart(2, '0')}${suffix}`;
}

function formatPlainDay(date, now = new Date()) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return '';
  const startOfDate = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const startOfNow = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const dayDiff = Math.round((startOfDate - startOfNow) / 86400000);
  if (dayDiff === 0) return 'Today';
  if (dayDiff === 1) return 'Tomorrow';
  if (dayDiff >= 2 && dayDiff <= 6) {
    return date.toLocaleDateString('en-GB', { weekday: 'long' });
  }
  const opts = { weekday: 'short', day: 'numeric', month: 'short' };
  if (date.getFullYear() !== now.getFullYear()) opts.year = 'numeric';
  return date.toLocaleDateString('en-GB', opts);
}

function formatNeedPhrase(count) {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  return `need ${n} ${n === 1 ? 'person' : 'people'}`;
}

function formatQualificationTargetPhrase(qualifications = []) {
  const names = (Array.isArray(qualifications) ? qualifications : [])
    .map((q) => (typeof q === 'string' ? q : q?.name))
    .map((s) => String(s || '').trim())
    .filter(Boolean);
  if (!names.length) return '';
  return `${names.join(' + ')} only`;
}

/**
 * Plain human summary naming time, job, number needed, and required qualification,
 * e.g. "Saturday 9am, Morning Dog Walking, need 2 people, Dog Walking Level 1 only".
 */
function formatUrgentCoverSummary(opportunity, now = new Date()) {
  const start = parseDate(opportunity?.start_date);
  const whenParts = [];
  if (start) {
    const day = formatPlainDay(start, now);
    const time = formatShortTime12h(start);
    if (day && time) whenParts.push(`${day} ${time}`);
    else if (day) whenParts.push(day);
  }
  const job = String(opportunity?.title || 'Shift').trim();
  const needed = placesNeeded(opportunity);
  const qualPhrase = formatQualificationTargetPhrase(
    normalizeRequiredQualifications(opportunity)
  );

  const parts = [];
  if (whenParts.length) parts.push(whenParts[0]);
  if (job) parts.push(job);
  if (needed > 0) parts.push(formatNeedPhrase(needed));
  if (qualPhrase) parts.push(qualPhrase);
  return parts.join(', ');
}

function formatUrgentCoverCard(opportunity, now = new Date()) {
  const oppId = Number(opportunity.opportunity_id ?? opportunity.id);
  const required = normalizeRequiredQualifications(opportunity);
  const filled = Array.isArray(opportunity.volunteers)
    ? opportunity.volunteers.length
    : Math.max(0, Number(opportunity.spots_filled ?? opportunity.spotsFilled ?? 0) || 0);
  const max = Number(opportunity.max_volunteers ?? opportunity.maxVolunteers) || 0;
  const needed = placesNeeded(opportunity);

  return {
    id: oppId,
    opportunity_id: oppId,
    title: opportunity.title || 'Shift',
    location: opportunity.location || '',
    start_date: opportunity.start_date || null,
    end_date: opportunity.end_date || null,
    max_volunteers: max,
    spots_filled: filled,
    places_needed: needed,
    is_urgent: true,
    urgent_flagged_at: opportunity.urgent_flagged_at || null,
    required_qualifications: required,
    qualification_names: required.map((q) => q.name),
    summary_line: formatUrgentCoverSummary(
      { ...opportunity, required_qualifications: required },
      now
    ),
  };
}

module.exports = {
  placesNeeded,
  isUpcomingShift,
  normalizeRequiredQualifications,
  isActiveUrgentCoverCard,
  isVolunteerQualifiedForCard,
  formatShortTime12h,
  formatPlainDay,
  formatNeedPhrase,
  formatQualificationTargetPhrase,
  formatUrgentCoverSummary,
  formatUrgentCoverCard,
};
