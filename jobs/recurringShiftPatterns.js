'use strict';

/**
 * Daily rolling generation for recurring weekly shift patterns (SL-DAY-24).
 *
 * Runs inside forEachShelter(...) so suspended shelters are skipped and each
 * active shelter stays scoped by RLS. Generates any missing future shifts up
 * to 8 weeks ahead, skipping shelter closure dates. Idempotent.
 */

const RecurringShiftPattern = require('../models/RecurringShiftPattern');

async function runRecurringShiftPatterns({ now = new Date() } = {}) {
  const result = await RecurringShiftPattern.generateUpcomingForAllActive({ now });
  return result;
}

module.exports = {
  runRecurringShiftPatterns,
};
