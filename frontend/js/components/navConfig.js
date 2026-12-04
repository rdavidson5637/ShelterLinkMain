/**
 * Nav item lists and role filtering. Pure functions for unit tests.
 */

/**
 * Staff navigation (SL-NEXT-18): four top-level items, Today, Shifts,
 * Volunteers and Settings. Every other staff page sits under one of them.
 * The first item in each group is the group's own home page.
 * Nothing was removed when the old Manage / Insight lists were folded in.
 */
export const ADMIN_NAV = [
  {
    id: 'today',
    label: 'Today',
    href: '/pages/admin/dashboard.html',
    items: [
      { id: 'dashboard', label: 'Today', href: '/pages/admin/dashboard.html' },
      { id: 'day-sheet', label: 'Day sheet', href: '/pages/admin/day-sheet.html' },
      { id: 'sign-in-sheet', label: 'Sign-in sheet', href: '/pages/admin/sign-in-sheet.html' },
      { id: 'urgent-cover', label: 'Urgent cover', href: '/pages/admin/urgent-cover.html' },
      { id: 'animals', label: 'Animals', href: '/pages/admin/animals.html' },
      { id: 'care-gaps', label: 'Care gaps', href: '/pages/admin/care-gaps.html' },
      { id: 'fosters', label: 'Fosters', href: '/pages/admin/fosters.html' },
      { id: 'transport', label: 'Transport', href: '/pages/admin/transport.html' },
      { id: 'messages', label: 'Messages', href: '/pages/admin/threads.html' },
      { id: 'announcements', label: 'Announcements', href: '/pages/admin/announcements.html' },
    ],
  },
  {
    id: 'shifts',
    label: 'Shifts',
    href: '/pages/admin/opportunities.html',
    items: [
      { id: 'shifts', label: 'All shifts', href: '/pages/admin/opportunities.html' },
      { id: 'week-sheet', label: 'Week sheet', href: '/pages/admin/week-sheet.html' },
      { id: 'shift-patterns', label: 'Shift patterns', href: '/pages/admin/shift-patterns.html' },
      { id: 'closures', label: 'Closure dates', href: '/pages/admin/closures.html' },
      { id: 'groups', label: 'Group bookings', href: '/pages/admin/group-bookings.html' },
      { id: 'events', label: 'Shelter events', href: '/pages/admin/events.html' },
      { id: 'no-shows', label: 'No-show follow-up', href: '/pages/admin/no-shows.html' },
      { id: 'hours', label: 'Approve hours', href: '/pages/admin/approve-hours.html' },
      { id: 'mileage', label: 'Approve mileage', href: '/pages/admin/approve-mileage.html' },
      { id: 'hours-report', label: 'Hours by team', href: '/pages/admin/hours-report.html' },
    ],
  },
  {
    id: 'people',
    label: 'Volunteers',
    href: '/pages/admin/volunteers.html',
    items: [
      { id: 'volunteers', label: 'All volunteers', href: '/pages/admin/volunteers.html' },
      { id: 'applications', label: 'Applications', href: '/pages/admin/review-applications.html' },
      { id: 'onboarding', label: 'Onboarding', href: '/pages/admin/onboarding.html' },
      { id: 'induction', label: 'Induction checklist', href: '/pages/admin/induction.html' },
      { id: 'expiry', label: 'Checks expiring soon', href: '/pages/admin/expiry-dashboard.html' },
      { id: 'training-gates', label: 'Training gates', href: '/pages/admin/training-gates.html' },
      { id: 'qualifications', label: 'Skills', href: '/pages/admin/qualifications.html' },
      { id: 'training', label: 'Training modules', href: '/pages/admin/training.html', adminOnly: true },
      { id: 'resources', label: 'Resources', href: '/pages/admin/resources.html' },
      { id: 'feedback', label: 'Feedback', href: '/pages/admin/feedback.html' },
      { id: 'volunteer-checkins', label: 'Volunteer check-ins', href: '/pages/admin/volunteer-checkins.html' },
      { id: 'impact-report', label: 'Impact report', href: '/pages/admin/impact-report.html' },
    ],
  },
  {
    id: 'settings',
    label: 'Settings',
    href: '/pages/admin/security.html',
    items: [
      { id: 'security', label: 'Sign-in security', href: '/pages/admin/security.html' },
      { id: 'team', label: 'Team invites', href: '/pages/admin/team.html', adminOnly: true },
      { id: 'branding', label: 'Branding', href: '/pages/admin/branding.html', adminOnly: true },
      { id: 'custom-fields', label: 'Profile questions', href: '/pages/admin/custom-fields.html', adminOnly: true },
      { id: 'waivers', label: 'Waivers', href: '/pages/admin/waivers.html', adminOnly: true },
      { id: 'wishlist', label: 'Supplies wishlist', href: '/pages/admin/wishlist.html' },
      { id: 'email-previews', label: 'Email previews', href: '/pages/admin/email-previews.html', adminOnly: true },
      { id: 'reports', label: 'Reports', href: '/pages/admin/reports.html', adminOnly: true },
      { id: 'audit', label: 'Audit log', href: '/pages/admin/audit-log.html', adminOnly: true },
      { id: 'privacy', label: 'Privacy and GDPR', href: '/pages/admin/privacy.html', adminOnly: true },
      { id: 'staff-help', label: 'Staff help', href: '/pages/admin/help/index.html' },
      { id: 'staff-guide', label: 'Staff guide', href: '/pages/admin/staff-guide.html' },
    ],
  },
];

