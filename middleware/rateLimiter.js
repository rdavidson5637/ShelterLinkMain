const rateLimit = require('express-rate-limit');
const ipKeyGenerator = rateLimit.ipKeyGenerator;
const { createPgRateLimitStore } = require('./pgRateLimitStore');

function positiveInt(name, fallback) {
  const raw = process.env[name];
  if (raw == null || String(raw).trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return fallback;
  return Math.floor(value);
}

const WINDOW_MS = positiveInt('RATE_LIMIT_WINDOW_MS', 15 * 60 * 1000);

const LIMITS = {
  login: positiveInt('RATE_LIMIT_LOGIN', 15),
  loginAccount: positiveInt('RATE_LIMIT_LOGIN_ACCOUNT', 5),
  api: positiveInt('RATE_LIMIT_API', 300),
  apiUser: positiveInt('RATE_LIMIT_API_USER', 1500),
  register: positiveInt('RATE_LIMIT_REGISTER', 8),
  registerEmail: positiveInt('RATE_LIMIT_REGISTER_EMAIL', 3),
  forgotPassword: positiveInt('RATE_LIMIT_FORGOT', 5),
  forgotAccount: positiveInt('RATE_LIMIT_FORGOT_ACCOUNT', 5),
  resetPassword: positiveInt('RATE_LIMIT_RESET', 8),
  invitePage: positiveInt('RATE_LIMIT_INVITE_PAGE', 60),
  inviteCheck: positiveInt('RATE_LIMIT_INVITE_CHECK', 30),
  inviteAccept: positiveInt('RATE_LIMIT_INVITE', 8),
  shelterApply: positiveInt('RATE_LIMIT_SHELTER_APPLY', 5),
  shelterApplyEmail: positiveInt('RATE_LIMIT_SHELTER_APPLY_EMAIL', 3),
  message: positiveInt('RATE_LIMIT_MESSAGE', 10),
  groupBooking: positiveInt('RATE_LIMIT_GROUP_BOOKING', 8),
  groupBookingEmail: positiveInt('RATE_LIMIT_GROUP_BOOKING_EMAIL', 3),
  pushTest: positiveInt('RATE_LIMIT_PUSH_TEST', 3),
  twoFactorAccount: positiveInt('RATE_LIMIT_2FA_ACCOUNT', 10),
};

// Friendly JSON bodies so public forms can show the text, not a bare status.
const MSG = {
  register: { error: 'Too many registration attempts from this connection. Please try again in 15 minutes.' },
  registerEmail: { error: 'Too many registration attempts for this email. Please try again in 15 minutes.' },
  shelterApply: { error: 'Too many applications from this connection. Please try again later.' },
  shelterApplyEmail: { error: 'Too many applications for this email. Please try again later.' },
  groupBooking: { error: 'Too many group booking requests. Please try again later.' },
  groupBookingEmail: { error: 'Too many group booking requests for this email. Try again tomorrow.' },
};

// Shared Postgres counters in production so replicas enforce one budget.
// RATE_LIMIT_STORE=postgres enables it elsewhere; =memory forces in-process.
function useSharedStore() {
  const mode = String(process.env.RATE_LIMIT_STORE || '').trim().toLowerCase();
  if (mode === 'memory') return false;
  if (mode === 'postgres' || mode === 'pg') return true;
  return process.env.NODE_ENV === 'production';
}

function storeFor(prefix) {
  if (!useSharedStore()) return undefined;
  return createPgRateLimitStore(prefix);
}

const loginLimiter = rateLimit({
  windowMs: WINDOW_MS,
  max: LIMITS.login,
  message: 'Too many login attempts. Please try again in 15 minutes.',
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  store: storeFor('rl:login:'),
});

// Failed attempts for one email from one IP. Another IP is a separate counter.
// The window expires on its own. No staff action is required.
const loginAccountLimiter = rateLimit({
  windowMs: WINDOW_MS,
  max: LIMITS.loginAccount,
  message: 'Too many login attempts. Please try again in 15 minutes.',
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  store: storeFor('rl:login-acct:'),
  keyGenerator(req) {
    const email = String((req.body && req.body.email) || '').trim().toLowerCase();
    const ip = ipKeyGenerator(req.ip);
    if (email) return `acct:${email}|${ip}`;
    return ip;
  },
});

// Wrong two-factor codes for one account, from any IP. Keyed on the user
// waiting at the code step (or signed in, for turning 2FA off), so starting a
// fresh password step does not reset the count.
const twoFactorAccountLimiter = rateLimit({
  windowMs: WINDOW_MS,
  max: LIMITS.twoFactorAccount,
  message: { error: 'Too many wrong codes. Please try again in 15 minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  keyGenerator(req) {
    const pending = req.session && req.session.pendingTwoFactor;
    const userId = (pending && pending.userId) || (req.session && req.session.userId);
    if (userId) return `2fa:${userId}`;
    return ipKeyGenerator(req.ip || 'anon');
  },
});

function signedInUserId(req) {
  return (req.session && req.session.userId) || null;
}

function apiLimitFor(req) {
  if (process.env.NODE_ENV === 'test') return 10000;
  return signedInUserId(req) ? LIMITS.apiUser : LIMITS.api;
}

function apiLimitKey(req) {
  const userId = signedInUserId(req);
  return userId ? `user:${userId}` : ipKeyGenerator(req.ip || 'anon');
}

// General API limit. Signed-out traffic is counted per IP. Signed-in people
// get their own budget: a dashboard load is 14 to 24 requests, and everyone at
// a shelter shares one IP, so a shared 300 ran out in about 12 page loads.
// The user id comes from the server-side session, never from the request.
const apiLimiter = rateLimit({
  windowMs: WINDOW_MS,
  max: apiLimitFor,
  keyGenerator: apiLimitKey,
  message: 'Too many requests. Please try again later.',
  standardHeaders: true,
  legacyHeaders: false,
  store: storeFor('rl:api:'),
});

const registerLimiter = rateLimit({
  windowMs: WINDOW_MS,
  max: LIMITS.register,
  message: MSG.register,
  standardHeaders: true,
  legacyHeaders: false,
  store: storeFor('rl:register:'),
});

// Same email from any IP. Stops a bot rotating addresses through one inbox.
const registerEmailLimiter = rateLimit({
  windowMs: WINDOW_MS,
  max: LIMITS.registerEmail,
  message: MSG.registerEmail,
  standardHeaders: true,
  legacyHeaders: false,
  store: storeFor('rl:register-email:'),
  keyGenerator(req) {
    const email = String((req.body && req.body.email) || '')
      .trim()
      .toLowerCase()
      .replace(/[\r\n]/g, '');
    return email ? `reg:${email}` : ipKeyGenerator(req.ip);
  },
});

const forgotPasswordLimiter = rateLimit({
  windowMs: WINDOW_MS,
  max: LIMITS.forgotPassword,
  message: 'Too many password reset requests. Please try again later.',
  standardHeaders: true,
  legacyHeaders: false,
  store: storeFor('rl:forgot:'),
});

const forgotAccountLimiter = rateLimit({
  windowMs: WINDOW_MS,
  max: LIMITS.forgotAccount,
  message: 'Too many password reset requests. Please try again later.',
  standardHeaders: true,
  legacyHeaders: false,
  store: storeFor('rl:forgot-acct:'),
  keyGenerator(req) {
    const email = String((req.body && req.body.email) || '').trim().toLowerCase();
    if (email) return `forgot:${email}`;
    return ipKeyGenerator(req.ip);
  },
});

const resetPasswordLimiter = rateLimit({
  windowMs: WINDOW_MS,
  max: LIMITS.resetPassword,
  message: 'Too many password reset attempts. Please try again later.',
  standardHeaders: true,
  legacyHeaders: false,
  store: storeFor('rl:reset:'),
});

// Invite links. Tokens are 256-bit, so these are about load and noise, not
// guessing. Separate counters so loading the page and checking the link
// (which a person may do several times, or several people behind one NAT)
// never use up the attempts left for actually creating the account.
const invitePageLimiter = rateLimit({
  windowMs: WINDOW_MS,
  max: LIMITS.invitePage,
  message: 'Too many requests. Please try again later.',
  standardHeaders: true,
  legacyHeaders: false,
  store: storeFor('rl:invite-page:'),
});

const inviteCheckLimiter = rateLimit({
  windowMs: WINDOW_MS,
  max: LIMITS.inviteCheck,
  message: 'Too many invite checks. Please try again later.',
  standardHeaders: true,
  legacyHeaders: false,
  store: storeFor('rl:invite-check:'),
});

const inviteAcceptLimiter = rateLimit({
  windowMs: WINDOW_MS,
  max: LIMITS.inviteAccept,
  message: 'Too many invite attempts. Please try again later.',
  standardHeaders: true,
  legacyHeaders: false,
  store: storeFor('rl:invite-accept:'),
});

// Public shelter applications. Real charities apply once; this keeps the
// platform owner's queue free of floods.
const shelterApplyLimiter = rateLimit({
  windowMs: WINDOW_MS,
  max: LIMITS.shelterApply,
  message: MSG.shelterApply,
  standardHeaders: true,
  legacyHeaders: false,
  store: storeFor('rl:shelter-apply:'),
});

const shelterApplyEmailLimiter = rateLimit({
  windowMs: WINDOW_MS,
  max: LIMITS.shelterApplyEmail,
  message: MSG.shelterApplyEmail,
  standardHeaders: true,
  legacyHeaders: false,
  store: storeFor('rl:shelter-apply-email:'),
  keyGenerator(req) {
    const email = String((req.body && req.body.contact_email) || '')
      .trim()
      .toLowerCase()
      .replace(/[\r\n]/g, '');
    return email ? `apply:${email}` : ipKeyGenerator(req.ip);
  },
});

const messageLimiter = rateLimit({
  windowMs: WINDOW_MS,
  max: LIMITS.message,
  message: 'Too many message sends. Please try again later.',
  standardHeaders: true,
  legacyHeaders: false,
  store: storeFor('rl:message:'),
});

const groupBookingLimiter = rateLimit({
  windowMs: WINDOW_MS,
  max: LIMITS.groupBooking,
  message: MSG.groupBooking,
  standardHeaders: true,
  legacyHeaders: false,
  store: storeFor('rl:group:'),
});

const groupBookingEmailLimiter = rateLimit({
  windowMs: 24 * 60 * 60 * 1000,
  max: LIMITS.groupBookingEmail,
  message: MSG.groupBookingEmail,
  standardHeaders: true,
  legacyHeaders: false,
  store: storeFor('rl:group-email:'),
  keyGenerator(req) {
    const email = String((req.body && req.body.contact_email) || '')
      .trim()
      .toLowerCase()
      .replace(/[\r\n]/g, '');
    return email ? `group:${email}` : 'group:missing';
  },
});

const pushTestLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: LIMITS.pushTest,
  store: storeFor('rl:push-test:'),
  keyGenerator: (req) => {
    if (req.session && req.session.userId) return `user:${req.session.userId}`;
    return ipKeyGenerator(req.ip || 'anon');
  },
  message: { error: 'Too many test notifications. Try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
});
pushTestLimiter.max = LIMITS.pushTest;

module.exports = {
  LIMITS,
  WINDOW_MS,
  useSharedStore,
  loginLimiter,
  loginAccountLimiter,
  twoFactorAccountLimiter,
  apiLimiter,
  apiLimitFor,
  apiLimitKey,
  registerLimiter,
  registerEmailLimiter,
  forgotPasswordLimiter,
  forgotAccountLimiter,
  resetPasswordLimiter,
  invitePageLimiter,
  inviteCheckLimiter,
  inviteAcceptLimiter,
  shelterApplyLimiter,
  shelterApplyEmailLimiter,
  groupBookingLimiter,
  groupBookingEmailLimiter,
  messageLimiter,
  pushTestLimiter,
};
