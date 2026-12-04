/**
 * Landing page hero photography and 5-minute guide helpers (SL-NEXT-15).
 *
 * Keeps the landing page truthful in both live and demo modes:
 * - A real shelter photo is rendered ONLY when written permission is confirmed,
 *   a credit line is present, and the source is a safe local shelter image path.
 * - Otherwise, renders a compact editorial note stating whose photo is coming
 *   and when (never a stock photo, never an empty placeholder box).
 * - The 3-step "Try it in 5 minutes" guide matches the live and demo flows
 *   (see today's cover, claim a shift, check in).
 */

export const DEFAULT_PHOTO_WHEN = 'before launch (planned Q1 2027)';

export function isSafeLocalImageUrl(value) {
  const src = String(value || '').trim();
  if (!src) return false;
  if (/[\s"'()<>\\]/.test(src)) return false;
  if (src.includes('..')) return false;
  return (
    /^\/public\/images\/[a-zA-Z0-9._/-]+\.(?:jpe?g|png|webp|avif)$/i.test(src) ||
    /^\/api\/public\/brand\/[a-zA-Z0-9._/?=&-]+$/i.test(src)
  );
}

/**
 * Resolve what the landing page hero photography region should render.
 * Returns either:
 *   { mode: 'photo', src, alt, credit, ariaLabel }
 * or:
 *   { mode: 'note', heading, body, ariaLabel, permissionStatus }
 */
export function resolveHeroPhotoState(brand = null) {
  const heroPhoto = brand && typeof brand === 'object' ? brand.heroPhoto : null;
  if (heroPhoto && typeof heroPhoto === 'object' && heroPhoto.permissionGranted === true) {
    const src = String(heroPhoto.src || '').trim();
    const alt = String(heroPhoto.alt || '').trim();
    const credit = String(heroPhoto.credit || '').trim();
    if (isSafeLocalImageUrl(src) && alt && credit) {
      return {
        mode: 'photo',
        src,
        alt,
        credit,
        ariaLabel: alt,
      };
    }
  }

  const demoMode = Boolean(brand && brand.demoMode === true);
  if (demoMode) {
    const custom = brand.demoPhotoPlaceholder;
    const heading =
      (custom && String(custom.heading || '').trim()) ||
      'Partner shelter photo coming ahead of launch';
    const body =
      (custom && String(custom.body || '').trim()) ||
      `A credited photograph from our first partner sanctuary will appear here once written permission is confirmed (${DEFAULT_PHOTO_WHEN}). Crosskennan Demo Shelter uses fictional data only and no stock photos.`;
    const ariaLabel =
      (custom && String(custom.ariaLabel || '').trim()) ||
      'Shelter photography status: partner sanctuary photo awaiting written permission';
    return {
      mode: 'note',
      heading,
      body,
      ariaLabel,
      permissionStatus: 'pending_written_permission',
    };
  }

  const shelterName = String((brand && brand.name) || '').trim();
  const owner = shelterName || 'this shelter';
  return {
    mode: 'note',
    heading: 'Shelter photo coming ahead of launch',
    body: `A credited photograph from ${owner} will appear here once written permission is confirmed (${DEFAULT_PHOTO_WHEN}). No stock photos are used.`,
    ariaLabel: 'Shelter photography status: awaiting written permission',
    permissionStatus: 'pending_written_permission',
  };
}

/**
 * Build the 3-step "Try it in 5 minutes" guide copy matching the real demo
 * and live flows (no invented features, no jargon, no em dashes).
 */
export function buildTryInFiveGuide(brand = null) {
  const demoMode = Boolean(brand && brand.demoMode === true);

  if (demoMode) {
    const shelterName = String((brand && brand.name) || '').trim() || 'Crosskennan Demo Shelter';
    return {
      heading: 'Try it in 5 minutes',
      intro: `Follow these three steps on ${shelterName} with one-click manager and volunteer logins. Everything here uses fictional people, animals, and shifts.`,
      steps: [
        {
          id: 'cover',
          title: "See today's cover",
          body: 'Open Sign in and tap Log in as demo manager. Today shows who is on, which shifts are short, and links straight to the colour-coded Week sheet.',
        },
        {
          id: 'claim',
          title: 'Claim a shift',
          body: "Log out, open Sign in, and tap Log in as demo volunteer. On My shifts, tap Claim on today's short Morning Dog Walking shift to put it into Your next shift.",
        },
        {
          id: 'checkin',
          title: 'Check in',
          body: "Tap Check in on Your next shift (or enter poster code DWK42A). You get an instant confirmation and show as arrived on the manager's Today screen.",
        },
      ],
      ctaLabel: 'Open demo logins',
      ctaHref: '/login.html',
    };
  }

  return {
    heading: 'Try it in 5 minutes',
    intro: "Three quick steps to walk through ShelterLink, from a manager checking today's rota to a volunteer checking in.",
    steps: [
      {
        id: 'cover',
        title: "See today's cover",
        body: 'Sign in as a manager to open Today: who is on, cover numbers on every shift, short shifts, and the 7-day Week sheet coloured by cover.',
      },
      {
        id: 'claim',
        title: 'Claim a shift',
        body: 'Sign in as a volunteer to open My shifts, pick an open or urgent shift, and tap Claim once. It moves straight into Your next shift.',
      },
      {
        id: 'checkin',
        title: 'Check in',
        body: 'Tap Check in on Your next shift (or enter the code on the shift poster). You see a plain confirmation and show as arrived on Today.',
      },
    ],
    ctaLabel: 'Sign in to try it',
    ctaHref: '/login.html',
  };
}
