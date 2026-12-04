const bcrypt = require('bcrypt');
const { hashPassword, passwordPolicyError, SALT_ROUNDS, DUMMY_PASSWORD_HASH } = require('../utils/password');
const { pool } = require('../config/database');
const User = require('../models/User');
const { sendPasswordReset } = require('../utils/emailService');
const {
  clearSessionCookie,
  regenerateSession,
  destroyUserSessions,
  applySessionLifetime,
  parseRememberMe,
} = require('../utils/sessionCookie');
const pushService = require('../utils/pushService');
const {
  hashResetToken,
  createResetToken,
  productionResetBaseUrl,
} = require('../utils/resetToken');
const {
  runWithoutShelter,
  runWithShelter,
  isBypass,
  currentShelterId,
} = require('../utils/shelterContext');
const {
  assisiShelterId,
  shelterIdFromSlug,
  shelterStatus,
  isActiveStatus,
  SUSPENDED_MESSAGE,
} = require('../middleware/shelter');
const { PRIVACY_NOTICE_VERSION } = require('../config/privacyNotice');
const { isPlatformOwnerUser } = require('../middleware/platformOwner');
const twoFactor = require('./twoFactorController');
const { recordSignInDevice } = require('../utils/deviceSummary');
const { isBcryptHash } = require('../utils/importedAccount');
const {
  isDemoLoginAllowed,
  FICTIONAL_EMAIL_SQL,
  isFictionalDemoEmail,
  demoManagerEmail,
  demoVolunteerEmail,
} = require('../utils/demoMode');

function privacyNoticeAccepted(value) {
  return value === true || value === 'on' || value === 'true';
}

function respondSafeUser(row) {
  if (!row) return null;
  const {
    password,
    reset_token,
    reset_token_expires,
    shelter_id,
    consent_given_at,
    privacy_notice_version,
    totp_secret,
    totp_enabled_at,
    totp_last_counter,
    totp_recovery_codes,
    ...safe
  } = row;
  safe.needsPrivacyNotice = privacy_notice_version !== PRIVACY_NOTICE_VERSION;
  return safe;
}

async function insertUserForShelter(shelterId, sql, params) {
  if (!shelterId) {
    const err = new Error('Shelter is not configured');
    err.status = 500;
    throw err;
  }
  return runWithShelter(shelterId, () => pool.execute(sql, params));
}

const UNKNOWN_SHELTER = Symbol('unknown shelter');

/**
 * Shelter a new volunteer joins. No shelter_slug (plain /register) keeps the
 * Assisi default. A shelter_slug that matches no shelter is an error: a
 * /join/<slug> form must never quietly sign someone up to Assisi instead.
 * The session is not consulted.
 */
async function registrationShelterId(body) {
  const slug = body && body.shelter_slug;
  if (slug == null || slug === '') return assisiShelterId();
  const id = await shelterIdFromSlug(slug);
  return id || UNKNOWN_SHELTER;
}

