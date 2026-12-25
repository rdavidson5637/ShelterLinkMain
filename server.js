const express = require('express');
const session = require('express-session');
const PgSession = require('connect-pg-simple')(session);
const cors = require('cors');
const helmet = require('helmet');
const compression = require('compression');
const dotenv = require('dotenv');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { testConnection, pgPool, sessionPool, closePool, pool } = require('./config/database');
const { sanitizeInput } = require('./middleware/sanitize');
const { bindShelter, activeShelterPage } = require('./middleware/shelter');
const { apiLimiter } = require('./middleware/rateLimiter');
const { errorHandler } = require('./middleware/errorHandler');
const { validateEnv, logStartupWarnings } = require('./utils/validateEnv');
const { corsOriginDelegate } = require('./utils/corsOrigins');
const {
  sessionCookieOptions,
  DEFAULT_SESSION_MS,
  enforceSessionLifetime,
} = require('./utils/sessionCookie');
const { securityHeaders, permissionsPolicy } = require('./utils/securityHeaders');
const { buildServiceWorker, getSwVersion } = require('./utils/serviceWorker');
const { logPendingMigrations } = require('./utils/pendingMigrations');

dotenv.config();
validateEnv();
logStartupWarnings();

const app = express();
app.use((req, res, next) => {
  const id = crypto.randomUUID();
  req.id = id;
  res.setHeader('X-Request-Id', id);
  next();
});
app.set('etag', false);
app.set('trust proxy', 1);
app.disable('x-powered-by');

app.use(helmet(securityHeaders(process.env.NODE_ENV === 'production')));
app.use(permissionsPolicy);

app.use(compression());

// Credentialed CORS: production allowlists https://shelterlink.online (plus
// APP_URL / CORS_ORIGINS). Non-production allows localhost only. Same-origin
// browser requests do not use CORS.
app.use(cors({
  origin: corsOriginDelegate,
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
}));

// Never serve the stale localhost API config/auth files, even if restored —
// these were deleted (superseded by frontend/js/config.js and auth.js) but a
// backup or stale deploy artifact could still drop them back on disk.
app.get('/public/js/config.js', (req, res) => {
  res.status(404).type('text/plain').send('Not found');
});
app.get('/public/js/auth.js', (req, res) => {
  res.status(404).type('text/plain').send('Not found');
});

const swSource = fs.readFileSync(path.join(__dirname, 'frontend', 'sw.js'), 'utf8');
const swBody = buildServiceWorker(swSource, getSwVersion(), fs.readFileSync(path.join(__dirname, 'frontend', 'offline.html'), 'utf8'));
app.get('/sw.js', (req, res) => {
  res.set({
    'Content-Type': 'application/javascript; charset=utf-8',
    'Cache-Control': 'no-cache',
    'Service-Worker-Allowed': '/',
  });
  res.send(swBody);
});

// Public discoverability (SL-LATER-24). Registered before express.static so
// these win over frontend/robots.txt and any static sitemap file.
const { getSitemap, getRobots } = require('./controllers/seoController');
app.get('/sitemap.xml', apiLimiter, getSitemap);
app.get('/robots.txt', apiLimiter, getRobots);

// The platform owner page is only served through the gated /platform/shelters
// route below. Its file sits under frontend/, so stop express.static serving
// it directly.
const PLATFORM_SHELTERS_PAGE = path.join(__dirname, 'frontend', 'pages', 'platform-shelters.html');
const NOT_FOUND_PAGE = path.join(__dirname, 'frontend', 'pages', 'error', '404.html');
app.use((req, res, next) => {
  let p = req.path;
  try { p = decodeURIComponent(p); } catch { return next(); }
  if (path.posix.normalize(p).toLowerCase() !== '/pages/platform-shelters.html') return next();
  return res.status(404).sendFile(NOT_FOUND_PAGE);
});

