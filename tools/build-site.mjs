// Assembles the published site in _site/: what GitHub Pages serves, nothing
// else (no tools, shots or node_modules).
//
//   node tools/build-site.mjs        (npm run site)
//
// The published page serves its pinned Three.js modules from vendor/ so a
// third-party CDN cannot block startup. Use Three.js's official minified build. Local development keeps the import
// map's CDN URLs. SITE_FILES lists application assets,
// so a new file or folder the page loads at run time must be added here, or
// the deployed page will 404 on it. UNPUBLISHED leaves out what lies among
// them but the page never loads: the sky's Radiance panoramas
// (assets/sky/*.hdr), the source tools/sky-encode.mjs makes the page's JPEGs
// from. tools/site-check.mjs loads _site/ under
// the Pages path to catch that before a push. .github/workflows/deploy.yml runs
// this script on every push to main.
//
// Each of the page's own modules (src/, and the jet's table in assets/jet/) is
// published minified (esbuild), one file for one, each beside a source map:
// their comments are their documentation and were most of the bytes (809 KB
// of 1 MB gzipped), the whole download on a slow phone. Names, paths and the
// module preloads stay as they are; template strings are kept as written, so
// the shaders' text, which the browsers' shader caches are keyed on, is the
// source's.
//
// What lets the Home Screen's pond open with no connection is written here
// too (src/offline.js says how it is used): sw.js, the site's service worker
// (src/offlineWorker.js, not published under src/, where nothing loads it);
// offline.json, the list of the build, { build, files, fonts }: every file
// published but the source maps and these two, each with the start of its
// SHA-256, a hash of that list as the build's name, and the page's fonts;
// and a <meta name="offline-worker"> in the page, which only the published
// page has, with the copy's size in megabytes for the page's button to give
// before anything is downloaded. The list is read back from _site/ once
// everything else is written, so whatever is published is kept: there is no
// second list to keep up. tools/offline-probe.mjs checks the copy against
// _site/ itself.
import { cp, mkdir, rm, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { transform } from 'esbuild';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SITE_FILES = ['index.html', 'credits.html', 'manifest.webmanifest', 'src', 'assets'];
const UNPUBLISHED = /\.hdr$|[\\/]src[\\/]offlineWorker\.js$/;
const WORKER = 'sw.js';
const OFFLINE_LIST = 'offline.json';
const HASH_LENGTH = 20;   // hex digits of a file's SHA-256 in the list (src/offline.js checks as many)

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const siteDirectory = path.join(root, '_site');
await rm(siteDirectory, { recursive: true, force: true });
await mkdir(siteDirectory);
for (const entry of SITE_FILES) await cp(path.join(root, entry), path.join(siteDirectory, entry), { recursive: true, filter: (source) => !UNPUBLISHED.test(source) });
// The page's own modules minified, in place (the header).
const published = await readdir(siteDirectory, { recursive: true });
const ownModules = published.filter((file) => file.endsWith('.js') && /^(src|assets)\//.test(file.split(path.sep).join('/')));
let sourceBytes = 0, minifiedBytes = 0;
for (const file of ownModules) {
  const filePath = path.join(siteDirectory, file);
  const source = await readFile(filePath, 'utf8');
  const name = path.basename(file);
  const { code, map } = await transform(source, { loader: 'js', format: 'esm', minify: true, sourcemap: 'external', sourcefile: name, legalComments: 'none' });
  await writeFile(filePath, `${code}//# sourceMappingURL=${name}.map\n`);
  await writeFile(`${filePath}.map`, map);
  sourceBytes += source.length;
  minifiedBytes += code.length;
}
// Keep the import-map version and the installed modules in agreement.
const htmlPath = path.join(siteDirectory, 'index.html');
const html = await readFile(htmlPath, 'utf8');
const { version } = JSON.parse(await readFile(path.join(root, 'node_modules/three/package.json'), 'utf8'));
const cdnPrefix = `https://cdn.jsdelivr.net/npm/three@${version}/`;
if (!html.includes(`${cdnPrefix}build/three.module.js`) || !html.includes(`${cdnPrefix}examples/jsm/`)) {
  throw new Error('Three.js import map does not match the installed version');
}
for (const file of ['build/three.module.min.js', 'build/three.core.min.js', 'examples/jsm/loaders/UltraHDRLoader.js', 'LICENSE']) {
  const destination = path.join(siteDirectory, 'vendor/three', file);
  await mkdir(path.dirname(destination), { recursive: true });
  await cp(path.join(root, 'node_modules/three', file), destination);
}
// Every module the page loads, preloaded with the page: a browser otherwise
// finds a module's imports only once it has the module, a round trip a level
// (src/ is four deep, three.core.min.js under three.module.min.js and the
// sky's UltraHDRLoader.js under src/sky.js). The modules are the page's own
// imports (import('./src/…') in index.html) and theirs, static imports and
// re-exports, followed through src/, and those two vendored ones.
function pageModules(page) {
  const found = new Set();
  const waiting = [...page.matchAll(/import\('\.\/(src\/[^']+)'\)/g)].map((match) => match[1]);
  while (waiting.length) {
    const file = waiting.shift();
    if (found.has(file)) continue;
    found.add(file);
    const source = readFileSync(path.join(root, file), 'utf8');
    for (const match of source.matchAll(/^\s*(?:import|export)\s[^;]*?from\s+['"](\.[^'"]+)['"]|^\s*import\s+['"](\.[^'"]+)['"]/gm)) {
      waiting.push(path.posix.normalize(path.posix.join(path.posix.dirname(file), match[1] ?? match[2])));
    }
  }
  return [...found];
}
const preloaded = new Set([...html.matchAll(/<link rel="modulepreload" href="\.\/([^"]+)">/g)].map((match) => match[1]));
const modules = pageModules(html);
if (!modules.includes('src/main.js')) throw new Error('index.html no longer imports ./src/main.js: the module preloads cannot be found');
const preloads = [...modules, 'vendor/three/build/three.core.min.js', 'vendor/three/examples/jsm/loaders/UltraHDRLoader.js'].filter((file) => !preloaded.has(file)).map((file) => `<link rel="modulepreload" href="./${file}">`);
const lastPreload = html.lastIndexOf('<link rel="modulepreload"');
const afterLastPreload = html.indexOf('\n', lastPreload) + 1;
const withPreloads = `${html.slice(0, afterLastPreload)}${preloads.join('\n')}\n${html.slice(afterLastPreload)}`;
// Rewrite both the import map and module preloads to the same published file, and name the worker (the header).
const manifestLink = '<link rel="manifest" href="manifest.webmanifest">';
if (!withPreloads.includes(manifestLink)) throw new Error('index.html no longer links manifest.webmanifest: the worker cannot be named beside it');
/** The files the copy keeps, as _site/ stands, in order: every one but the source maps. */
async function keptPaths() {
  const entries = await readdir(siteDirectory, { recursive: true, withFileTypes: true });
  return entries.filter((entry) => entry.isFile() && !entry.name.endsWith('.map')).map((entry) => path.join(entry.parentPath, entry.name)).sort();
}
// The copy's size goes into the page, which is one of its files: so it is taken before the page is written, in whole
// megabytes, which the page's own few bytes more or less do not change.
let megabytes = 0;
for (const filePath of await keptPaths()) megabytes += (await stat(filePath)).size / 1e6;
await writeFile(htmlPath, withPreloads.replaceAll(cdnPrefix, './vendor/three/').replaceAll('build/three.module.js', 'build/three.module.min.js')
  .replace(manifestLink, `${manifestLink}\n<meta name="offline-worker" content="${WORKER}" data-megabytes="${Math.round(megabytes)}">`));
// The list and the worker, last: the list is the site as written.
const keptFiles = {};
let keptBytes = 0;
for (const filePath of await keptPaths()) {
  const bytes = await readFile(filePath);
  keptFiles[path.relative(siteDirectory, filePath).split(path.sep).join('/')] = createHash('sha256').update(bytes).digest('hex').slice(0, HASH_LENGTH);
  keptBytes += bytes.length;
}
const fonts = /<link rel="stylesheet" href="(https:\/\/fonts\.googleapis\.com\/[^"]+)">/.exec(html)?.[1].replaceAll('&amp;', '&') ?? null;
const build = createHash('sha256').update(JSON.stringify(keptFiles)).digest('hex').slice(0, 12);
await writeFile(path.join(siteDirectory, OFFLINE_LIST), JSON.stringify({ build, files: keptFiles, fonts }));
const worker = await transform(await readFile(path.join(root, 'src/offlineWorker.js'), 'utf8'), { loader: 'js', minify: true, legalComments: 'none' });
await writeFile(path.join(siteDirectory, WORKER), worker.code);
console.log(`[site] ${SITE_FILES.join(', ')} -> _site/; ${preloaded.size + preloads.length} module preloads; ${ownModules.length} modules minified, ${Math.round(sourceBytes / 1024)} KB -> ${Math.round(minifiedBytes / 1024)} KB; ${OFFLINE_LIST} lists ${Object.keys(keptFiles).length} files, ${(keptBytes / 1e6).toFixed(1)} MB (build ${build})`);
