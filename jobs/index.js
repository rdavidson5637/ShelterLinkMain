'use strict';

const scheduler = require('../utils/scheduler');
const { runShiftReminders } = require('./shiftReminders');
const { runQualificationExpiry } = require('./qualificationExpiry');
const { runTrainingRefreshers } = require('./trainingRefreshers');
const { runOpportunityMatchDigest } = require('./opportunityMatchDigest');
const { runSwapWaitlistExpiry } = require('./swapWaitlistExpiry');
const { runWaitlistOffers } = require('./waitlistOffers');
const { runDataRetentionJob } = require('./dataRetention');
const { runFeedbackRequests } = require('./feedbackRequests');
const { runDbKeepAlive } = require('./dbKeepAlive');
const { runOffsiteBackup } = require('./offsiteBackup');
const { runMessageDigest } = require('./messageDigest');
const { runBackgroundCheckExpiry } = require('./backgroundCheckExpiry');
const { runResetTokenCleanup } = require('./resetTokenCleanup');
const { runWeeklyDigest } = require('./weeklyDigest');
const { runRecurringShiftPatterns } = require('./recurringShiftPatterns');
const { JOB_NAME: DEMO_RESET_JOB, runDemoReset } = require('./demoReset');
const { isDemoMode } = require('../utils/demoMode');
const { forEachShelter } = require('../middleware/shelter');

// Suspended shelters get no reminders, digests or other email and push.
// Retention and expired-token cleanup still run for them: suspension stops
// activity, it does not pause data protection.
const HOUSEKEEPING = { includeSuspended: true };

/**
 * Register all scheduled jobs. Importing this module must be safe under test
 * (no timers started — server.js calls scheduler.start()).
 *
 * Replica safety: utils/scheduler claims each cron minute in job_runs.run_key
 * before invoking the handler, so only one app instance runs a given tick.
 */
function registerAllJobs() {
  // Hourly: remind volunteers of accepted shifts starting within 24 hours.
  scheduler.registerJob('shiftReminders', '0 * * * *', () => forEachShelter(() => runShiftReminders()));
  // Daily: qualification expiry warnings (30 days) and day-of notices.
  scheduler.registerJob('qualificationExpiry', '0 8 * * *', () => forEachShelter(() => runQualificationExpiry()));
  // Daily: training refresher (14 days before training-awarded quals expire).
  scheduler.registerJob('trainingRefreshers', '15 8 * * *', () =>
    forEachShelter(() => runTrainingRefreshers())
  );
  // Hourly: send queued new-opportunity match digests (max one per volunteer/day).
  scheduler.registerJob('opportunityMatchDigest', '15 * * * *', () =>
    forEachShelter(() => runOpportunityMatchDigest())
  );
  // Hourly: publish swap offers after the waitlist exclusive window.
  scheduler.registerJob('swapWaitlistExpiry', '20 * * * *', () => forEachShelter(() => runSwapWaitlistExpiry()));
  // Every 15 minutes: waitlist seat offers (notify, expire, cascade).
  scheduler.registerJob('waitlistOffers', '5,20,35,50 * * * *', () =>
    forEachShelter(() => runWaitlistOffers())
  );
  // Hourly: unread thread digests (messages older than 15 min; max one email/hour/user).
  scheduler.registerJob('messageDigest', '25 * * * *', () => forEachShelter(() => runMessageDigest()));
  // Daily: email post-shift feedback links for opportunities from yesterday.
  scheduler.registerJob('feedbackRequests', '30 8 * * *', () => forEachShelter(() => runFeedbackRequests()));
  // Daily: expire AccessNI / DBS checks and reference tokens; warn staff 60 days out.
  scheduler.registerJob('backgroundCheckExpiry', '0 7 * * *', () => forEachShelter(() => runBackgroundCheckExpiry()));
  // Monday 07:00: weekly volunteer digest (shifts, open matches, fosters, unread).
  scheduler.registerJob('weeklyDigest', '0 7 * * 1', () => forEachShelter(() => runWeeklyDigest()));
  // Hourly: drop password-reset tokens whose one-hour expiry has passed.
  scheduler.registerJob('resetTokenCleanup', '40 * * * *', () => forEachShelter(() => runResetTokenCleanup(), HOUSEKEEPING));
  // Daily: anonymise inactive volunteers only when a retention period is set. Blank means skip.
  scheduler.registerJob('dataRetention', '30 3 * * *', () => forEachShelter(() => runDataRetentionJob(), HOUSEKEEPING));
  // Daily: keep a paused-after-inactivity Supabase project awake (app host must be always-on).
  scheduler.registerJob('dbKeepAlive', '0 6 * * *', () => runDbKeepAlive());
  // Daily: encrypted copy of the database to the backup bucket. Before the 03:30 retention run.
  scheduler.registerJob('offsiteBackup', '40 2 * * *', () => runOffsiteBackup());
  // Daily: top up recurring weekly shift patterns up to 8 weeks ahead, skipping closures.
  scheduler.registerJob('recurringShiftPatterns', '10 2 * * *', () =>
    forEachShelter(() => runRecurringShiftPatterns())
  );
  // Demo instances only: refresh demo shifts nightly in the 03:xx hour shelter time.
  if (isDemoMode()) {
    scheduler.registerJob(DEMO_RESET_JOB, '15 * * * *', () => runDemoReset());
  }
}

module.exports = {
  registerAllJobs,
};
