/**
 * Empty-state copy for staff lists (SL-NEXT-18). Each one names the next
 * action in its first line and shows the button for it. Pure data plus the
 * shared HTML builder, so the wording is unit-tested in one place.
 */
import { emptyStateHtml, emptyStateNode } from './listState.js';

export const ADD_SHIFT_HREF = '/pages/admin/create-opportunity.html';
export const COPY_LAST_WEEK_HREF = '/pages/admin/week-sheet.html?copy=last#weekCopySection';
export const INVITE_VOLUNTEER_HREF = '/pages/admin/volunteers.html?invite=1#addVolunteerSection';

export const NO_SHIFTS_THIS_WEEK = {
  title: "No open shifts this week. Add a shift, or copy last week's rota.",
  actions: [
    { label: 'Add a shift', href: ADD_SHIFT_HREF },
    { label: "Copy last week's rota", href: COPY_LAST_WEEK_HREF },
  ],
};

export const NO_VOLUNTEERS_YET = {
  title: 'No volunteers yet. Invite your first volunteer.',
  actions: [{ label: 'Invite a volunteer', href: INVITE_VOLUNTEER_HREF }],
};

/** Admin Shifts list. A "closed" filter gets its own way back. */
export function shiftsEmptyState(statusFilter = '') {
  if (statusFilter === 'closed') {
    return {
      title: 'No closed shifts. Show every shift to add or copy one.',
      actions: [{ label: 'Show all shifts', href: '/pages/admin/opportunities.html' }],
    };
  }
  return NO_SHIFTS_THIS_WEEK;
}

/** Volunteer directory. Filters that hide everyone get a clear-filters button. */
export function volunteersEmptyState({ hasVolunteers = false } = {}) {
  if (hasVolunteers) {
    return {
      title: 'No volunteers match these filters. Clear them to see everyone.',
      actions: [{ label: 'Clear filters', id: 'clearVolunteerFilters' }],
    };
  }
  return NO_VOLUNTEERS_YET;
}

export function shiftsEmptyStateHtml(statusFilter) {
  return emptyStateHtml(shiftsEmptyState(statusFilter));
}

export function volunteersEmptyStateHtml(options) {
  return emptyStateHtml(volunteersEmptyState(options));
}

export { emptyStateHtml, emptyStateNode };
