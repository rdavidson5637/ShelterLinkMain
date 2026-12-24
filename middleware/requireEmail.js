'use strict';

const { isEmailConfigured } = require('../utils/emailConfig');

/**
 * For actions whose whole point is an email. When no provider is set up,
 * refuse before anything is saved or marked as sent, and say so.
 * The answer never depends on who the email was for.
 */
function requireEmail(message) {
  return (req, res, next) => {
    if (isEmailConfigured()) return next();
    return res.status(503).json({ error: message, code: 'email_not_configured' });
  };
}

const NOTHING_SENT = 'Email is not set up yet, so nothing was sent.';
const NO_RESET_LINK =
  'Password reset emails are not switched on yet, so no link was sent. Contact your shelter for help signing in.';

module.exports = { requireEmail, requireEmailForStaff: requireEmail(NOTHING_SENT), requireEmailForReset: requireEmail(NO_RESET_LINK) };