async function register(req, res) {
  try {
    const body = req.body || {};
    // Honeypot: a field people never see. Bots that fill it get the normal
    // answer and nothing is stored.
    if (typeof body.website === 'string' && body.website.trim()) {
      return res.status(201).json({ message: 'Registration successful' });
    }

    const { first_name, last_name, email, password, phone } = body;
    if (!first_name || !last_name || !email || !password) {
      return res.status(400).json({ error: 'first_name, last_name, email, and password are required' });
    }

    const shelterId = await registrationShelterId(body);
    if (shelterId === UNKNOWN_SHELTER) {
      return res.status(404).json({ error: 'We could not find that shelter. Check the link and try again.' });
    }

    const policyError = await passwordPolicyError(password);
    if (policyError) {
      return res.status(400).json({ error: policyError });
    }

    if (!privacyNoticeAccepted(req.body.privacy_notice)) {
      return res.status(400).json({ error: 'Please confirm you have read the privacy notice.' });
    }

    const normalizedEmail = String(email).trim().toLowerCase();
    const existing = await runWithoutShelter(() => User.findByEmail(normalizedEmail));
    if (existing) {
      // Same response as a new account, so the form does not reveal which emails are registered.
      await hashPassword(password);
      return res.status(201).json({ message: 'Registration successful' });
    }

    const name = [first_name, last_name].filter(Boolean).join(' ').trim();
    const passwordHash = await hashPassword(password);

    const sql = `
      INSERT INTO users (
        first_name, last_name, name, phone, email, password, role,
        consent_given_at, privacy_notice_version, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, 'volunteer', NOW(), ?, NOW())
    `;
    await insertUserForShelter(shelterId, sql, [
      first_name,
      last_name,
      name,
      phone || null,
      normalizedEmail,
      passwordHash,
      PRIVACY_NOTICE_VERSION,
    ]);

    return res.status(201).json({ message: 'Registration successful' });
  } catch (error) {
    console.error('[Auth] register error:', error.message);
    if (error.code === 'AMBIGUOUS_EMAIL' || /email/i.test(String(error.constraint || ''))) {
      return res.status(201).json({ message: 'Registration successful' });
    }
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

function hashNeedsUpgrade(user) {
  if (process.env.NODE_ENV === 'test' || !user || !user.password) return false;
  const rounds = bcrypt.getRounds(String(user.password));
  return Number.isFinite(rounds) && rounds < SALT_ROUNDS;
}

/** Rehash a weak bcrypt hash without recording a login (used before the 2FA step). */
async function upgradeWeakHash(user, password) {
  if (!hashNeedsUpgrade(user)) return;
  const upgraded = await hashPassword(password);
  await pool.execute(
    'UPDATE users SET password = ? WHERE user_id = ? AND shelter_id IS NOT DISTINCT FROM ?',
    [upgraded, user.user_id, user.shelter_id == null ? null : user.shelter_id]
  );
}

/**
 * Turn a verified user into a signed-in session: new session id, cookie
 * lifetime, last_login, push endpoint hand-over, safe user body. Shared by
 * the password step and the two-factor step. `password` is only passed from
 * the password step, where a weak hash can be upgraded in the same write.
 */
async function completeSignIn(req, res, user, { rememberMe, pushEndpoint, password = null, extra = null } = {}) {
  await regenerateSession(req, {
    userId: user.user_id,
    role: user.role,
    shelterId: user.shelter_id,
  });

  req.session.loginAt = Date.now();
  recordSignInDevice(req);
  // Volunteers may opt in to 30 days on their own device. Staff and admin stay at 1 hour.
  applySessionLifetime(req, { role: user.role, rememberMe: parseRememberMe(rememberMe) });

  const shelterId = user.shelter_id == null ? null : user.shelter_id;
  if (password != null && hashNeedsUpgrade(user)) {
    const upgraded = await hashPassword(password);
    await pool.execute(
      'UPDATE users SET password = ?, last_login = NOW() WHERE user_id = ? AND shelter_id IS NOT DISTINCT FROM ?',
      [upgraded, user.user_id, shelterId]
    );
  } else {
    await pool.execute(
      'UPDATE users SET last_login = NOW() WHERE user_id = ? AND shelter_id IS NOT DISTINCT FROM ?',
      [user.user_id, shelterId]
    );
  }

  let pushReset = false;
  if (pushEndpoint) {
    try {
      const existing = await pushService.findByEndpoint(pushEndpoint);
      if (existing && Number(existing.user_id) !== Number(user.user_id)) {
        await pushService.removeByEndpoint(pushEndpoint);
        pushReset = true;
      }
    } catch (pushError) {
      console.warn('[Auth] pushEndpoint check failed:', pushError.message);
    }
  }

  const body = { ...respondSafeUser(user), ...(extra || {}) };
  if (pushReset) body.pushReset = true;
  return res.status(200).json(body);
}

async function login(req, res) {
  if (!isBypass()) return runWithoutShelter(() => login(req, res));
  try {
    const { email, password, rememberMe, pushEndpoint } = req.body || {};
    if (!email || !password) {
      return res.status(400).json({ error: 'email and password are required' });
    }

    const [rows] = await pool.execute(
      `SELECT user_id, first_name, last_name, name, email, password, role, shelter_id, created_at,
              privacy_notice_version
       FROM users
       WHERE lower(email) = lower(?)`,
      [email]
    );
    if (rows.length !== 1) {
      await bcrypt.compare(String(password), DUMMY_PASSWORD_HASH);
      if (rows.length > 1) console.error('[Auth] ambiguous email match', rows.length);
      console.warn('[Auth] failed login', req.ip || '');
      return res.status(401).json({ error: 'Invalid credentials' });
    }
    const user = rows[0];

    // An imported volunteer with no password yet (SL-LATER-32) holds a
    // marker, not a hash. Compare against the dummy hash so the response
    // takes as long as a real wrong password, and never match.
    const hasHash = isBcryptHash(user.password);
    const compared = await bcrypt.compare(String(password), hasHash ? String(user.password) : DUMMY_PASSWORD_HASH);
    const match = hasHash && compared;
    if (!match) {
      console.warn('[Auth] failed login', req.ip || '');
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    // Checked only after the password matches, so a wrong password never
    // learns whether a shelter is suspended. No session is created.
    // A platform owner can still sign in, so they can reach /platform and
    // reactivate the shelter; bindShelter keeps them out of its own API.
    if (user.shelter_id != null && !isActiveStatus(await shelterStatus(user.shelter_id))
      && !(await isPlatformOwnerUser(user.user_id))) {
      return res.status(403).json({ error: SUSPENDED_MESSAGE, code: 'shelter_suspended' });
    }

    if (await twoFactor.isEnabledFor(user)) {
      await upgradeWeakHash(user, password);
      return twoFactor.beginChallenge(req, res, user, { rememberMe, pushEndpoint, regenerateSession });
    }

    return completeSignIn(req, res, user, { rememberMe, pushEndpoint, password });
  } catch (error) {
    console.error('[Auth] login error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * One-click demo sign-in (SL-NEXT-10).
 * Refused with 404 outside DEMO_MODE=true, on the live production origin or
 * when NODE_ENV=production. Refuses any non-fictional email or mismatched
 * role, and refuses outright when the database holds any real account.
 */
async function demoLogin(req, res) {
  if (!isDemoLoginAllowed()) {
    return res.status(404).json({ error: 'API endpoint not found' });
  }
  if (!isBypass()) return runWithoutShelter(() => demoLogin(req, res));
  try {
    const { role, pushEndpoint } = req.body || {};
    if (role !== 'manager' && role !== 'volunteer') {
      return res.status(400).json({ error: 'Demo role must be manager or volunteer' });
    }

    // Same guard as the demo seed and reset: a passwordless sign-in is only
    // offered on a database that holds fictional accounts and nothing else.
    const [countRows] = await pool.execute(
      `SELECT COUNT(*)::int AS real_accounts FROM users WHERE ${FICTIONAL_EMAIL_SQL}`
    );
    const realAccounts = Number(countRows && countRows[0] ? countRows[0].real_accounts : NaN);
    if (!Number.isFinite(realAccounts) || realAccounts > 0) {
      console.error('[Auth] demoLogin refused: database holds non-fictional accounts');
      return res.status(403).json({ error: 'Demo login is only available on a demo database' });
    }

    const email = role === 'manager' ? demoManagerEmail() : demoVolunteerEmail();
    if (!isFictionalDemoEmail(email)) {
      return res.status(404).json({ error: 'Demo account is not configured' });
    }

    const [rows] = await pool.execute(
      `SELECT user_id, first_name, last_name, name, email, password, role, shelter_id, created_at,
              privacy_notice_version
       FROM users
       WHERE lower(email) = lower(?)`,
      [email]
    );
    if (rows.length !== 1) {
      return res.status(404).json({ error: 'Demo account not found. Run DEMO_MODE=true npm run db:demo first.' });
    }
    const user = rows[0];
    if (!isFictionalDemoEmail(user.email)) {
      return res.status(403).json({ error: 'Demo login is restricted to fictional demo accounts' });
    }

    const expectedRoleOk =
      role === 'manager'
        ? user.role === 'admin' || user.role === 'staff'
        : user.role === 'volunteer';
    if (!expectedRoleOk) {
      return res.status(403).json({ error: 'Demo account role mismatch' });
    }

    if (user.shelter_id != null && !isActiveStatus(await shelterStatus(user.shelter_id))) {
      return res.status(403).json({ error: SUSPENDED_MESSAGE, code: 'shelter_suspended' });
    }

    return completeSignIn(req, res, user, { rememberMe: false, pushEndpoint });
  } catch (error) {
    console.error('[Auth] demoLogin error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function acknowledgePrivacyNotice(req, res) {
  try {
    if (!req.session || !req.session.userId) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    await pool.execute(
      `UPDATE users
         SET consent_given_at = NOW(), privacy_notice_version = ?
       WHERE user_id = ?`,
      [PRIVACY_NOTICE_VERSION, req.session.userId]
    );
    return res.status(200).json({ needsPrivacyNotice: false });
  } catch (error) {
    console.error('[Auth] acknowledgePrivacyNotice error:', error.message);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function logoutAll(req, res) {
  try {
    if (!req.session || !req.session.userId) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    const userId = req.session.userId;
    await destroyUserSessions(pool, userId);
    if (typeof req.session.destroy === 'function') {
      return req.session.destroy((err) => {
        if (err) {
          return res.status(500).json({ error: 'Failed to logout' });
        }
        clearSessionCookie(res);
        return res.status(200).json({ message: 'Signed out of all devices' });
      });
    }
    clearSessionCookie(res);
    return res.status(200).json({ message: 'Signed out of all devices' });
  } catch (error) {
    console.error('[Auth] logoutAll error:', error.message);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function logout(req, res) {
  try {
    if (!req.session) {
      return res.status(200).json({ message: 'Logged out' });
    }
    req.session.destroy((err) => {
      if (err) {
        return res.status(500).json({ error: 'Failed to logout' });
      }
      clearSessionCookie(res);
      return res.status(200).json({ message: 'Logged out' });
    });
  } catch (error) {
    console.error('[Auth] logout error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function registerAdmin(req, res) {
  try {
    if (process.env.NODE_ENV === 'production' || process.env.ALLOW_ADMIN_REGISTRATION !== 'true') {
      return res.status(404).json({ error: 'API endpoint not found' });
    }

    const { first_name, last_name, email, password, admin_key, phone } = req.body || {};

    const ADMIN_REGISTRATION_KEY = process.env.ADMIN_REGISTRATION_KEY;
    if (!ADMIN_REGISTRATION_KEY) {
      return res.status(500).json({ error: 'Admin registration is not configured' });
    }

    if (admin_key !== ADMIN_REGISTRATION_KEY) {
      return res.status(403).json({ error: 'Invalid admin registration key' });
    }

    if (!first_name || !last_name || !email || !password) {
      return res.status(400).json({ error: 'first_name, last_name, email, and password are required' });
    }

    const policyError = await passwordPolicyError(password);
    if (policyError) {
      return res.status(400).json({ error: policyError });
    }

    const normalizedEmail = String(email).trim().toLowerCase();
    const existing = await runWithoutShelter(() => User.findByEmail(normalizedEmail));
    if (existing) {
      return res.status(409).json({ error: 'Email already in use' });
    }

    const name = [first_name, last_name].filter(Boolean).join(' ').trim();
    const passwordHash = await hashPassword(password);

    const sql = `
      INSERT INTO users (first_name, last_name, name, phone, email, password, role, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'admin', NOW())
    `;
    await insertUserForShelter(await assisiShelterId(), sql, [
      first_name, last_name, name, phone || null, normalizedEmail, passwordHash,
    ]);

    return res.status(201).json({ message: 'Admin registration successful' });
  } catch (error) {
    console.error('[Auth] registerAdmin error:', error.message);
    if (error.code === 'AMBIGUOUS_EMAIL') {
      return res.status(409).json({ error: 'Email already in use' });
    }
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function getCurrentUser(req, res) {
  try {
    if (!req.session || !req.session.userId) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    const [rows] = await pool.execute(
      `SELECT user_id, first_name, last_name, name, email, role, created_at, privacy_notice_version
       FROM users
       WHERE user_id = ?
       LIMIT 1`,
      [req.session.userId]
    );
    const user = rows[0];
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }
    return res.status(200).json(respondSafeUser(user));
  } catch (error) {
    console.error('[Auth] getCurrentUser error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * Read-only session probe for public pages and the kiosk lock screen.
 * Always answers 200 with Cache-Control: no-store so unauthenticated visitors
 * do not trigger 401 console errors on public routes. Protected endpoints
 * (/api/auth/me, /api/kiosk/status) keep their 401 contracts unchanged.
 */
async function getSessionStatus(req, res) {
  res.set('Cache-Control', 'no-store');
  try {
    if (!req.session || !req.session.userId) {
      return res.status(200).json({ authenticated: false, kiosk: false, user: null });
    }
    if (req.session.kioskMode === true) {
      return res.status(200).json({ authenticated: false, kiosk: true, user: null });
    }
    const [rows] = await pool.execute(
      `SELECT user_id, first_name, last_name, name, email, role, created_at, privacy_notice_version
       FROM users
       WHERE user_id = ?
       LIMIT 1`,
      [req.session.userId]
    );
    const user = rows[0];
    if (!user) {
      return res.status(200).json({ authenticated: false, kiosk: false, user: null });
    }
    return res.status(200).json({
      authenticated: true,
      kiosk: false,
      user: respondSafeUser(user),
    });
  } catch (error) {
    console.error('[Auth] getSessionStatus error:', error.message);
    return res.status(200).json({ authenticated: false, kiosk: false, user: null });
  }
}

/** Sanctuary memberships for the signed-in person (one login, many shelters). */
async function listMyMemberships(req, res) {
  try {
    if (!req.session || !req.session.userId) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    const Membership = require('../models/Membership');
    const memberships = await Membership.listForUser(req.session.userId);
    return res.status(200).json({ memberships });
  } catch (error) {
    console.error('[Auth] listMyMemberships error:', error.message);
    if (error.status === 400) return res.status(400).json({ error: error.message });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// ─── Password Reset ────────────────────────────────────────────────────────────

const GENERIC_RESET_MESSAGE = 'If that email is registered, a reset link has been sent.';

async function forgotPassword(req, res) {
  if (!currentShelterId() && !isBypass()) {
    return runWithoutShelter(() => forgotPassword(req, res));
  }
  try {
    const { email } = req.body || {};
    if (!email) {
      return res.status(400).json({ error: 'email is required' });
    }

    // Always the same 200 body — never 401 "Invalid credentials".
    const generic = () => res.status(200).json({ message: GENERIC_RESET_MESSAGE });

    const appUrl = productionResetBaseUrl();
    if (!appUrl) {
      console.error('[Auth] forgotPassword refused: APP_URL missing or localhost in production');
      return generic();
    }

    const [rows] = await pool.execute(
      'SELECT user_id, email, first_name, shelter_id FROM users WHERE lower(email) = lower(?)',
      [email]
    );
    if (rows.length !== 1) {
      if (rows.length > 1) console.error('[Auth] ambiguous email match on reset', rows.length);
      return generic();
    }
    const user = rows[0];

    // People at a suspended shelter cannot sign in, so they get no reset
    // email either. Same generic 200, so the response never reveals the
    // shelter's status. A platform owner can still reset.
    if (user.shelter_id != null && !isActiveStatus(await shelterStatus(user.shelter_id))
      && !(await isPlatformOwnerUser(user.user_id))) {
      return generic();
    }

    const { raw, hash } = createResetToken();
    const expires = new Date(Date.now() + 60 * 60 * 1000);

    await pool.execute(
      'UPDATE users SET reset_token = ?, reset_token_expires = ? WHERE user_id = ? AND shelter_id IS NOT DISTINCT FROM ?',
      [hash, expires, user.user_id, user.shelter_id == null ? null : user.shelter_id]
    );

    const resetLink = `${appUrl}/reset-password.html?token=${raw}`;
    let shelterName = '';
    if (user.shelter_id) {
      try {
        shelterName = await runWithShelter(user.shelter_id, async () => {
          const [shelters] = await pool.execute(
            'SELECT name FROM shelters WHERE id = ? LIMIT 1',
            [user.shelter_id]
          );
          return shelters[0] && shelters[0].name ? String(shelters[0].name) : '';
        });
      } catch (lookupError) {
        console.error('[Auth] forgotPassword shelter lookup error:', lookupError.message);
      }
    }
    try {
      await sendPasswordReset(user.email, {
        firstName: user.first_name,
        link: resetLink,
        shelterName,
      });
    } catch (emailError) {
      console.error('[Auth] forgotPassword email error:', emailError.message);
      await pool.execute(
        'UPDATE users SET reset_token = NULL, reset_token_expires = NULL WHERE user_id = ? AND reset_token = ?',
        [user.user_id, hash]
      );
      return generic();
    }

    return generic();
  } catch (error) {
    console.error('[Auth] forgotPassword error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function validateResetToken(req, res) {
  if (!currentShelterId() && !isBypass()) {
    return runWithoutShelter(() => validateResetToken(req, res));
  }
  try {
    const token = String(req.params.token || '').trim();
    if (!token) {
      return res.status(200).json({ valid: false });
    }

    const [rows] = await pool.execute(
      `SELECT reset_token_expires
       FROM users
       WHERE reset_token = ?
       LIMIT 1`,
      [hashResetToken(token)]
    );
    const user = rows[0];
    if (!user || new Date(user.reset_token_expires) < new Date()) {
      return res.status(200).json({ valid: false });
    }
    return res.status(200).json({ valid: true });
  } catch (error) {
    console.error('[Auth] validateResetToken error:', error.message);
    return res.status(200).json({ valid: false });
  }
}

async function resetPassword(req, res) {
  if (!currentShelterId() && !isBypass()) {
    return runWithoutShelter(() => resetPassword(req, res));
  }
  try {
    const { token, password } = req.body || {};
    if (!token || !password) {
      return res.status(400).json({ error: 'token and password are required' });
    }

    const policyError = await passwordPolicyError(password);
    if (policyError) {
      return res.status(400).json({ error: policyError });
    }

    const [rows] = await pool.execute(
      `SELECT user_id, reset_token_expires
       FROM users
       WHERE reset_token = ?
       LIMIT 1`,
      [hashResetToken(token)]
    );
    const user = rows[0];

    if (!user) {
      return res.status(400).json({ error: 'Invalid or expired reset link. Please request a new one.' });
    }

    if (new Date(user.reset_token_expires) < new Date()) {
      return res.status(400).json({ error: 'This reset link has expired. Please request a new one.' });
    }

    const passwordHash = await hashPassword(password);

    await pool.execute(
      `UPDATE users
         SET password = ?, reset_token = NULL, reset_token_expires = NULL, ical_token = NULL
       WHERE user_id = ?`,
      [passwordHash, user.user_id]
    );
    await destroyUserSessions(pool, user.user_id);

    return res.status(200).json({ message: 'Password reset successfully. You can now log in.' });
  } catch (error) {
    console.error('[Auth] resetPassword error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

const verifyTwoFactor = twoFactor.makeVerify({ completeSignIn });

module.exports = {
  verifyTwoFactor,
  register,
  registerAdmin,
  login,
  demoLogin,
  logout,
  logoutAll,
  getCurrentUser,
  getSessionStatus,
  listMyMemberships,
  acknowledgePrivacyNotice,
  forgotPassword,
  validateResetToken,
  resetPassword,
};
