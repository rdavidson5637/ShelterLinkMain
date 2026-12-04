import { withShelterQuery } from './shelterSlug.js';
import {
  resolveHeroPhotoState,
  buildTryInFiveGuide,
} from './utils/landingPageModel.js';

let pending = null;

const COLOUR_TOKEN_MAP = {
  green: '--green',
  greenHover: '--green-hover',
  greenTint: '--green-tint',
  greenTintBorder: '--green-tint-border',
  onPrimary: '--on-primary',
  selection: '--selection',
};

export function loadBrand() {
  if (pending) return pending;
  if (typeof fetch !== 'function') {
    pending = Promise.resolve(null);
    return pending;
  }
  pending = fetch(withShelterQuery('/api/public/brand'), { credentials: 'same-origin' })
    .then((res) => (res.ok ? res.json() : null))
    .catch(() => null);
  return pending;
}

function applyColourTokens(tokens) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement.style;
  const picoVars = [
    '--pico-primary',
    '--pico-primary-background',
    '--pico-primary-border',
    '--pico-primary-hover',
    '--pico-primary-hover-background',
    '--pico-primary-hover-border',
  ];
  if (!tokens) {
    for (const cssVar of Object.values(COLOUR_TOKEN_MAP)) root.removeProperty(cssVar);
    for (const cssVar of picoVars) root.removeProperty(cssVar);
    return;
  }
  for (const [key, cssVar] of Object.entries(COLOUR_TOKEN_MAP)) {
    const value = tokens[key];
    if (typeof value === 'string' && value && !/["';]/.test(value)) {
      root.setProperty(cssVar, value);
    }
  }
  // Pico primary tracks the brand tokens already defined in custom.css.
  root.setProperty('--pico-primary', 'var(--green)');
  root.setProperty('--pico-primary-background', 'var(--green)');
  root.setProperty('--pico-primary-border', 'var(--green)');
  root.setProperty('--pico-primary-hover', 'var(--green-hover)');
  root.setProperty('--pico-primary-hover-background', 'var(--green-hover)');
  root.setProperty('--pico-primary-hover-border', 'var(--green-hover)');
}

function setMetaBySelector(selector, attr, value) {
  if (typeof document === 'undefined' || value == null) return;
  document.querySelectorAll(selector).forEach((el) => {
    el.setAttribute(attr, value);
  });
}

function applyPublicSeo(brand) {
  if (typeof document === 'undefined' || !brand || !brand.name) return;
  document.querySelectorAll('[data-shelter-description]').forEach((el) => {
    const pattern = el.getAttribute('data-shelter-description') || '';
    const text = pattern.replaceAll('{name}', brand.name);
    el.setAttribute('content', text);
  });
  const titleEl = document.querySelector('title[data-shelter-title]');
  const title = titleEl ? titleEl.textContent : document.title;
  const descriptionEl = document.querySelector('meta[name="description"]');
  const description = descriptionEl ? descriptionEl.getAttribute('content') : '';
  if (title) {
    setMetaBySelector('meta[property="og:title"]', 'content', title);
    setMetaBySelector('meta[name="twitter:title"]', 'content', title);
  }
  if (description) {
    setMetaBySelector('meta[property="og:description"]', 'content', description);
    setMetaBySelector('meta[name="twitter:description"]', 'content', description);
  }
}

