'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const express = require('express');
const { chromium } = require('playwright');
const { buildServiceWorker } = require('../utils/serviceWorker');

const root = path.join(__dirname, '..', 'frontend');
const chromePath = process.env.PWA_BROWSER || (process.platform === 'darwin'
  ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : '/usr/bin/google-chrome');
const browserAvailable = fs.existsSync(chromePath);

test('PWA browser: browsing, offline, logout, legacy cleanup and install prompts', { skip: !browserAvailable && !process.env.PWA_BROWSER, timeout: 60000 }, async (t) => {
  const app = express();
  let version = 'one';
  app.get('/sw.js', (req, res) => res.type('js').set('Service-Worker-Allowed', '/').set('Cache-Control', 'no-cache').send(
    buildServiceWorker(fs.readFileSync(path.join(root, 'sw.js'), 'utf8'), version, fs.readFileSync(path.join(root, 'offline.html'), 'utf8'))
  ));
  app.get('/fixture-login', (req, res) => res.cookie('fixture-session', 'signed-in', { httpOnly: true }).redirect('/fixture'));
  app.get('/api/*', (req, res) => {
    if (!String(req.headers.cookie || '').includes('fixture-session=signed-in')) return res.sendStatus(401);
    res.json({ user: 'fixture volunteer', private: true });
  });
  app.post('/api/auth/logout', (req, res) => res.clearCookie('fixture-session').json({ ok: true }));
  const pageHtml = `<!doctype html><html><head><link rel="manifest" href="/public/manifest.webmanifest"></head><body>
    <div id="installPrompt"></div><button id="logout">Log out</button><main>Signed in fixture volunteer</main>
    <script type="module">import { logout } from '/js/auth.js'; import { mountInstallPrompt } from '/js/components/installPrompt.js';
    mountInstallPrompt(document.querySelector('#installPrompt')); document.querySelector('#logout').onclick = logout;</script></body></html>`;
  app.get(['/fixture', '/index.html', '/launch'], (req, res) => res.type('html').send(pageHtml));
  app.use(express.static(root));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.ok(browserAvailable, `Chromium not found: ${chromePath}`);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-pwa-'));
  t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
  const context = await chromium.launchPersistentContext(profile, { executablePath: chromePath, headless: true, userAgent: 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/120.0.0.0 Mobile Safari/537.36' });
  t.after(() => context.close());
  let page = await context.newPage();
  await page.goto(`${base}/fixture-login`);
  const cdp = await context.newCDPSession(page);
  const manifest = await cdp.send('Page.getAppManifest');
  assert.deepEqual(manifest.errors, []);
  const installability = await cdp.send('Page.getInstallabilityErrors');
  assert.deepEqual(installability.installabilityErrors, []);
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await page.reload();
  await page.evaluate(async () => {
    for (const url of ['/api/auth/me', '/api/opportunities', '/api/stats/me', '/api/applications/my-applications', '/api/volunteer/profile']) {
      const res = await fetch(url); if (!res.ok) throw new Error('fixture API failed');
    }
  });
  const entries = await page.evaluate(async () => {
    const result = [];
    for (const name of await caches.keys()) for (const req of await (await caches.open(name)).keys()) {
      const res = await (await caches.open(name)).match(req);
      result.push({ url: req.url, type: res.headers.get('content-type') });
    }
    return result;
  });
  assert.ok(entries.length > 0, 'precache installed');
  assert.ok(entries.every((entry) => !new URL(entry.url).pathname.startsWith('/api/') && !/\.html$/i.test(new URL(entry.url).pathname) && !/html/i.test(entry.type || '')), JSON.stringify(entries));
  await page.evaluate(() => {
    const e = new Event('beforeinstallprompt'); e.prompt = () => { window.prompted = true; }; e.userChoice = Promise.resolve({ outcome: 'accepted' }); window.dispatchEvent(e);
  });
  await page.getByRole('button', { name: 'Install', exact: true }).click();
  assert.equal(await page.evaluate(() => window.prompted), true);
  await context.setOffline(true);
  await page.goto(`${base}/not-visited`);
  assert.match(await page.locator('h1').innerText(), /offline/i);
  await page.close();
  await context.setOffline(false);
  page = await context.newPage();
  await page.goto(`${base}/fixture`);
  await page.evaluate(async () => { await (await caches.open('legacy-api')).put('/api/auth/me', new Response('private')); await caches.open('legacy-pages'); });
  await page.getByRole('button', { name: 'Log out' }).click();
  await page.waitForURL('**/index.html');
  assert.deepEqual(await page.evaluate(() => caches.keys()), []);
  await page.evaluate(async () => { await (await caches.open('shelterlink-v1-old')).put('/old', new Response('old')); await navigator.serviceWorker.register('/public/sw.js', { scope: '/public/' }); });
  await page.waitForFunction(async () => !(await caches.keys()).includes('shelterlink-v1-old'));
  version = 'two';
  await page.evaluate(async () => { const reg = await navigator.serviceWorker.getRegistration('/'); await reg.update(); });
  await page.waitForFunction(async () => (await caches.keys()).some((key) => key.includes('shelterlink-two-static')));
  assert.ok(!(await page.evaluate(() => caches.keys())).some((key) => key.includes('shelterlink-one')));
  const clearedByWorker = await page.evaluate(async () => {
    await caches.open('message-handler-fixture');
    const channel = new MessageChannel();
    const reply = new Promise((resolve) => { channel.port1.onmessage = (event) => resolve(event.data); });
    navigator.serviceWorker.controller.postMessage({ type: 'CLEAR_USER_CACHE' }, [channel.port2]);
    return { reply: await reply, keys: await caches.keys() };
  });
  assert.deepEqual(clearedByWorker, { reply: { ok: true }, keys: [] });
  const iosBrowser = await chromium.launch({ executablePath: chromePath, headless: true });
  t.after(() => iosBrowser.close());
  const ios = await iosBrowser.newContext({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1' });
  const phone = await ios.newPage();
  await phone.goto(`${base}/fixture`);
  await phone.getByText('Choose Add to Home Screen', { exact: false }).waitFor();
  await phone.addInitScript(() => { const now = Date.now(); Date.now = () => now + 40 * 24 * 60 * 60 * 1000; });
  await phone.reload();
  assert.equal(await phone.getByText('Choose Add to Home Screen', { exact: false }).count(), 0);
  await ios.close();
});
