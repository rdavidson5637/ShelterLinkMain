'use strict';

process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const {
  bindRequest, formatLine, installLogger, logServerErrors, wantsJson,
} = require('../utils/logger');
const { errorHandler } = require('../middleware/errorHandler');
const { noteEmailOff, resetEmailNotesForTests } = require('../utils/emailConfig');

function capture() {
  const lines = [];
  const before = process.env.LOG_FORMAT;
  process.env.LOG_FORMAT = 'json';
  const undo = installLogger({ write: (line) => lines.push(JSON.parse(line)) });
  if (before === undefined) delete process.env.LOG_FORMAT; else process.env.LOG_FORMAT = before;
  return { lines, undo };
}

test('only production logs JSON unless asked', () => {
  assert.equal(wantsJson({ NODE_ENV: 'production' }), true);
  assert.equal(wantsJson({ NODE_ENV: 'production', LOG_FORMAT: 'text' }), false);
  assert.equal(wantsJson({ NODE_ENV: 'development' }), false);
  assert.equal(wantsJson({ NODE_ENV: 'development', LOG_FORMAT: 'json' }), true);
});

test('a line has a level and message, and hides emails and database passwords', () => {
  const error = Object.assign(new Error('duplicate for sam@example.com'), { code: '23505' });
  const line = JSON.parse(formatLine('error', ['[Auth] failed:', error]));
  assert.equal(line.level, 'error');
  assert.equal(line.message, '[Auth] failed: duplicate for [email]');
  assert.equal(line.code, '23505');
  assert.match(line.stack, /logger\.test\.js/);
  assert.doesNotMatch(JSON.stringify(line), /sam@/);
  const url = formatLine('error', ['cannot reach postgresql://app:hunter2@db.example.com:5432/x now']);
  assert.doesNotMatch(url, /hunter2/);
  assert.match(url, /\[database url\] now/);
});

test('a server error names its request and route, never the id or token in the address', async () => {
  const app = express();
  app.use((req, res, next) => { req.id = 'req-1'; next(); });
  app.use(logServerErrors);
  app.use(express.json());
  app.use(bindRequest);
  const router = express.Router();
  router.post('/:token/save', async (req, res) => {
    await new Promise((resolve) => { setTimeout(resolve, 5); });
    console.error('[Thing] save error:', 'database said no');
    res.status(500).json({ error: 'Internal server error' });
  });
  router.get('/throws', (req, res, next) => next(new Error('went wrong')));
  router.get('/missing', (req, res, next) => next({ type: 'not_found', message: 'API endpoint not found' }));
  router.get('/fine', (req, res) => res.json({}));
  app.use('/api/things', router);
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => { server.once('listening', resolve); });
  const call = (method, path, body) => new Promise((resolve, reject) => {
    const req = http.request({
      port: server.address().port, host: '127.0.0.1', method, path, headers: { 'Content-Type': 'application/json' },
    }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.on('error', reject);
    req.end(body);
  });

  const { lines, undo } = capture();
  try {
    assert.equal(await call('POST', '/api/things/s3cret/save?key=s3cret', '{"a":1}'), 500);
    assert.equal(await call('GET', '/api/things/fine'), 200);
    assert.equal(await call('GET', '/api/things/missing'), 404);
    assert.equal(await call('GET', '/api/things/throws'), 500);
  } finally {
    undo();
    server.close();
  }

  const [cause, request, missing, thrown, thrownRequest] = lines;
  assert.equal(lines.length, 5, JSON.stringify(lines));
  assert.equal(cause.message, '[Thing] save error: database said no');
  for (const line of [cause, request]) {
    assert.equal(line.level, 'error');
    assert.equal(line.requestId, 'req-1');
    assert.equal(line.method, 'POST');
    assert.equal(line.route, '/api/things/:token/save');
  }
  assert.match(request.message, /^\[Request\] 500 POST \/api\/things\/:token\/save \d+ms req-1$/);
  assert.equal(missing.level, 'info', 'a bad address is not a fault');
  assert.match(thrown.stack, /went wrong/);
  assert.match(thrownRequest.message, /\[Request\] 500 GET \/api\/things\/throws/);
  assert.doesNotMatch(JSON.stringify(lines), /s3cret/);
});

test('a job says once per start that email is off', () => {
  resetEmailNotesForTests();
  const { lines, undo } = capture();
  noteEmailOff('a', 'skipped');
  noteEmailOff('a', 'skipped');
  noteEmailOff('b', 'skipped');
  undo();
  assert.deepEqual(lines.map((l) => [l.level, l.message]), [['warn', '[Job:a] skipped'], ['warn', '[Job:b] skipped']]);
});
