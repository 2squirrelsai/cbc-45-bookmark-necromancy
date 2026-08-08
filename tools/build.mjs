#!/usr/bin/env node
/**
 * build.mjs — turns each app directory into a loadable, unpacked extension.
 *
 *     node tools/build.mjs                 # every app -> dist/<app>/
 *     node tools/build.mjs 27              # just the ones whose name starts "27"
 *     node tools/build.mjs --no-minify     # readable output for debugging
 *
 * Why a build step exists at all: MV3 forbids remotely hosted code and Chrome
 * resolves neither bare specifiers nor node_modules at runtime. `@cbc/core` is
 * therefore not "installed" into an extension — it is **inlined** into each one.
 * Every packaged extension carries its own flattened copy, and esbuild's ESM
 * tree-shaking means an app only carries the parts of core it actually imports.
 *
 * Three things happen per app:
 *   1. manifest.base.json ← the app's manifest.json overlay
 *   2. every entry point (service worker, content scripts, module scripts found
 *      in any HTML under the app) is bundled with `@cbc/*` resolved from source
 *   3. everything else — HTML, CSS, icons, JSON data, _locales — is copied
 *
 * Resolution note: `@cbc/core` is aliased straight to the package source rather
 * than resolved through node_modules, so a clean checkout builds with no install
 * step. The per-app package.json still declares the dependency, which is what
 * makes editors and the workspace agree with the bundler.
 */
import { build } from 'esbuild';
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync, mkdirSync, rmSync, copyFileSync } from 'node:fs';
import { join, relative, dirname, sep } from 'node:path';

const ROOT = process.cwd();
const DIST = join(ROOT, 'dist');
const argv = process.argv.slice(2);
const filter = argv.find(a => !a.startsWith('--'));
const minify = !argv.includes('--no-minify');

const PACKAGES = {
  '@cbc/core': join(ROOT, '00-claude-browser-core', 'src', 'index.js'),
  '@cbc/trust': join(ROOT, '03-zero-warning', 'src', 'index.js'),
};
const BASE = join(ROOT, '00-claude-browser-core', 'manifest.base.json');

const read = f => readFileSync(f, 'utf8');
const readJson = f => JSON.parse(read(f));
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', 'docs', 'coverage']);

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir)) {
    if (SKIP_DIRS.has(e) || e.startsWith('.')) continue;
    const p = join(dir, e);
    statSync(p).isDirectory() ? walk(p, out) : out.push(p);
  }
  return out;
}

/** Only POLICY keys are inherited from the base. Structural keys — anything that
 *  names a file — must come from the app, because inheriting one means promising
 *  Chrome a file that may not exist, and Chrome then refuses the entire extension
 *  with no visible error. (That is not hypothetical: an earlier version of this
 *  function inherited `side_panel` and silently broke 15 of 27 apps.)
 *
 *  Permissions are deliberately NOT unioned either — each app's set is minimal
 *  and separately verified, and quietly widening it here would undo the one
 *  property the whole portfolio is built on. Keys starting with "_" are
 *  build-time annotations and never reach the packaged manifest. */
const INHERITABLE = new Set([
  'manifest_version', 'minimum_chrome_version', 'optional_host_permissions', 'host_permissions',
]);

function mergeManifest(base, app) {
  const out = { ...app };
  for (const [k, v] of Object.entries(base)) {
    if (!INHERITABLE.has(k)) continue;
    if (!(k in out)) out[k] = v;
  }
  for (const k of Object.keys(out)) if (k.startsWith('_')) delete out[k];
  if (Array.isArray(out.host_permissions) && !out.host_permissions.length) delete out.host_permissions;
  return out;
}

/** Every path the manifest promises Chrome must exist in the output. A missing
 *  one is not a warning at load time — Chrome declines to install the extension
 *  and the only symptom is that nothing appears. */
function missingPaths(mf, out) {
  const want = [];
  const add = p => { if (typeof p === 'string' && !/^https?:/i.test(p)) want.push(p); };
  add(mf.background?.service_worker);
  add(mf.side_panel?.default_path);
  add(mf.options_page);
  add(mf.options_ui?.page);
  add(mf.action?.default_popup);
  add(mf.devtools_page);
  Object.values(mf.icons ?? {}).forEach(add);
  Object.values(mf.action?.default_icon ?? {}).forEach(add);
  for (const cs of mf.content_scripts ?? []) { (cs.js ?? []).forEach(add); (cs.css ?? []).forEach(add); }
  for (const w of mf.web_accessible_resources ?? [])
    (w.resources ?? []).filter(r => !r.includes('*')).forEach(add);
  return [...new Set(want)].filter(p => !existsSync(join(out, p)));
}

/** Every module script a browser would fetch: the service worker, declared
 *  content scripts, and any <script src> in any HTML the extension ships. */