app.use(express.static(path.join(__dirname, 'frontend'), {
  setHeaders(res, filePath) {
    const rel = filePath.replace(/\\/g, '/');
    if (rel.includes('/public/css/vendor/') || rel.includes('/public/js/vendor/')) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      return;
    }
    if (
      rel.includes('/public/icons/') ||
      rel.includes('/public/images/') ||
      rel.includes('/public/fonts/')
    ) {
      res.setHeader('Cache-Control', 'public, max-age=604800');
      return;
    }
    res.setHeader('Cache-Control', 'no-cache');
  },
}));

// Body parsers
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Prevent API response caching
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

// Sessions — no fallback secret. Production already exited if this is weak.
const SESSION_SECRET = process.env.SESSION_SECRET;
if (!SESSION_SECRET) {
  console.error('\u2717 SESSION_SECRET is required. Set it in .env (see .env.example).');
  process.exit(1);
}

const sessionStore = new PgSession({
  pool: sessionPool,
  createTableIfMissing: false,
  pruneSessionInterval: 900,
});

app.use(session({
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  rolling: true,
  store: sessionStore,
  cookie: {
    ...sessionCookieOptions(),
    maxAge: DEFAULT_SESSION_MS, // 1 hour of inactivity
  },
}));
// Only opted-in volunteer sessions may outlive the 1-hour default.
app.use(enforceSessionLifetime);

// Sanitize incoming request input before route controllers.
app.use(sanitizeInput);
app.use('/api', apiLimiter);

const {
  isAuthenticated,
  restrictKioskSession,
} = require('./middleware/auth');

const { boundQueryInput, positiveParam } = require('./middleware/validate');

app.use('/api', restrictKioskSession);
app.use('/api', bindShelter);
app.use('/api', boundQueryInput);

// Routes
const authRoutes = require('./routes/auth');
const profileRoutes = require('./routes/profile');
const opportunityRoutes = require('./routes/opportunities');
const applicationRoutes = require('./routes/applications');
const hoursRoutes = require('./routes/hours');
const adminRoutes = require('./routes/admin');
const exportRoutes = require('./routes/export');
const publicRoutes = require('./routes/public');
const statsRoutes = require('./routes/stats');
const qualificationRoutes = require('./routes/qualifications');
const trainingRoutes = require('./routes/training');
const customFieldRoutes = require('./routes/customFields');
const inductionChecklistRoutes = require('./routes/inductionChecklist');
const trainingGatesRoutes = require('./routes/trainingGates');
const buddyRoutes = require('./routes/buddy');
const volunteerShiftNoteRoutes = require('./routes/volunteerShiftNotes');
const resourceRoutes = require('./routes/resources');
const announcementRoutes = require('./routes/announcements');
const wishlistRoutes = require('./routes/wishlist');
const eventRoutes = require('./routes/events');
const volunteerCheckinRoutes = require('./routes/volunteerCheckins');
const waiverRoutes = require('./routes/waivers');
const documentRoutes = require('./routes/documents');
const tagRoutes = require('./routes/tags');
const feedbackRoutes = require('./routes/feedback');
const groupBookingRoutes = require('./routes/groupBookings');
const kioskRoutes = require('./routes/kiosk');
const checkinRoutes = require('./routes/checkin');
const animalRoutes = require('./routes/animals');
const fosterRoutes = require('./routes/fosters');
const transportRoutes = require('./routes/transport');
const mileageRoutes = require('./routes/mileage');
const incidentRoutes = require('./routes/incidents');
const threadRoutes = require('./routes/threads');
const vettingRoutes = require('./routes/vetting');
const pushRoutes = require('./routes/push');
const templateRoutes = require('./routes/templates');
const shiftPatternRoutes = require('./routes/shiftPatterns');
const platformRoutes = require('./routes/platform');
const { isPlatformOwnerPage } = require('./middleware/platformOwner');
const {
  myShiftsIcs,
  getMyIcalToken,
  resetMyIcalToken,
  applicationIcs,
} = require('./controllers/publicController');