/** Every staff destination, flattened in navigation order. */
export const ADMIN_NAV_ITEMS = ADMIN_NAV.flatMap((group) => group.items);

/**
 * Groups visible to a role, each with its items filtered. A group whose
 * home page is admin-only for this role falls back to its first visible item.
 */
export function navGroupsForRole(role) {
  return ADMIN_NAV.map((group) => {
    const items = filterNavForRole(group.items, role);
    if (!items.length) return null;
    const home = items.some((item) => item.href === group.href) ? group.href : items[0].href;
    return { id: group.id, label: group.label, href: home, items };
  }).filter(Boolean);
}

/** True when the current page belongs to this group. */
export function groupContainsPath(group, pathname = '') {
  return (group?.items || []).some((item) => isCurrentPath(item.href, pathname));
}

/** Daily volunteer destinations — stay visible in the top bar. */
export const VOLUNTEER_PRIMARY = [
  { id: 'dashboard', label: 'My shifts', href: '/pages/volunteer/dashboard.html' },
  { id: 'browse', label: 'Find shifts', href: '/pages/volunteer/browse-shifts.html' },
  { id: 'calendar', label: 'Calendar', href: '/pages/volunteer/calendar.html' },
  { id: 'messages', label: 'Messages', href: '/pages/volunteer/messages.html' },
];

/** Lower-frequency destinations — grouped under More so the bar stays one row. */
export const VOLUNTEER_MORE = [
  { id: 'applications', label: 'Applications', href: '/pages/volunteer/my-applications.html' },
  { id: 'events', label: 'Events', href: '/pages/volunteer/events.html' },
  { id: 'hours', label: 'Hours', href: '/pages/volunteer/my-hours.html' },
  { id: 'impact', label: 'My impact', href: '/pages/volunteer/my-impact.html' },
  { id: 'mileage', label: 'Mileage', href: '/pages/volunteer/mileage.html' },
  { id: 'training', label: 'Training', href: '/pages/volunteer/training.html' },
  { id: 'training-gates', label: 'My gates', href: '/pages/volunteer/training-gates.html' },
  { id: 'resources', label: 'Resources', href: '/pages/volunteer/resources.html' },
  { id: 'foster', label: 'Foster', href: '/pages/volunteer/foster.html' },
  { id: 'transport', label: 'Transport', href: '/pages/volunteer/transport.html' },
  { id: 'profile', label: 'Profile', href: '/pages/volunteer/complete-profile.html' },
];

export const VOLUNTEER_NAV = [...VOLUNTEER_PRIMARY, ...VOLUNTEER_MORE];

/**
 * Filter nav items for a session role. Staff see a subset of admin items;
 * volunteers do not see admin destinations. Display-only: server guards remain.
 */
export function filterNavForRole(items, role) {
  const list = Array.isArray(items) ? items : [];
  if (role === 'admin') return list.slice();
  if (role === 'staff') return list.filter((item) => !item.adminOnly);
  return [];
}

export function isCurrentPath(href, pathname = '') {
  const file = String(href).split('/').pop();
  if (!file) return false;
  if (pathname.endsWith(`/${file}`) || pathname.endsWith(file)) return true;
  if (file === 'opportunities.html' && pathname.includes('create-opportunity.html')) {
    return true;
  }
  if (file === 'my-hours.html' && (pathname.includes('log-hours.html') || pathname.includes('certificate.html'))) {
    return true;
  }
  if (String(href).includes('/pages/admin/help/') && pathname.includes('/pages/admin/help/')) {
    return true;
  }
  return false;
}

export function volunteerMoreContainsPath(pathname = '') {
  return VOLUNTEER_MORE.some((item) => isCurrentPath(item.href, pathname));
}
