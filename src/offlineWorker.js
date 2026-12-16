// The pond with no connection: the published site's service worker, which
// answers the page's requests from the copy of the site kept on the device
// when the network does not. It is no module of the page: the build
// (tools/build-site.mjs) writes it out as _site/sw.js, and the page registers
// it only as published and only opened from the Home Screen (src/offline.js,
// which also saves the copy: this file never fetches to keep, it only
// answers). Local development has no sw.js.
//
// The copy (src/offline.js writes it, and has the same names): a cache named
// BUILD_PREFIX and a build's name holds every file of that build under its
// own URL, the page under the site's folder (what the Home Screen opens);
// CURRENT_CACHE holds one entry, the name of the build whose copy is whole.
// A copy still downloading is never answered from. FONT_CACHE holds the
// page's Google Fonts, the one thing it takes from another origin.
//
// With a connection the pond comes from the network exactly as it does with
// no worker, so a deploy shows at once and nothing is ever stale. The copy
// answers when the network does not:
//   - The page itself: the network, or the copy if that fails or has sent
//     nothing in PATIENCE (a plane's Wi-Fi with nothing behind it leaves a
//     request hanging; airplane mode fails it at once). The wait only ever
//     prefers a copy: where nothing is kept to answer instead (no copy is
//     whole yet), a slow network is waited for as long as with no worker.
//   - A page that came from a copy takes everything else from that same
//     copy, so it never runs one build's modules against another's (if a
//     later build's copy has replaced it meanwhile, what it lacks is asked
//     of the network, then of that copy).
//   - A page that came from the network keeps to the network, and takes the
//     copy only for a request that fails (the connection lost since).
//   - A page this worker did not see open (the browser stops an idle worker
//     and starts it afresh; the first opening, before there was a worker):
//     the network, or the copy as for the page itself, and from the first
//     such miss everything from the copy.
// A request the page makes to save the copy (SAVING, a header) is left to the
// browser: it must be the network's own answer or fail.

const BUILD_PREFIX = 'stone-pond-build-';
const CURRENT_CACHE = 'stone-pond-current';
const FONT_CACHE = 'stone-pond-fonts';
const FONT_HOSTS = new Set(['fonts.googleapis.com', 'fonts.gstatic.com']);
const SAVING = 'X-Offline-Copy';
const PATIENCE = 4000;   // ms the network has to begin its answer before the copy answers

const scope = self.registration.scope;   // the site's folder
const CURRENT_KEY = new URL('offline-current', scope).href;

self.addEventListener('install', (event) => { event.waitUntil(self.skipWaiting()); });
self.addEventListener('activate', (event) => { event.waitUntil(self.clients.claim()); });

/** The cache of the build whose copy is whole, by name, or null while there is none. */
async function wholeCopy() {
  const current = await caches.match(CURRENT_KEY, { cacheName: CURRENT_CACHE });
  return current ? `${BUILD_PREFIX}${await current.text()}` : null;
}

/** What `copy` (a build's cache, by name) keeps for a request, whatever its query (the page's parameters); a font from the fonts' cache. */
async function keptIn(copy, target, ours) {
  if (!ours) return caches.match(target.href, { cacheName: FONT_CACHE });
  if (!copy) return undefined;
  const address = target.origin + target.pathname;
  return caches.match(address === `${scope}index.html` ? scope : address, { cacheName: copy });
}

const SILENT = new Error('no answer yet');
/** `network`'s answer, or a rejection with SILENT if it has not begun in `patience` ms (0: wait for it however long). */
function soon(network, patience) {
  if (!patience) return network;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(SILENT), patience);
    network.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

// How each open page came (the header): 'network', or the name of the copy's cache. Lost when the browser stops the worker.
const cameFrom = new Map();

async function answer(event, target, ours) {
  const { request } = event;
  const page = request.mode === 'navigate';
  const came = page ? undefined : cameFrom.get(event.clientId);
  const itsCopy = came && came !== 'network' ? came : null;
  if (itsCopy) {
    const kept = await keptIn(itsCopy, target, ours);
    if (kept) return kept;
    // Not in the page's copy (a later build's has taken its place since): the network, then the whole copy, as below.
  }
  const network = fetch(request);
  network.catch(() => {});   // answered for below, or after the copy has answered in its place
  try {
    const response = await soon(network, came === 'network' ? 0 : PATIENCE);
    if (page) cameFrom.set(event.resultingClientId, 'network');
    return response;
  } catch (error) {
    if (request.signal?.aborted) throw error;   // the page gave the request up itself
    const copy = await wholeCopy();
    const kept = await keptIn(copy, target, ours);
    if (kept) {
      if (copy && page) cameFrom.set(event.resultingClientId, copy);
      else if (copy && !came && event.clientId) cameFrom.set(event.clientId, copy);
      return kept;
    }
    // Nothing kept to answer in its place (no copy is whole yet, or this file is in none). A network that failed
    // has failed; one that is only slow is waited for, as it would be with no worker.
    if (error !== SILENT) throw error;
    const response = await network;
    if (page) cameFrom.set(event.resultingClientId, 'network');
    return response;
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || request.headers.has(SAVING)) return;
  const target = new URL(request.url);
  const ours = target.href.startsWith(scope);
  if (!ours && !FONT_HOSTS.has(target.hostname)) return;
  event.respondWith(answer(event, target, ours));
});
