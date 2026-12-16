// Playing with no connection: the page's side of it. Opened from the Home
// Screen (src/screen.js openedAsApp) and asked to, the published pond keeps a
// whole copy of itself on the device, every place, hour and thing, and opens
// from it when there is no network: a flight, a lake out of reach of a mast.
// This saves the copy and reports how the saving goes; the service worker
// (src/offlineWorker.js) answers from it, and says when.
//
// Only the Home Screen's pond can keep itself (an iPhone or iPad can empty a
// tab's storage after a week unvisited but never a Home Screen app's), and
// only once it is asked to: the copy is every sky's photo, some 50 MB, which
// is not taken unasked, least of all over a phone's data. The asking is the
// Full screen page's button (index.html), and what remembers it is the
// worker's registration itself: where the site has one, the copy is kept up
// at every opening with nothing pressed, as is a copy from before there was
// any asking. Until then nothing is registered and no cache is opened: the
// look for a registration makes nothing, where caches.open would make the
// very cache it looked for. And only the published site keeps itself:
// the build (tools/build-site.mjs) writes the worker, lists the site in
// offline.json ({ build, files: { path: hash }, fonts }: every file published
// but the source maps, each with the start of its SHA-256; `build` a hash of
// the list; `fonts` the page's Google Fonts stylesheet) and names the worker
// in the page (<meta name="offline-worker">, with the copy's size for the
// button to give), so local development and the tools' frames are never
// answered from a copy.
//
// Saving, once it is asked for and at each opening after: the
// list is fetched; if its build is not the one kept, every file is put in a
// cache named for the build, its bytes checked against the list's hash (so
// the copy is one build's, whatever the browser's or the host's caches still
// hold of the build before: a file that does not match is asked for again
// past them). A file a copy already on the device holds unchanged is taken
// from there, so a deploy downloads only what it changed, and a download cut
// short (the connection, the app put away) goes on from what it had. Only
// when every file is in is the copy named as the whole one, which is what
// the worker answers from, and the copies before it deleted. It is the page
// that downloads, not the worker in its installing: the page is there for as
// long as the pond is open, where a browser stops a worker when it likes and
// an installing that fails must begin again.
//
// The fonts (the Google Fonts stylesheet the page links and the files it
// names) are kept in a cache of their own, the stylesheet last, so that one
// kept names only files that are. They go in beside the files and 'saved'
// waits for them, though not for long: their failing fails nothing, and the
// page with no connection is then set in the device's own faces.
//
// The states, in keepOffline's report:
//   'none'    cannot be kept here: a browser's tab, local development, a
//             browser without service workers; or not yet looked
//   'offered' can be, and has not been asked for: `megabytes` is its size
//   'saving'  the first copy is downloading: `saved` of `total` files so far
//   'saved'   a whole copy is on the device. It stays so while a later
//             build's downloads behind it.
//   'failed'  the first copy could not be finished. What was saved is kept;
//             it goes on when the connection returns, when the pond comes
//             back to the front, when asked again, or at the next opening.
import { openedAsApp } from './screen.js';

// The copy's names, src/offlineWorker.js's too: change both.
const BUILD_PREFIX = 'stone-pond-build-';
const CURRENT_CACHE = 'stone-pond-current';
const FONT_CACHE = 'stone-pond-fonts';
const SAVING = 'X-Offline-Copy';   // a header on the saving's own requests, which the worker leaves to the network

const LIST = 'offline.json';
const HASH_LENGTH = 20;      // hex digits of SHA-256 the list gives for a file (tools/build-site.mjs)
const LANES = 4;             // files fetched at once
const TRIES = 3;             // at one file, before the copy is given up until the connection returns
const TRY_AGAIN_AFTER = 4000;   // ms between them
const FONT_PATIENCE = 15000; // ms 'saved' waits for the fonts once the files are in; they go on behind it after

const site = new URL('./', document.baseURI).href;   // the site's folder: the worker's scope
const CURRENT_KEY = new URL('offline-current', site).href;
const LIST_KEY = new URL('offline-files', site).href;   // each copy's own list, for the next build's to take unchanged files by
/** Where a published file is kept: its own URL, the page under the folder's (what the Home Screen opens). */
const keptAt = (file) => (file === 'index.html' ? site : new URL(file, site).href);
const pause = (milliseconds) => new Promise((resolve) => { setTimeout(resolve, milliseconds); });

async function hashOf(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('').slice(0, HASH_LENGTH);
}

/** The build whose copy is whole, or null. */
async function wholeBuild() {
  const current = await (await caches.open(CURRENT_CACHE)).match(CURRENT_KEY);
  return current ? current.text() : null;
}

/** The other copies on the device, whole or not, each with the list it was saved from. */
async function otherCopies(name) {
  const copies = [];
  for (const other of await caches.keys()) {
    if (!other.startsWith(BUILD_PREFIX) || other === name) continue;
    const cache = await caches.open(other);
    const list = await cache.match(LIST_KEY);
    if (list) copies.push({ cache, files: await list.json() });
  }
  return copies;
}

async function saveFile(cache, others, file, hash) {
  const key = keptAt(file);
  if (await cache.match(key)) return;   // saved at an opening before
  for (const other of others) {
    if (other.files[file] !== hash) continue;
    const kept = await other.cache.match(key);
    if (kept) { await cache.put(key, kept); return; }
  }
  // The browser's own copy first (what the page has just downloaded), then past every cache.
  for (const mode of ['default', 'reload']) {
    const response = await fetch(new URL(file, site), { cache: mode, headers: { [SAVING]: '1' } });
    if (!response.ok) throw new Error(`${file}: ${response.status}`);
    const bytes = await response.arrayBuffer();
    if (await hashOf(bytes) !== hash) continue;
    await cache.put(key, new Response(bytes, { headers: { 'Content-Type': response.headers.get('Content-Type') ?? 'application/octet-stream' } }));
    return;
  }
  throw new Error(`${file} is not this build's`);
}