function entryPoints(dir, mf) {
  const set = new Set();
  const add = p => { if (p && p.endsWith('.js')) set.add(p.replace(/^\.\//, '')); };

  add(mf.background?.service_worker);
  for (const cs of mf.content_scripts ?? []) (cs.js ?? []).forEach(add);

  for (const html of walk(dir).filter(f => f.endsWith('.html'))) {
    const here = dirname(relative(dir, html));
    for (const m of read(html).matchAll(/<script[^>]*\ssrc=["']([^"']+)["']/gi)) {
      const src = m[1];
      if (/^https?:/i.test(src)) continue;              // check 7 catches these
      add(src.startsWith('/') ? src.slice(1) : join(here, src).split(sep).join('/'));
    }
  }
  return [...set].filter(p => existsSync(join(dir, p)));
}


/* A source tree holds manifest.src.json; only dist/ holds a loadable
   manifest.json. Chrome cannot resolve the bare "@cbc/core" specifier, so an
   app that imports the core can never be loaded unpacked from source — and a
   manifest.json sitting there made the source folder look loadable when it
   never was. Resolving either name keeps dist/, fixtures and any not-yet-
   renamed app working. */
const manifestPath = (dir) => {
  const srcManifest = join(dir, 'manifest.src.json');
  return existsSync(srcManifest) ? srcManifest : join(dir, 'manifest.json');
};
const hasAnyManifest = (dir) =>
  existsSync(join(dir, 'manifest.src.json')) || existsSync(join(dir, 'manifest.json'));

const apps = readdirSync(ROOT)
  .filter(d => /^\d\d-/.test(d) && hasAnyManifest(join(ROOT, d)))
  .filter(d => (filter ? d.startsWith(filter) : true))
  .sort();

if (!apps.length) { console.error(filter ? `no app matches "${filter}"` : 'no apps found'); process.exit(2); }
if (!existsSync(BASE)) { console.error(`missing ${relative(ROOT, BASE)}`); process.exit(2); }

// The policy files travel with the output, one level above the extensions, so
// `node tools/verify-mv3.mjs dist` judges the shipped artifact by the same rules
// as the source. They are deliberately NOT copied inside any extension.
mkdirSync(DIST, { recursive: true });
for (const f of ['conformance.json', 'waivers.json'])
  if (existsSync(join(ROOT, f))) copyFileSync(join(ROOT, f), join(DIST, f));

const base = readJson(BASE);
const rows = [];
let failed = 0;

for (const app of apps) {
  const dir = join(ROOT, app);
  const out = join(DIST, app);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });

  const mf = mergeManifest(base, readJson(manifestPath(dir)));
  writeFileSync(join(out, 'manifest.json'), JSON.stringify(mf, null, 2) + '\n');

  const entries = entryPoints(dir, mf);
  let bytes = 0;
  try {
    if (entries.length) {
      const result = await build({
        entryPoints: entries.map(e => join(dir, e)),
        outbase: dir,
        outdir: out,
        bundle: true,
        format: 'esm',
        target: ['chrome138'],
        platform: 'browser',
        minify,
        sourcemap: false,
        legalComments: 'none',
        logLevel: 'silent',
        metafile: true,
        alias: PACKAGES,
        // The packaged extension must be self-contained: anything that survives
        // as an unresolved import is a file Chrome will fail to fetch.
        external: [],
      });
      bytes = Object.values(result.metafile.outputs).reduce((s, o) => s + o.bytes, 0);
    }
  } catch (e) {
    failed++;
    console.error(`\n  ✗ ${app}`);
    for (const err of e.errors ?? [{ text: e.message }])
      console.error(`      ${err.location ? `${err.location.file}:${err.location.line} ` : ''}${err.text}`);
    continue;
  }

  // everything that is not a JavaScript module: HTML, CSS, icons, data, locales
  let assets = 0;
  const bundled = new Set(entries.map(e => join(dir, e)));
  for (const f of walk(dir)) {
    if (f.endsWith('.js') || f.endsWith('.mjs')) continue;
    if (f.endsWith('.md')) continue;
    if (bundled.has(f)) continue;
    if (/(^|[\\/])(package|manifest|manifest\.base|conformance|waivers)\.json$/.test(f)) continue;
    const rel = relative(dir, f);
    mkdirSync(join(out, dirname(rel)), { recursive: true });
    copyFileSync(f, join(out, rel));
    assets++;
  }

  const missing = missingPaths(mf, out);
  if (missing.length) {
    failed++;
    console.error(`\n  ✗ ${app} — manifest names ${missing.length} file(s) that do not exist:`);
    for (const m of missing) console.error(`      ${m}`);
    console.error('      Chrome refuses the whole extension for this, with no error shown.');
    continue;
  }

  rows.push({ app, entries: entries.length, assets, kb: (bytes / 1024).toFixed(1) });
}

const w = Math.max(...rows.map(r => r.app.length), 3);
console.log(`\nbuild · ${rows.length} extension(s) -> dist/${minify ? '' : ' (unminified)'}\n`);
console.log(`  ${'app'.padEnd(w)}  entries  assets   js`);
for (const r of rows)
  console.log(`  ${r.app.padEnd(w)}  ${String(r.entries).padStart(7)}  ${String(r.assets).padStart(6)}  ${r.kb.padStart(6)} KB`);
console.log(`\n  load one with: chrome://extensions → Developer mode → Load unpacked → dist/<app>\n`);
if (failed) { console.error(`  ${failed} app(s) failed to bundle\n`); process.exit(1); }
