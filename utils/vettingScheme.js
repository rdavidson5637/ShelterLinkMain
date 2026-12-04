'use strict';

/**
 * Vetting scheme naming per shelter location (SL-NEXT-20).
 *
 * Labels only. Stored check types stay `accessni_basic` / `_standard` /
 * `_enhanced` and the vetting rules do not change. The location signal is the
 * shelter's charity regulator: CCNI means Northern Ireland (AccessNI), CCEW
 * means England and Wales (DBS). Anything else, including no regulator on
 * file, names both schemes so a Northern Ireland shelter is never shown
 * DBS-only wording. This is product labelling, not legal advice.
 *
 * Mirrored for the browser in frontend/js/utils/vettingScheme.js; a test keeps
 * the two in step.
 */

const SCHEMES = {
  accessni: { key: 'accessni', name: 'AccessNI' },
  dbs: { key: 'dbs', name: 'DBS' },
  either: { key: 'either', name: 'AccessNI / DBS' },
};

const REGULATOR_SCHEME = {
  ccni: 'accessni',
  ccew: 'dbs',
};

const LEVELS = {
  accessni_basic: 'Basic',
  accessni_standard: 'Standard',
  accessni_enhanced: 'Enhanced',
};

function schemeKeyForRegulator(regulator) {
  const key = String(regulator || '').trim().toLowerCase();
  return REGULATOR_SCHEME[key] || 'either';
}

function resolveScheme(schemeOrKey) {
  if (schemeOrKey && typeof schemeOrKey === 'object' && SCHEMES[schemeOrKey.key]) {
    return SCHEMES[schemeOrKey.key];
  }
  return SCHEMES[schemeOrKey] || SCHEMES.either;
}

function schemeName(schemeOrKey) {
  return resolveScheme(schemeOrKey).name;
}

function checkTypeLabel(checkType, schemeOrKey) {
  if (checkType === 'other') return 'Other check';
  const level = LEVELS[checkType];
  if (!level) return 'Background check';
  return `${schemeName(schemeOrKey)} ${level}`;
}

/**
 * Scheme key for the shelter in the current request context. Falls back to
 * 'either' when there is no shelter or the lookup fails.
 */
async function currentSchemeKey() {
  const { currentShelterId } = require('./shelterContext');
  const id = currentShelterId();
  if (!id) return 'either';
  try {
    const { pool } = require('../config/database');
    const [rows] = await pool.execute(
      'SELECT charity_regulator FROM shelters WHERE id = ?',
      [id]
    );
    return schemeKeyForRegulator(rows && rows[0] && rows[0].charity_regulator);
  } catch {
    return 'either';
  }
}

module.exports = {
  SCHEMES,
  REGULATOR_SCHEME,
  LEVELS,
  schemeKeyForRegulator,
  schemeName,
  checkTypeLabel,
  currentSchemeKey,
};
