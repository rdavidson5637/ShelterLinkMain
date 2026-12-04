/**
 * Vetting scheme naming per shelter location (SL-NEXT-20), browser copy of
 * utils/vettingScheme.js. Labels only: stored check types stay accessni_*.
 * CCNI shelters see AccessNI, CCEW shelters see DBS, anything else sees
 * "AccessNI / DBS" so a Northern Ireland shelter never gets DBS-only wording.
 */

export const SCHEMES = {
  accessni: { key: 'accessni', name: 'AccessNI' },
  dbs: { key: 'dbs', name: 'DBS' },
  either: { key: 'either', name: 'AccessNI / DBS' },
};

export const LEVELS = {
  accessni_basic: 'Basic',
  accessni_standard: 'Standard',
  accessni_enhanced: 'Enhanced',
};

export function schemeName(key) {
  return (SCHEMES[key] || SCHEMES.either).name;
}

export function checkTypeLabel(checkType, key) {
  if (checkType === 'other') return 'Other check';
  const level = LEVELS[checkType];
  if (!level) return 'Background check';
  return `${schemeName(key)} ${level}`;
}

let current = 'either';

/** Scheme key last applied on this page ('accessni' | 'dbs' | 'either'). */
export function currentVettingScheme() {
  return current;
}

/**
 * Rewrite scheme names already in the page: any element marked
 * data-vetting-scheme gets the scheme name, and any <option> whose value is an
 * accessni_* check type gets "<scheme> <level>".
 */
export function applyVettingSchemeLabels(key, root = typeof document !== 'undefined' ? document : null) {
  current = SCHEMES[key] ? key : 'either';
  if (!root || typeof root.querySelectorAll !== 'function') return current;
  root.querySelectorAll('[data-vetting-scheme]').forEach((el) => {
    el.textContent = schemeName(current);
  });
  root.querySelectorAll('option').forEach((opt) => {
    if (LEVELS[opt.value]) opt.textContent = checkTypeLabel(opt.value, current);
  });
  return current;
}

/** Fetch the shelter's scheme (via the public brand payload) and apply it. */
export async function loadVettingScheme(root) {
  let key = 'either';
  try {
    const { loadBrand } = await import('../brand.js');
    const brand = await loadBrand();
    if (brand && typeof brand.vettingScheme === 'string') key = brand.vettingScheme;
  } catch {
    key = 'either';
  }
  return applyVettingSchemeLabels(key, root);
}