app.use('/api/auth', authRoutes);
app.use('/api/volunteer', profileRoutes);
app.use('/api/opportunities', opportunityRoutes);
app.use('/api/applications', applicationRoutes);
app.use('/api/hours', hoursRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/export', exportRoutes);
app.use('/api/public', publicRoutes);
app.use('/api/stats', statsRoutes);
app.use('/api/qualifications', qualificationRoutes);
app.use('/api/training', trainingRoutes);
app.use('/api/custom-fields', customFieldRoutes);
app.use('/api/induction-checklist', inductionChecklistRoutes);
app.use('/api/training-gates', trainingGatesRoutes);
app.use('/api/buddy', buddyRoutes);
app.use('/api/volunteer-shift-notes', volunteerShiftNoteRoutes);
app.use('/api/resources', resourceRoutes);
app.use('/api/announcements', announcementRoutes);
app.use('/api/wishlist', wishlistRoutes);
app.use('/api/events', eventRoutes);
app.use('/api/volunteer-checkins', volunteerCheckinRoutes);
app.use('/api/waivers', waiverRoutes);
app.use('/api/documents', documentRoutes);
app.use('/api/tags', tagRoutes);
app.use('/api/feedback', feedbackRoutes);
app.use('/api/group-bookings', groupBookingRoutes);
app.use('/api/kiosk', kioskRoutes);
app.use('/api/checkin', checkinRoutes);
app.use('/api/animals', animalRoutes);
app.use('/api/fosters', fosterRoutes);
app.use('/api/transport', transportRoutes);
app.use('/api/mileage', mileageRoutes);
app.use('/api/incidents', incidentRoutes);
app.use('/api/threads', threadRoutes);
app.use('/api/vetting', vettingRoutes);
app.use('/api/push', pushRoutes);
app.use('/api/opportunity-templates', templateRoutes);
app.use('/api/shift-patterns', shiftPatternRoutes);
app.use('/api/platform', platformRoutes);
app.get('/api/my-shifts.ics', myShiftsIcs);
app.get('/api/me/ical-feed', isAuthenticated, getMyIcalToken);
app.post('/api/me/ical-feed/reset', isAuthenticated, resetMyIcalToken);
app.get(
  '/api/applications/:id/ics',
  (req, res, next) => positiveParam('id')(req, res, next, req.params.id),
  isAuthenticated,
  applicationIcs
);

app.get('/api/health', async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT 1 AS ok');
    if (!rows || !rows.length) throw new Error('empty');
    return res.status(200).json({ status: 'ok' });
  } catch {
    console.error('[health] check failed');
    return res.status(503).json({ status: 'unavailable' });
  }
});

app.get('/healthz', async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT 1 AS ok');
    if (!rows || !rows.length) throw new Error('empty');
    return res.status(200).json({ db: true });
  } catch {
    return res.status(503).json({ db: false });
  }
});

// Serve index.html for root route
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'frontend', 'index.html'));
});

app.get('/kiosk', (req, res) => {
  res.sendFile(path.join(__dirname, 'frontend', 'kiosk.html'));
});

// Volunteer sign-up. Plain /register stays on the Assisi default.
// /join/<slug> only serves the form for an active shelter; an unknown or
// suspended slug gets the 404 page rather than a form that would sign up to
// Assisi or to a shelter that is not running.
const REGISTER_PAGE = path.join(__dirname, 'frontend', 'register.html');
app.get('/register', (req, res) => res.sendFile(REGISTER_PAGE));
app.get('/join/:slug', apiLimiter, activeShelterPage(REGISTER_PAGE));

// Public shelter pages. The page reads the slug from its own path and sends
// it to the API as ?shelter=<slug>; the API resolves it. Same rule as
// /join: an unknown or suspended slug gets the 404 page, never a board or
// form that would quietly fall back to Assisi.
const SHELTER_PAGES = {
  '': { file: path.join(__dirname, 'frontend', 'index.html'), pageKey: 'home' },
  '/opportunities': {
    file: path.join(__dirname, 'frontend', 'pages', 'opportunities.html'),
    pageKey: 'opportunities',
  },
  '/group-booking': {
    file: path.join(__dirname, 'frontend', 'pages', 'group-booking.html'),
    pageKey: 'group-booking',
  },
};
for (const [suffix, { file, pageKey }] of Object.entries(SHELTER_PAGES)) {
  app.get(`/s/:slug${suffix}`, apiLimiter, activeShelterPage(file, pageKey));
}

