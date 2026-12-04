'use strict';

const {
  DEMO_SHELTER_NAME,
  DEMO_PHOTO_PLACEHOLDER,
  isDemoMode,
  demoLoginOptions,
} = require('../utils/demoMode');

/**
 * Demo config and non-production login hints.
 *
 * - In DEMO_MODE=true (non-production origin only), returns one-click demo
 *   login options (no passwords exposed) and demo metadata.
 * - Outside DEMO_MODE, returns legacy local-dev env-var hints only when
 *   NODE_ENV !== 'production' and DEMO_* vars are set.
 * - In production without DEMO_MODE, returns nothing.
 */
function accountFromEnv(role, label, emailName, passwordName) {
  const email = String(process.env[emailName] || '').trim();
  const password = String(process.env[passwordName] || '');
  if (!email || !password) return null;
  return { role, label, email, password };
}

function demoAccounts() {
  if (process.env.NODE_ENV === 'production') return [];
  return [
    accountFromEnv('admin', 'Admin', 'DEMO_ADMIN_EMAIL', 'DEMO_ADMIN_PASSWORD'),
    accountFromEnv('volunteer', 'Volunteer', 'DEMO_VOLUNTEER_EMAIL', 'DEMO_VOLUNTEER_PASSWORD'),
  ].filter(Boolean);
}

function getPublicConfig(req, res) {
  const demoMode = isDemoMode();
  if (demoMode) {
    const demoLogins = demoLoginOptions();
    return res.status(200).json({
      demoMode: true,
      oneClickDemo: demoLogins.length > 0,
      demoShelterName: DEMO_SHELTER_NAME,
      demoPhotoPlaceholder: DEMO_PHOTO_PLACEHOLDER,
      showDemoHints: true,
      demoLogins,
      accounts: [],
    });
  }

  const accounts = demoAccounts();
  return res.status(200).json({
    demoMode: false,
    oneClickDemo: false,
    demoLogins: [],
    showDemoHints: accounts.length > 0,
    accounts,
  });
}

function getDemoInfo(req, res) {
  return getPublicConfig(req, res);
}

module.exports = {
  getPublicConfig,
  getDemoInfo,
};