function applyDemoModeUi(brand) {
  if (typeof document === 'undefined' || !brand || brand.demoMode !== true) return;

  if (!document.getElementById('demoModeBanner') && document.body) {
    const banner = document.createElement('div');
    banner.id = 'demoModeBanner';
    banner.className = 'demo-banner';
    banner.setAttribute('role', 'region');
    banner.setAttribute('aria-label', 'Demo mode notice');

    const inner = document.createElement('div');
    inner.className = 'container demo-banner-inner';

    const copy = document.createElement('span');
    const tag = document.createElement('strong');
    tag.textContent = 'Demo mode';
    copy.append(
      tag,
      document.createTextNode(
        ` · ${brand.name} uses fictional people, animals, and shifts.`
      )
    );
    inner.appendChild(copy);

    const isLoginPage =
      typeof window !== 'undefined' &&
      /\/login\.html$/i.test(window.location?.pathname || '');
    if (!isLoginPage) {
      const link = document.createElement('a');
      link.href = '/login.html';
      link.textContent = 'Demo logins';
      inner.appendChild(link);
    }

    banner.appendChild(inner);
    const skip = document.body.querySelector(':scope > .skip-link');
    if (skip && skip.nextSibling) {
      document.body.insertBefore(banner, skip.nextSibling);
    } else if (skip) {
      document.body.appendChild(banner);
    } else {
      document.body.prepend(banner);
    }
  }
}

function applyLandingPageUi(brand) {
  if (typeof document === 'undefined') return;

  const media = document.querySelector('.hero-media');
  if (media) {
    const state = resolveHeroPhotoState(brand);
    media.replaceChildren();
    media.classList.toggle('hero-media--photo', state.mode === 'photo');
    if (state.ariaLabel) {
      media.setAttribute('aria-label', state.ariaLabel);
    }
    if (state.mode === 'photo') {
      const figure = document.createElement('figure');
      figure.className = 'hero-media-figure';
      const img = document.createElement('img');
      img.className = 'hero-media-img';
      img.src = state.src;
      img.alt = state.alt;
      img.loading = 'eager';
      img.decoding = 'async';
      const caption = document.createElement('figcaption');
      caption.className = 'hero-media-credit';
      caption.textContent = `Photo: ${state.credit}`;
      figure.append(img, caption);
      media.appendChild(figure);
    } else {
      const note = document.createElement('p');
      note.className = 'hero-photo-note';
      note.id = 'heroPhotoNote';
      const strong = document.createElement('strong');
      strong.textContent = state.heading;
      note.append(strong, document.createTextNode(state.body));
      media.appendChild(note);
    }
  }

  const guideSection = document.getElementById('tryInFive');
  if (guideSection) {
    const guide = buildTryInFiveGuide(brand);
    const heading = document.getElementById('tryInFiveHeading');
    if (heading) heading.textContent = guide.heading;
    const intro = document.getElementById('tryInFiveIntro');
    if (intro) intro.textContent = guide.intro;
    const list = document.getElementById('tryInFiveSteps');
    if (list) {
      list.replaceChildren();
      for (const step of guide.steps) {
        const li = document.createElement('li');
        li.dataset.tryStep = step.id;
        const wrap = document.createElement('div');
        const strong = document.createElement('strong');
        strong.textContent = step.title;
        const span = document.createElement('span');
        span.textContent = step.body;
        wrap.append(strong, span);
        li.appendChild(wrap);
        list.appendChild(li);
      }
    }
    const cta = document.getElementById('tryInFiveCta');
    if (cta) {
      cta.textContent = guide.ctaLabel;
      cta.href = guide.ctaHref;
    }
  }
}

export function applyShelterBrand(brand) {
  if (typeof document === 'undefined' || !brand || !brand.name) return;
  document.querySelectorAll('[data-shelter-name]').forEach((el) => {
    el.textContent = el.closest('footer') ? `. ${brand.name}` : brand.name;
  });
  document.querySelectorAll('[data-shelter-title]').forEach((el) => {
    const pattern = el.getAttribute('data-shelter-title') || '';
    el.textContent = pattern.replaceAll('{name}', brand.name);
  });
  applyPublicSeo(brand);

  applyColourTokens(brand.colourTokens || null);
  applyDemoModeUi(brand);
  applyLandingPageUi(brand);

  if (!brand.hasLogo) return;
  const logoUrl = brand.logoUrl || withShelterQuery('/api/public/brand/logo');
  if (/["'()]/.test(logoUrl)) return;
  document.documentElement.style.setProperty('--shelter-logo', `url("${logoUrl}")`);
  document.querySelectorAll('.brand-mark').forEach((el) => {
    el.classList.add('has-shelter-logo');
  });
}
