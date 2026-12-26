'use strict';

const { AsyncLocalStorage } = require('async_hooks');
const { inspect } = require('util');

/**
 * Production logs, one JSON object a line, so the host shows real levels and
 * every line written during a request names that request.
 *
 * Code keeps using console.*. Locally nothing changes. Set LOG_FORMAT=json to
 * get the production format on a laptop, or LOG_FORMAT=text to turn it off.
 */
const requestStore = new AsyncLocalStorage();

const LEVELS = { log: 'info', info: 'info', warn: 'warn', error: 'error' };

/** Email addresses and database passwords never belong in a log. */
function redact(text) {
  return String(text)
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]')
    .replace(/postgres(?:ql)?:\/\/\S+/gi, '[database url]');
}

/** The route as written in code ('/api/hours/:id/approve'), so no ids or tokens. */
function routeOf(req) {
  if (!req.route || typeof req.route.path !== 'string') return req.baseUrl || 'unmatched';
  let base = req.baseUrl || '';
  if (!base) {
    // Express clears baseUrl once an error leaves the router, so take the
    // front of the address, which is the fixed part the router is mounted at.
    const parts = (text) => String(text || '').split('?')[0].split('/').filter(Boolean);
    const address = parts(req.originalUrl);
    const mount = address.slice(0, Math.max(address.length - parts(req.route.path).length, 0));
    base = mount.map((part) => `/${/\d/.test(part) ? ':x' : part}`).join('');
  }
  return `${base}${req.route.path}`.replace(/(.)\/$/, '$1');
}

function formatLine(level, args, now = new Date()) {
  const error = args.find((arg) => arg instanceof Error);
  const line = {
    level,
    time: now.toISOString(),
    message: redact(args
      .map((arg) => {
        if (arg instanceof Error) return arg.message;
        return typeof arg === 'string' ? arg : inspect(arg, { depth: 3, breakLength: Infinity });
      })
      .join(' ')
      .trim()),
  };
  const req = requestStore.getStore();
  if (req) {
    line.requestId = req.id;
    line.method = req.method;
    line.route = routeOf(req);
  }
  if (error && error.code) line.code = String(error.code);
  if (error && error.stack) line.stack = redact(error.stack);
  return JSON.stringify(line);
}

function wantsJson(env = process.env) {
  if (env.LOG_FORMAT === 'json') return true;
  return env.NODE_ENV === 'production' && env.LOG_FORMAT !== 'text';
}

/** Send console.* through formatLine. Returns a function that undoes it. */
function installLogger({ target = console, write = (line) => process.stdout.write(`${line}\n`) } = {}) {
  if (!wantsJson()) return () => {};
  const originals = {};
  for (const [method, level] of Object.entries(LEVELS)) {
    originals[method] = target[method];
    target[method] = (...args) => write(formatLine(level, args));
  }
  return () => Object.assign(target, originals);
}

/**
 * One line for every request that ends in a server error. Most controllers
 * answer 500 themselves, so the error handler never sees them.
 */
function logServerErrors(req, res, next) {
  const started = process.hrtime.bigint();
  res.on('finish', () => {
    // A failing health check already logs itself and repeats every minute.
    if (res.statusCode < 500 || req.path === '/healthz' || req.path === '/api/health') return;
    const ms = Math.round(Number(process.hrtime.bigint() - started) / 1e6);
    requestStore.run(req, () => {
      console.error(`[Request] ${res.statusCode} ${req.method} ${routeOf(req)} ${ms}ms ${req.id || '-'}`);
    });
  });
  next();
}

/**
 * Remember the request for every line logged while it is handled. Goes after
 * the body parsers and session, which lose the context.
 */
function bindRequest(req, res, next) {
  requestStore.run(req, next);
}

module.exports = {
  bindRequest,
  formatLine,
  installLogger,
  logServerErrors,
  redact,
  routeOf,
  wantsJson,
};
