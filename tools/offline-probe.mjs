// The pond with no connection (src/offline.js, src/offlineWorker.js): loads
// the published site (_site/, from npm run site) under the Pages path, as
// site-check does, and checks the copy the Home Screen's pond keeps of itself.
//
//   npm run site && node tools/offline-probe.mjs
//
// Chromium only. Playwright's WebKit forgets a page's Cache entries at the
// next navigation (a bare page with no worker shows it), so it cannot say
// what Safari keeps: that is checked on a device, opened from its Home Screen
// and then in airplane mode.
//
// The server here stands for the network. It answers as Pages does (ten
// minutes' max-age), and can be told to refuse every request (airplane mode:
// a request fails at once), to accept and say nothing (a plane's Wi-Fi with
// nothing behind it: a request hangs) and to serve a later build (a deploy:
// some files changed and offline.json, the build's list, with them).
//
// What it checks:
//   - A browser's tab keeps nothing: no worker is registered there, and
//     nothing offers to.
//   - Opened from the Home Screen (navigator.standalone, as screen-probe
//     fakes it), the pond keeps nothing either until it is asked: no worker,
//     no cache. The Full screen page's button asks, pressed once here through
//     the menu as a finger would, and gives the copy's size.
//   - Asked, the pond saves itself and says so on the Full screen page.
//     The copy is _site/ itself, walked here and not read from the build's
//     list: every file but the source maps, the worker and the list, byte
//     for byte. What remembers the asking is the worker's registration: with
//     the page's own storage emptied, a copy is still gone on with and still
//     follows a deploy, nothing pressed.
//   - With the server refusing, the pond opens from the copy, and so does
//     every place at every hour, rain, snow, a throw and the credits: no
//     request fails. It opens with the page's parameters too.
//   - With the server silent, the pond still opens, after the worker's
//     patience and no longer.
//   - A first copy that fails part-way says so, keeps what it saved, and is
//     gone on with at the next opening: nothing saved is fetched again. With
//     no copy whole, the worker's patience fails nothing: a network slower
//     than it is waited for.
//   - Nothing is asked of any origin but the site's own and the fonts': the
//     copy is the site's files, so anything else would be missing in the air.
//   - The fonts are kept by the time the page says it is saved, and with the
//     server refusing the page's stylesheet and its font files are the copy's.
//   - A deploy: the new build's copy takes the place of the old, fetching
//     only what changed (past the browser's stale copy of it), and with a
//     connection a file always comes from the network, never the copy.
//
// The fonts' hosts are made unknown to the browser, so the probe needs no
// network and the fonts' failing is part of every run. One opening is played
// them instead (playFonts): the one whose files may not come from the
// browser's own cache anyway, which a context with a route has none of.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser, patience } from './browser.mjs';

const PAGES_PATH = '/AStonesThrow/';
const WORKER = 'sw.js';
const LIST = 'offline.json';
const HASH_LENGTH = 20;        // tools/build-site.mjs
const WORKER_PATIENCE = 4000;  // src/offlineWorker.js PATIENCE
const siteDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../_site');
if (!existsSync(path.join(siteDirectory, LIST))) { console.error(`[offline-probe] no _site/${LIST}: run npm run site first`); process.exit(1); }

// The site as published, walked here: what the copy must hold.
const published = new Map();   // path under the site -> bytes
for (const entry of await readdir(siteDirectory, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile()) continue;
  const filePath = path.join(entry.parentPath, entry.name);
  published.set(path.relative(siteDirectory, filePath).split(path.sep).join('/'), await readFile(filePath));
}
const hashOf = (bytes) => createHash('sha256').update(bytes).digest('hex');
/** The files of a site (a Map by path) its copy must hold. */
const keptOf = (files) => [...files.keys()].filter((file) => !file.endsWith('.map') && file !== WORKER && file !== LIST).sort();

