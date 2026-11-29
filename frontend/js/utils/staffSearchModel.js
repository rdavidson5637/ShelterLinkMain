/**
 * Pure formatting, grouping, and keyboard-navigation helpers for staff search
 * (SL-DAY-26). Kept free of browser globals so unit tests can import directly.
 */

export const MIN_QUERY_LENGTH = 2;
export const DEBOUNCE_MS = 180;

export const GROUP_ORDER = ['volunteers', 'shifts', 'animals', 'events'];

export const GROUP_LABELS = {
  volunteers: 'Volunteers',
  shifts: 'Shifts',
  animals: 'Animals',
  events: 'Events',
};

const SPECIES_LABELS = {
  dog: 'Dog',
  cat: 'Cat',
  small_animal: 'Small animal',
  other: 'Other',
};

const STATUS_LABELS = {
  open: 'Open',
  closed: 'Closed',
  cancelled: 'Cancelled',
  completed: 'Completed',
  available: 'Available',
  reserved: 'Reserved',
  adopted: 'Adopted',
  foster: 'Foster',
  medical: 'Medical',
  not_for_rehoming: 'Not for rehoming',
  upcoming: 'Upcoming',
  past: 'Past',
  archived: 'Archived',
};

export function formatStatusWord(status) {
  if (!status) return '';
  const key = String(status).toLowerCase();
  return STATUS_LABELS[key] || key.replace(/_/g, ' ');
}

export function formatShortDateTime(value) {
  if (!value) return '';
  const text = String(value).trim();
  const match = text.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/);
  if (!match) return text.slice(0, 16);
  const [, year, month, day, hh, mm] = match;
  const datePart = `${year}-${month}-${day}`;
  return hh && mm ? `${datePart} ${hh}:${mm}` : datePart;
}

export function formatItemTitle(groupKey, item) {
  if (!item) return '';
  if (groupKey === 'volunteers') return item.name || item.email || 'Volunteer';
  if (groupKey === 'animals') return item.name || 'Animal';
  return item.title || (groupKey === 'events' ? 'Event' : 'Shift');
}

export function formatItemMeta(groupKey, item) {
  if (!item) return '';
  if (groupKey === 'volunteers') {
    const parts = [];
    if (item.email) parts.push(item.email);
    else if (item.phone) parts.push(item.phone);
    if (item.approved === false) parts.push('Pending approval');
    if (item.away_until) parts.push(`Away until ${item.away_until}`);
    return parts.join(' · ');
  }
  if (groupKey === 'shifts') {
    const parts = [];
    const when = formatShortDateTime(item.start_date);
    if (when) parts.push(when);
    if (item.location) parts.push(item.location);
    if (item.is_urgent) parts.push('Urgent');
    if (item.status && item.status !== 'open') parts.push(formatStatusWord(item.status));
    return parts.join(' · ');
  }
  if (groupKey === 'animals') {
    const parts = [];
    const species = SPECIES_LABELS[String(item.species || '').toLowerCase()] || item.species || '';
    if (species && item.breed) parts.push(`${species}, ${item.breed}`);
    else if (species) parts.push(species);
    else if (item.breed) parts.push(item.breed);
    if (item.kennel_ref) parts.push(`Kennel ${item.kennel_ref}`);
    if (item.status) parts.push(formatStatusWord(item.status));
    return parts.join(' · ');
  }
  if (groupKey === 'events') {
    const parts = [];
    if (item.event_date) parts.push(String(item.event_date).slice(0, 10));
    if (item.location) parts.push(item.location);
    if (item.status && item.status !== 'upcoming') parts.push(formatStatusWord(item.status));
    return parts.join(' · ');
  }
  return '';
}

export function defaultHrefForItem(groupKey, item) {
  if (item && typeof item.href === 'string' && item.href.startsWith('/pages/admin/')) {
    return item.href;
  }
  const id = Number(item && item.id);
  const valid = Number.isInteger(id) && id > 0;
  if (groupKey === 'volunteers') {
    return valid ? `/pages/admin/volunteers.html?user=${id}` : '/pages/admin/volunteers.html';
  }
  if (groupKey === 'shifts') {
    return valid
      ? `/pages/admin/opportunities.html?opportunity=${id}`
      : '/pages/admin/opportunities.html';
  }
  if (groupKey === 'animals') {
    return valid ? `/pages/admin/animals.html?animal=${id}` : '/pages/admin/animals.html';
  }
  if (groupKey === 'events') {
    return valid ? `/pages/admin/events.html?event=${id}` : '/pages/admin/events.html';
  }
  return '/pages/admin/dashboard.html';
}

/**
 * Group non-empty search results in plain, deterministic order and assign
 * sequential option IDs for keyboard ArrowUp/ArrowDown navigation.
 */
export function flattenResultGroups(groups = {}) {
  const sections = [];
  const items = [];

  for (const key of GROUP_ORDER) {
    const rawList = Array.isArray(groups && groups[key]) ? groups[key] : [];
    if (!rawList.length) continue;
    const mapped = rawList.map((raw) => {
      const index = items.length;
      const entry = {
        index,
        optionId: `staff-search-opt-${index}`,
        groupKey: key,
        title: formatItemTitle(key, raw),
        meta: formatItemMeta(key, raw),
        href: defaultHrefForItem(key, raw),
      };
      items.push(entry);
      return entry;
    });
    sections.push({
      key,
      label: GROUP_LABELS[key] || key,
      items: mapped,
    });
  }

  return { sections, items };
}

/**
 * Pure keyboard highlight transition for listbox navigation.
 */
export function nextActiveIndex(currentIndex, key, total) {
  if (!Number.isInteger(total) || total <= 0) return -1;
  if (key === 'ArrowDown') {
    if (currentIndex < 0 || currentIndex >= total - 1) return 0;
    return currentIndex + 1;
  }
  if (key === 'ArrowUp') {
    if (currentIndex <= 0) return total - 1;
    return currentIndex - 1;
  }
  return currentIndex;
}

export function isTypingTarget(target) {
  if (!target) return false;
  const tag = String(target.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
  if (target.isContentEditable) return true;
  return false;
}

export function isStaffRole(role) {
  return role === 'staff' || role === 'admin';
}