/** The stylesheet the page links and every font file it names. Their failing fails nothing: the page is then set in the device's own faces. */
async function saveFonts(sheet) {
  if (!sheet) return;
  const cache = await caches.open(FONT_CACHE);
  const address = new URL(sheet).href;   // as the page's own request spells it
  const response = await fetch(address);
  if (!response.ok) return;
  const text = await response.text();
  const fontFiles = [...text.matchAll(/url\((https:\/\/fonts\.gstatic\.com\/[^)]+)\)/g)].map((match) => match[1]);
  await Promise.all(fontFiles.map(async (fontFile) => {
    if (await cache.match(fontFile)) return;
    const font = await fetch(fontFile);
    if (font.ok) await cache.put(fontFile, font);
  }));
  await cache.put(address, new Response(text, { headers: { 'Content-Type': 'text/css; charset=utf-8' } }));
}

/**
 * Save the build `list` names, going on from whatever of it is on the device;
 * `onFile(saved, total)` as each file is in. Resolves once the copy is whole
 * and named so; rejects if a file cannot be had.
 */
async function saveBuild(list, onFile) {
  const name = `${BUILD_PREFIX}${list.build}`;
  const cache = await caches.open(name);
  await cache.put(LIST_KEY, new Response(JSON.stringify(list.files), { headers: { 'Content-Type': 'application/json' } }));
  const others = await otherCopies(name);
  const waiting = Object.keys(list.files);
  const total = waiting.length;
  let saved = 0, gaveUp = null;
  async function lane() {
    for (let file = waiting.pop(); file !== undefined && !gaveUp; file = waiting.pop()) {
      for (let tries = 1; ; tries++) {
        try { await saveFile(cache, others, file, list.files[file]); break; } catch (error) {
          if (tries === TRIES) { gaveUp = error; return; }
          await pause(TRY_AGAIN_AFTER);
        }
      }
      saved += 1;
      onFile(saved, total);
    }
  }
  await Promise.all(Array.from({ length: LANES }, lane));
  if (gaveUp) throw gaveUp;
  await (await caches.open(CURRENT_CACHE)).put(CURRENT_KEY, new Response(list.build));
  for (const other of await caches.keys()) if (other.startsWith(BUILD_PREFIX) && other !== name) await caches.delete(other);
}

/**
 * Keep the pond on this device, where it was opened from the Home Screen and
 * has been asked to (the header). Returns { report, ask }: the report,
 * { state, saved, total, megabytes }, which it keeps up to date, calling
 * `onChange(report)` at each change; and `ask()`, the person's asking, which
 * begins the saving where it is 'offered' and tries again where it 'failed'.
 * Call it once the pond is on the screen: the download is not start-up's.
 */
export function keepOffline(onChange = () => {}) {
  const report = { state: 'none', saved: 0, total: 0, megabytes: 0 };
  const named = document.querySelector('meta[name="offline-worker"]');
  const worker = named?.content;
  if (!worker || !('serviceWorker' in navigator) || !('caches' in window) || !openedAsApp()) return { report, ask() {} };
  report.megabytes = Number(named.dataset.megabytes) || 0;
  const set = (state, saved = report.saved, total = report.total) => {
    if (report.state === state && report.saved === saved && report.total === total) return;
    Object.assign(report, { state, saved, total });
    onChange(report);
  };
  let saving = false;
  async function save() {
    if (saving) return;
    saving = true;
    let kept = null;
    try {
      await navigator.serviceWorker.register(worker);
      await navigator.serviceWorker.ready;   // a copy nothing answers from is not saved yet
      kept = await wholeBuild();
      if (kept) set('saved');
      const answer = await fetch(new URL(LIST, site), { cache: 'no-cache', headers: { [SAVING]: '1' } });
      if (!answer.ok) throw new Error(`${LIST}: ${answer.status}`);
      const list = await answer.json();
      const fonts = saveFonts(list.fonts).catch(() => {});   // beside the files, and whether or not those all come
      if (list.build !== kept) {
        if (!kept) set('saving', 0, Object.keys(list.files).length);
        await saveBuild(list, (saved, total) => { if (!kept) set('saving', saved, total); });
        await Promise.race([fonts, pause(FONT_PATIENCE)]);   // 'saved' is the fonts' too
        set('saved');
      }
      await fonts;
    } catch {
      if (!kept) set('failed');   // with a whole copy kept, a newer one waits for the next opening
    } finally {
      saving = false;
    }
  }
  const again = () => { if (report.state === 'failed') save(); };
  window.addEventListener('online', again);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) again(); });   // put away mid-download, a device stops the page's requests
  // Asked at an opening before? The look makes nothing (the header).
  navigator.serviceWorker.getRegistration(site).then((registration) => { if (registration) save(); else set('offered'); }, () => set('offered'));
  return {
    report,
    ask() {
      if (report.state !== 'offered' && report.state !== 'failed') return;
      // Asks the browser not to clear the copy when the device runs short of room. Safari and Chrome answer from what
      // they know of the page (a Home Screen app is granted it) and ask the person nothing; Firefox asks.
      navigator.storage?.persist?.().catch(() => {});
      set('saving', 0, 0);   // said at once: the list, and so the count, is still to come
      save();
    },
  };
}