// The network (the header).
const network = { mode: 'up', deployed: new Map(), failing: new Set(), slow: new Map(), cacheControl: 'max-age=600', hits: new Map(), bytes: 0, held: new Set() };
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const server = createServer((request, response) => {
  if (network.mode === 'refusing') { request.socket.destroy(); return; }
  if (network.mode === 'silent') { network.held.add(request.socket); return; }
  const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
  const file = pathname.startsWith(PAGES_PATH) ? pathname.slice(PAGES_PATH.length) || 'index.html' : null;
  network.hits.set(file, (network.hits.get(file) ?? 0) + 1);
  const body = file === null || network.failing.has(file) ? undefined : network.deployed.get(file) ?? published.get(file);
  if (!body) { response.writeHead(network.failing.has(file) ? 500 : 404); response.end(); return; }
  network.bytes += body.length;
  setTimeout(() => {
    response.writeHead(200, { 'content-type': mime[path.extname(file)] ?? 'application/octet-stream', 'cache-control': network.cacheControl });
    response.end(body);
  }, network.slow.get(file) ?? 0);   // a file's answer held back so many ms
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const home = `${origin}${PAGES_PATH}`;
function setNetwork(mode) {
  network.mode = mode;
  server.closeAllConnections();   // kept-alive sockets would go on answering as before
  for (const socket of network.held) socket.destroy();
  network.held.clear();
}

// The fonts' hosts, played to a context: a stylesheet naming two files, each slow to come (a 'saved' that did not wait
// for them would be said without them), and nothing unless the network is up. The files are no fonts: nothing is set in them.
const FONT_FILES = ['https://fonts.gstatic.com/s/probe/one.woff2', 'https://fonts.gstatic.com/s/probe/two.woff2'];
const FONT_SHEET = FONT_FILES.map((fontFile, index) => `@font-face { font-family: "Probe ${index}"; src: url(${fontFile}) format("woff2"); }`).join('\n');
const FONT_DELAY = 1000;
const fontSheetAddress = new URL(JSON.parse(published.get(LIST)).fonts).href;
async function playFonts(context) {
  await context.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, async (route) => {
    try {
      if (network.mode !== 'up') { await route.abort('internetdisconnected'); return; }
      const sheet = new URL(route.request().url()).hostname === 'fonts.googleapis.com';
      if (!sheet) await new Promise((resolve) => { setTimeout(resolve, FONT_DELAY); });
      await route.fulfill({ status: 200, contentType: sheet ? 'text/css; charset=utf-8' : 'font/woff2', headers: { 'access-control-allow-origin': '*' }, body: sheet ? FONT_SHEET : 'no font' });
    } catch { /* the context closed with the request still out */ }
  });
}

const browser = await launchBrowser(['--host-resolver-rules=MAP fonts.googleapis.com ~NOTFOUND, MAP fonts.gstatic.com ~NOTFOUND']);

let latestFailures = [];   // the page last opened's, printed if the run fails
const outside = [];        // every request, of any page, to an origin not the site's nor the fonts'
/** A page in a context of its own: a browser's tab, or with `homeScreen` the Home Screen's app. Its failed requests are collected. */
async function open({ homeScreen }) {
  const context = await browser.newContext({ viewport: { width: 820, height: 1180 }, deviceScaleFactor: 1 });
  context.setDefaultTimeout(patience(60000));
  if (homeScreen) await context.addInitScript(() => Object.defineProperty(Navigator.prototype, 'standalone', { get: () => true, configurable: true }));
  const page = await context.newPage();
  const failures = latestFailures = [];
  // A request the page gave up itself (a place chosen while the last one's horizon was still coming) is no failure,
  // nor is its look for a later build's list, which is the network's to answer or not.
  page.on('requestfailed', (request) => { if (request.url().startsWith(origin) && !request.url().endsWith(LIST) && !/abort|cancel/i.test(request.failure()?.errorText ?? '')) failures.push(`failed ${request.url().slice(origin.length)} (${request.failure()?.errorText})`); });
  page.on('response', (response) => { if (response.url().startsWith(origin) && response.status() >= 400) failures.push(`${response.status()} ${response.url().slice(origin.length)}`); });
  page.on('pageerror', (error) => failures.push(`page error: ${error.message}`));
  page.on('request', (request) => { if (/^https?:/.test(request.url()) && !request.url().startsWith(origin) && !/^https:\/\/fonts\.(googleapis|gstatic)\.com\//.test(request.url())) outside.push(request.url()); });
  return { context, page, failures };
}
const started = (page) => page.waitForFunction(() => window.__pond && document.querySelector('#veil').classList.contains('gone'), null, { timeout: patience(120000) });
/** Waits until `check`, run in the page (it may be async, which waitForFunction's is not waited for), returns something true. */
async function until(page, check, argument, what, timeout = patience(180000)) {
  for (const begun = Date.now(); Date.now() - begun < timeout;) {
    if (await page.evaluate(check, argument)) return;
    await page.waitForTimeout(250);
  }
  throw new Error(`timed out waiting for ${what}`);
}
/** What the device keeps of the pond: its worker's registrations and its caches. */
const keptOn = (page) => page.evaluate(async () => ({ workers: (await navigator.serviceWorker.getRegistrations()).length, caches: (await caches.keys()).filter((name) => name.startsWith('stone-pond-')) }));
/** Waits for the Full screen page's button to offer the saving. */
const offered = (page) => page.waitForFunction(() => !document.getElementById('offline-save').hidden, null, { timeout: patience(60000) });
/** Asks for the copy: the button's press (through the menu, once, in the first opening below). */
async function ask(page) {
  await offered(page);
  await page.evaluate(() => document.getElementById('offline-save').click());
}
/** The page's report of its copy: the Full screen page's note. */
const screenNote = (page) => page.evaluate(() => document.getElementById('screen-note').textContent);
const saved = (page) => page.waitForFunction(() => document.getElementById('screen-note').textContent.includes('saved on this device'), null, { timeout: patience(180000) });
/** The copies on the device by their caches' names, the build named as the whole one, and that copy's every entry's SHA-256 by its path under the site. */
const copyOf = (page) => page.evaluate(async (scope) => {
  const names = (await caches.keys()).filter((name) => name.startsWith('stone-pond-build-'));
  const current = await (await caches.open('stone-pond-current')).match(`${scope}offline-current`);
  const whole = current ? await current.text() : null;
  const kept = {};
  if (whole) {
    const cache = await caches.open(`stone-pond-build-${whole}`);
    for (const request of await cache.keys()) {
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await (await cache.match(request)).arrayBuffer()));
      kept[request.url === scope ? 'index.html' : request.url.slice(scope.length)] = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
    }
  }
  return { names, whole, kept };
}, home);
function assertCopyIs(copy, files, what) {
  const expected = keptOf(files);
  assert.equal(copy.whole, JSON.parse(files.get(LIST)).build, `${what}: the whole copy is not this build's`);
  assert.deepEqual(copy.names, [`stone-pond-build-${copy.whole}`], `${what}: copies of other builds are still kept`);
  const kept = Object.keys(copy.kept).filter((file) => file !== 'offline-files').sort();
  assert.deepEqual(kept, expected, `${what}: the copy's files are not the site's`);
  for (const file of expected) assert.equal(copy.kept[file], hashOf(files.get(file)), `${what}: ${file} is kept with other bytes`);
}

try {
  // Local development has no worker to register: the page names one only as published.
  assert.ok(!(await readFile(path.join(siteDirectory, '../index.html'), 'utf8')).includes('offline-worker'), 'the source page names a worker: only the build may');
  const named = new RegExp(`<meta name="offline-worker" content="${WORKER}" data-megabytes="(\\d+)">`).exec(published.get('index.html').toString());
  assert.ok(named, 'the published page does not name its worker');
  const megabytes = Number(named[1]);
  const copyBytes = keptOf(published).reduce((sum, file) => sum + published.get(file).length, 0);
  assert.ok(Math.abs(megabytes - copyBytes / 1e6) <= 1, `the page gives the copy as ${megabytes} MB, and it is ${(copyBytes / 1e6).toFixed(1)}`);

  // A browser's tab keeps nothing.
  {
    const { context, page, failures } = await open({ homeScreen: false });
    await page.goto(home);
    await started(page);
    await page.waitForTimeout(3000);   // past the page's own wait before it would register (index.html)
    assert.deepEqual(await keptOn(page), { workers: 0, caches: [] }, 'a tab kept something');
    assert.equal(await page.evaluate(() => document.getElementById('offline-save').hidden), true, 'a tab offers to save the pond');
    assert.deepEqual(failures, []);
    await context.close();
    console.log('[offline-probe] a tab keeps nothing');
  }

  // A first copy that fails part-way says so and is gone on with. Nothing here may come from the browser's own
  // cache, so a second fetch of a file would show at the server. The list is taken from its end: its first file is last.
  {
    const lastSaved = keptOf(published)[0];
    network.cacheControl = 'no-store';
    network.failing.add(lastSaved);
    const { context, page } = await open({ homeScreen: true });
    await playFonts(context);
    await page.goto(home);
    await started(page);
    // Not asked, the Home Screen's pond keeps nothing: it offers, and waits.
    await offered(page);
    await page.waitForTimeout(1500);   // time for anything it should not have begun
    assert.deepEqual(await keptOn(page), { workers: 0, caches: [] }, 'the Home Screen\'s pond kept something before it was asked');
    assert.match(await screenNote(page), /Saved on this device, it also opens with no connection/);
    // Asked as a finger would: Settings, Full screen, the button, which gives the copy's size.
    await page.click('#menu-button');
    await page.click('.menu-tier[data-open="screen"]');
    assert.equal(await page.textContent('#offline-save'), `Save for offline (${megabytes} MB)`);
    await page.click('#offline-save');
    await page.waitForFunction(() => document.getElementById('screen-note').textContent.includes('could not finish saving'), null, { timeout: patience(120000) });
    assert.equal(await page.evaluate(() => { const button = document.getElementById('offline-save'); return button.hidden ? null : button.textContent; }), 'Try saving again', 'a copy that failed does not offer to try again');
    const partWay = await page.evaluate(async () => {
      const names = (await caches.keys()).filter((name) => name.startsWith('stone-pond-build-'));
      const whole = await (await caches.open('stone-pond-current')).match(new URL('offline-current', document.baseURI).href);
      return { names: names.length, entries: names.length ? (await (await caches.open(names[0])).keys()).length : 0, whole: Boolean(whole) };
    });
    assert.deepEqual(partWay, { names: 1, entries: keptOf(published).length, whole: false }, 'the first opening should keep every file but the one that failed (and its list), and name no copy whole');
    // No copy is whole, so nothing can answer in the network's place: an answer slower than the worker's patience still comes.
    network.slow.set('credits.html', WORKER_PATIENCE + 1500);
    const slow = await page.evaluate(async () => {
      const begun = performance.now();
      const response = await fetch('credits.html', { cache: 'reload' });
      return { ok: response.ok, controlled: Boolean(navigator.serviceWorker.controller), waited: performance.now() - begun };
    });
    network.slow.clear();
    assert.ok(slow.controlled, 'the worker does not answer for the page of a first opening');
    assert.ok(slow.ok && slow.waited >= WORKER_PATIENCE + 1000, `with no copy, a slow answer was not waited for (${JSON.stringify(slow)})`);
    const firstOpening = new Set(network.hits.keys());
    network.failing.clear();
    network.hits.clear();
    await page.evaluate(() => localStorage.clear());   // the asking is the worker's registration, not the page's to forget
    await page.reload();
    await started(page);
    await saved(page);
    assertCopyIs(await copyOf(page), published, 'a copy finished at a second opening');
    const again = [...network.hits.keys()].filter((file) => file.startsWith('assets/sky/') && firstOpening.has(file) && !/lakeside|meadow/.test(file));   // but the opening sky, which the page asks for itself
    assert.deepEqual(again, [], 'the second opening fetched skies the first had saved');
    assert.ok(network.hits.get(lastSaved) >= 1, 'the file that failed was not fetched again');
    // 'saved' is the fonts' too, and with no connection the page's stylesheet and its files are the copy's.
    const fontsKept = await page.evaluate(async () => (await (await caches.open('stone-pond-fonts')).keys()).map((request) => request.url).sort());
    assert.deepEqual(fontsKept, [fontSheetAddress, ...FONT_FILES].sort(), 'the page said it was saved without its fonts');
    setNetwork('refusing');
    await page.reload();
    await started(page);
    const fontsShown = await page.evaluate(async (fontFiles) => ({
      sheets: [...document.querySelectorAll('link[rel="stylesheet"]')].filter((link) => link.href.startsWith('https://fonts.googleapis.com/')).map((link) => Boolean(link.sheet)),
      files: await Promise.all(fontFiles.map((fontFile) => fetch(fontFile).then((response) => response.ok, () => false))),
    }), FONT_FILES);
    assert.deepEqual(fontsShown, { sheets: [true], files: [true, true] }, 'with no connection the fonts were not the copy\'s');
    setNetwork('up');
    await context.close();
    network.cacheControl = 'max-age=600';
    console.log(`[offline-probe] the Home Screen's pond keeps nothing until its button (${megabytes} MB) is pressed; a copy that failed part-way says so, and is gone on with, its fonts kept by the time it is saved; with none whole a slow network is waited for (${Math.round(slow.waited)} ms)`);
  }

  const { context, page, failures } = await open({ homeScreen: true });
  await page.goto(home);
  await started(page);
  assert.match(await screenNote(page), /Opened from the Home Screen/);
  await ask(page);
  await saved(page);
  assertCopyIs(await copyOf(page), published, 'the first copy');
  assert.deepEqual(failures, []);
  console.log(`[offline-probe] the copy is the site: ${keptOf(published).length} files`);

  // Airplane mode: every request fails at once, and the pond is the copy's.
  setNetwork('refusing');
  network.hits.clear();
  await page.reload();
  await started(page);
  await saved(page);   // the page says so with no connection too
  const tour = await page.evaluate(async () => {
    const pond = window.__pond, missed = [];
    let shown = 0;
    for (const card of document.querySelectorAll('#sky [data-value]')) {
      const place = card.dataset.value;
      if (await pond.setSky(place) !== place) { missed.push(place); continue; }
      for (const hour of pond.hours) {
        if (await pond.setHour(hour.name) !== hour.name) missed.push(`${place} ${hour.name}`);
        await pond.horizonReady;
        pond.advance(0);
        shown += 1;
      }
    }
    await pond.setSky('lakeside');
    await pond.setWeather('heavy-rain');
    return { shown, missed };
  });
  assert.deepEqual(tour.missed, [], 'places or hours that would not open with no connection');
  assert.ok(tour.shown >= 30, `only ${tour.shown} hours toured: the Location page's cards were not found`);
  await page.waitForFunction(() => window.__pond.raining, null, { timeout: patience(60000) });
  await page.evaluate(() => window.__pond.setWeather('heavy-snow'));
  await page.waitForFunction(() => window.__pond.snowing, null, { timeout: patience(60000) });
  await page.evaluate(() => { const pond = window.__pond; pond.setWeather('clear'); pond.throwAt(0, -1.4, { radius: 0.03 }); pond.advance(1); });
  assert.deepEqual(failures, [], 'requests failed with no connection');
  await page.goto(`${home}?sky=loch&quality=low`);
  await started(page);
  assert.equal(await page.evaluate(() => window.__pond.sky), 'loch', 'the page did not open with its parameters');
  await page.goto(`${home}credits.html`);
  assert.match(await page.title(), /\S/, 'the credits did not open with no connection');
  assert.deepEqual(failures, [], 'requests failed with no connection');
  assert.equal(network.hits.size, 0);
  assert.deepEqual(outside, [], 'the page asks another origin for something no copy can hold');
  console.log(`[offline-probe] refused every request: the pond opens, and ${tour.shown} hours of every place, rain, snow and the credits`);

  // A network that never answers: the page waits the worker's patience for it, once, and no request after waits at all.
  setNetwork('silent');
  const asked = Date.now();
  await page.goto(home, { waitUntil: 'commit' });
  const waited = Date.now() - asked;
  await started(page);
  assert.ok(waited >= WORKER_PATIENCE - 200 && waited < WORKER_PATIENCE + patience(3000), `the page came after ${waited} ms of a silent network, not about ${WORKER_PATIENCE}`);
  assert.deepEqual(failures, [], 'requests failed on a silent network');
  console.log(`[offline-probe] a silent network: the pond opens from the copy after ${waited} ms`);

  // A deploy. Two files change, and the list with them; the browser's own cache still holds the old ones.
  setNetwork('up');
  const list = JSON.parse(published.get(LIST));
  const deployed = new Map(published);
  for (const file of ['credits.html', 'assets/sky/lakeside.json']) {
    const changed = Buffer.concat([published.get(file), Buffer.from(file.endsWith('.json') ? ' ' : '<!-- a later build -->')]);
    deployed.set(file, changed);
    list.files[file] = hashOf(changed).slice(0, HASH_LENGTH);
  }
  list.build = hashOf(JSON.stringify(list.files)).slice(0, 12);
  deployed.set(LIST, Buffer.from(JSON.stringify(list)));
  network.deployed = deployed;
  network.hits.clear();
  network.bytes = 0;
  await page.evaluate(() => localStorage.clear());   // nothing pressed, nothing remembered by the page: the deploy is still followed
  await page.goto(home);
  await started(page);
  await until(page, async ({ scope, build }) => {
    const current = await (await caches.open('stone-pond-current')).match(`${scope}offline-current`);
    return current && await current.text() === build && (await caches.keys()).filter((name) => name.startsWith('stone-pond-build-')).length === 1;
  }, { scope: home, build: list.build }, 'the deployed build\'s copy');
  assertCopyIs(await copyOf(page), deployed, 'the copy after a deploy');
  assert.ok(network.hits.get('credits.html') >= 1 && network.hits.get('assets/sky/lakeside.json') >= 1, 'the changed files were not fetched from the network');
  assert.ok(network.bytes < 5e6, `a deploy of two small files fetched ${(network.bytes / 1e6).toFixed(1)} MB`);
  assert.deepEqual(failures, []);
  console.log(`[offline-probe] a deploy: the new copy took ${(network.bytes / 1e6).toFixed(2)} MB from the network`);

  // With a connection a file is the network's, not the copy's: a change no list knows of yet.
  network.deployed.set('credits.html', Buffer.from('<!doctype html><title>Newer than the copy</title>'));
  assert.equal(await page.evaluate(async () => (await (await fetch('credits.html', { cache: 'reload' })).text()).includes('Newer than the copy')), true, 'with a connection a file came from the copy');
  setNetwork('refusing');
  assert.equal(await page.evaluate(async () => (await (await fetch('credits.html', { cache: 'reload' })).text()).includes('a later build')), true, 'with no connection the file was not the deployed copy\'s');
  await context.close();
  console.log('[offline-probe] ok: the Home Screen\'s pond keeps itself whole, opens with no connection, and with one is the network\'s');
} catch (error) {
  console.error('[offline-probe] FAIL');
  console.error(error);
  for (const failure of latestFailures) console.error(`  ${failure}`);
  process.exitCode = 1;
} finally {
  await browser.close();
  setNetwork('refusing');
  server.close();
}