// One-time invite link from an invite email: /invite#<token>. The token is
// in the fragment, so it never reaches the server; the page reads it and
// checks it by POST. no-referrer and no-store are kept as belt and braces,
// and the service worker skips /invite too.
const INVITE_PAGE = path.join(__dirname, 'frontend', 'invite.html');
const { invitePageLimiter } = require('./middleware/rateLimiter');
app.get('/invite', invitePageLimiter, (req, res) => {
  res.set({
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
    'X-Robots-Tag': 'noindex',
  });
  res.sendFile(INVITE_PAGE);
});

// Public form for a charity to ask to join. Applications wait for a
// platform owner at /platform/shelters; nothing goes live from here.
const APPLY_PAGE = path.join(__dirname, 'frontend', 'apply.html');
app.get('/apply', (req, res) => res.sendFile(APPLY_PAGE));

app.get('/launch', require('./controllers/launchController').launch);

// Platform owner queue. Anyone not in platform_owners gets the 404 page.
app.get(
  '/platform/shelters',
  isPlatformOwnerPage(NOT_FOUND_PAGE),
  (req, res) => res.sendFile(PLATFORM_SHELTERS_PAGE)
);

// Health/test route for API
app.get('/api', (req, res) => {
  res.send('ShelterLink API Running');
});

// 404 handler for API routes only
app.use('/api/*', (req, res, next) => {
  next({
    type: 'not_found',
    message: 'API endpoint not found',
  });
});

// 404 handler for non-API routes (frontend pages)
app.use((req, res, next) => {
  if (req.path.startsWith('/api')) {
    return next();
  }
  return res
    .status(404)
    .sendFile(path.join(__dirname, 'frontend', 'pages', 'error', '404.html'));
});

// Last middleware: centralized API error handler.
app.use(errorHandler);

const PORT = Number(process.env.PORT) || 3000;
let httpServer = null;
let shuttingDown = false;

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[Shutdown] ${signal} received, closing...`);
  const scheduler = require('./utils/scheduler');
  scheduler.stop();
  const force = setTimeout(() => {
    console.error('[Shutdown] Timed out, exiting');
    process.exit(1);
  }, 10000);
  if (typeof force.unref === 'function') force.unref();

  const finish = async () => {
    try {
      await closePool();
    } catch (err) {
      console.error('[Shutdown] pool close error:', err.message);
    }
    process.exit(0);
  };

  if (!httpServer) {
    finish();
    return;
  }
  httpServer.close(() => {
    finish();
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', (reason) => {
  const message = reason && reason.message ? reason.message : 'unhandled rejection';
  console.error('[process] unhandledRejection:', String(message).replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]'));
});
process.on('uncaughtException', (err) => {
  console.error('[process] uncaughtException:', err && err.message ? err.message : 'uncaught exception');
  shutdown('uncaughtException');
});

async function startServer() {
  try {
    console.log('Testing database connection...');
    await testConnection();
    console.log('✓ Database connection successful!');
    await logPendingMigrations(pgPool);

    if (process.env.NODE_ENV !== 'test') {
      const scheduler = require('./utils/scheduler');
      const { registerAllJobs } = require('./jobs');
      registerAllJobs();
      scheduler.start();
    }

    httpServer = app.listen(PORT, () => {
      console.log(`✓ Server running on port ${PORT}`);
      console.log(`✓ Frontend files served from: ${path.join(__dirname, 'frontend')}`);
      const publicUrl = process.env.APP_URL || `http://localhost:${PORT}`;
      console.log(`✓ Access your app at: ${publicUrl}`);
    });
  } catch (error) {
    console.error('✗ Failed to connect to database:', error.message);
    console.error('  Check DATABASE_URL (Supabase session pooler, port 5432) or local DB_* values.');
    process.exit(1);
  }
}

if (require.main === module) {
  startServer();
}

module.exports = { app, startServer };
