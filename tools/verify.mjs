#!/usr/bin/env node
/**
 * verify.mjs — the guardrail that keeps 28 extensions honest.
 *
 * Fourteen checks enforcing 03-zero-warning/docs/TRUST-SPEC.md.
 * 6, 7, 10, 11 and 12 are the ones that matter; the rest are hygiene.
 * Run: node tools/verify.mjs [appDir]
 */
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const ROOT = process.cwd();
// Principle: every entry shows NO user-facing permission warning.
// Verified against Chrome's permissions-list reference: 2026-08-01, and 'offscreen'
// re-verified 2026-08-02. Membership rule is "shows no user-facing warning" — see
// TRUST-SPEC P1. Adding one requires re-verifying against Chrome's docs, not asserting.
const BASE_PERMS = ['activeTab', 'scripting', 'storage', 'unlimitedStorage',
                    'sidePanel', 'alarms', 'offscreen'];
const BASE_HOSTS = [];
const failures = [];
const notes = [];

const fail = (app, check, msg) => failures.push({ app, check, msg });
const note = (app, msg) => notes.push(`  · ${app}: ${msg}`);

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir)) {
    if (e === 'node_modules' || e === 'dist' || e === '.git') continue;
    const p = join(dir, e);
    statSync(p).isDirectory() ? walk(p, out) : out.push(p);
  }
  return out;
}
const src = (f) => { try { return readFileSync(f, 'utf8'); } catch { return ''; } };
const isSW = (f) => f.includes(`${sep}sw${sep}`) || /(^|[\\/])(sw|service-worker)\.js$/.test(f);
const isSWEntry = (f) => /(^|[\\/])(sw|service-worker)\.js$/.test(f);

/** strips comments only — keeps strings, so URL greps still work */
const decomment = (t) => t
  .replace(/\/\*[\s\S]*?\*\//g, ' ')
  .replace(/(^|[^:])\/\/.*$/gm, '$1 ');

/** Character-accurate brace-depth scan: reports any addListener() that sits
 *  inside a function body. Chrome only re-attaches listeners registered
 *  synchronously at top level, so a nested one silently never fires on revival. */
function nestedListener(c) {
  let depth = 0;
  for (let i = 0; i < c.length; i++) {
    const ch = c[i];
    if (ch === '{') depth++;
    else if (ch === '}') depth = Math.max(0, depth - 1);
    else if (depth > 0 && c.startsWith('.addListener', i)) {
      const from = c.lastIndexOf('\n', i) + 1;
      let to = c.indexOf('\n', i); if (to === -1) to = c.length;
      return c.slice(from, to).trim().slice(0, 80);
    }
  }
  return null;
}

// strip comments + string literals so greps don't fire on prose or examples
function code(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:])\/\/.*$/gm, '$1 ')
    .replace(/`(?:\\.|[^`\\])*`/g, '``')
    .replace(/'(?:\\.|[^'\\])*'/g, "''")
    .replace(/"(?:\\.|[^"\\])*"/g, '""');
}

const TELEMETRY_DATA = join(ROOT, 'tools', 'data', 'telemetry-hosts.json');
const TELEMETRY = existsSync(TELEMETRY_DATA)
  ? JSON.parse(src(TELEMETRY_DATA))
  : { hosts: [], inferenceOrigins: [] };

// An empty host list makes check 12 a no-op that still reports success. This
// file documents seven requirements as unenforceable rather than quietly
// omitting them; a check that silently stops enforcing is the same failure with
// worse ergonomics, so say so.
const TELEMETRY_DEGRADED = !TELEMETRY.hosts.length;

const waivers = existsSync(join(ROOT, 'waivers.json'))
  ? JSON.parse(src(join(ROOT, 'waivers.json'))) : {};

const apps = readdirSync(ROOT)
  .filter((d) => /^\d\d-/.test(d) && statSync(join(ROOT, d)).isDirectory())
  .filter((d) => (process.argv[2] ? d.startsWith(process.argv[2]) : true));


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

for (const app of apps) {
  const dir = join(ROOT, app);
  const hasManifest = hasAnyManifest(dir);
  const hasBase = existsSync(join(dir, 'manifest.base.json'));
  const hasPkg = existsSync(join(dir, 'package.json'));
  // A folder with package.json and no manifest.json is a PACKAGE, not a pending
  // app. Manifest-dependent checks don't apply; file-level checks still do.
  const isPackage = hasPkg && !hasManifest;
  const isCore = app.startsWith('00-');
  const mfPath = hasManifest ? manifestPath(dir) : join(dir, 'manifest.base.json');

  // ---------- 1 & 2: manifest ----------
  let mf = null;
  if (isPackage && !hasBase) {
    note(app, 'package (no extension) — manifest checks skipped');
  } else if (!existsSync(mfPath)) {
    note(app, 'no manifest yet — skeleton pending');
  } else {
    try { mf = JSON.parse(src(mfPath)); }
    catch (e) { fail(app, 2, `manifest is not valid JSON: ${e.message}`); }
  }

  if (mf) {
    if (mf.manifest_version !== 3) fail(app, 2, 'manifest_version must be 3');
    if (!isCore && !isPackage) {
      for (const k of ['name', 'version', 'description', 'icons'])
        if (!mf[k]) fail(app, 2, `manifest missing required key: ${k}`);
    }
    const waived = waivers[app] ?? {};
    for (const p of mf.permissions ?? [])
      if (!BASE_PERMS.includes(p) && !(p in waived))
        fail(app, 1, `permission "${p}" is outside the allowlist and has no waivers.json entry`);
    for (const h of mf.host_permissions ?? [])
      if (!BASE_HOSTS.includes(h) && !(h in waived))
        fail(app, 1, `install-time host_permission "${h}" costs the zero-warning property; use optional_host_permissions`);
    for (const p of ['tabs', 'debugger', 'tabCapture', 'webRequest', 'management'])
      if ((mf.permissions ?? []).includes(p) && !(p in waived))
        fail(app, 1, `"${p}" shows a permission warning at install — needs an explicit waiver`);
  }

  // ---------- file-level checks ----------
  const files = walk(join(dir, 'src')).filter((f) => f.endsWith('.js'));
  for (const f of files) {
    const rel = relative(ROOT, f);
    const raw = src(f);
    const c = code(raw);
    const cs = decomment(raw);   // comments gone, strings intact

    // 3 — no JS timers in the service worker
    if (isSW(f) && /\b(setTimeout|setInterval)\s*\(/.test(c))
      fail(app, 3, `${rel}: setTimeout/setInterval in a service worker — dies with the worker, use chrome.alarms`);

    // 4 — listeners must be registered synchronously at top level
    if (isSWEntry(f)) {
      const nested = nestedListener(c);
      if (nested) fail(app, 4, `${rel}: addListener nested inside a function body ("${nested}") — Chrome only re-attaches static top-level listeners`);
      if (/^\s*await\b/m.test(c) && /\.addListener\s*\(/.test(c))
        fail(app, 4, `${rel}: top-level await before addListener defers registration past worker revival`);
    }

    // 5 — never an async onMessage listener
    if (/onMessage(External)?\.addListener\(\s*async\b/.test(c))
      fail(app, 5, `${rel}: async onMessage listener resolves undefined and can shadow other listeners' responses`);

    // 6 — cloud calls only from the service worker.
    // Naming the origin in chrome.permissions.request({origins}) is legitimate and
    // MUST happen in a document (permission requests require a user gesture), so
    // only flag the host when the same file actually performs network I/O.
    const doesNetworkIO = /\bfetch\s*\(|XMLHttpRequest|navigator\.sendBeacon|new\s+WebSocket|EventSource\s*\(/.test(cs);
    if (/api\.anthropic\.com/.test(cs) && doesNetworkIO && !isSW(f)
        && !/00-claude-browser-core[\\/].*[\\/]route[\\/]cloud\.js$/.test(f))
      fail(app, 6, `${rel}: performs network I/O to api.anthropic.com outside the service worker — content scripts are same-origin bound`);

    // 7 — never automate claude.ai
    if (/claude\.ai/.test(cs) && /(executeScript|content_scripts|matches\s*:)/.test(cs))
      fail(app, 7, `${rel}: appears to inject into or match claude.ai — prohibited by Anthropic's terms`);

    // 8 — storage.sync discipline
    if (/storage\.sync\.set/.test(c) && /(apiKey|api_key|x-api-key|token|secret)/i.test(raw))
      fail(app, 8, `${rel}: writing a credential to storage.sync replicates it to every signed-in Chrome profile`);

    // 9 — no remote code
    if (/\beval\s*\(|new\s+Function\s*\(/.test(c))
      fail(app, 9, `${rel}: eval/new Function is blocked by MV3 CSP and triggers a Blue Argon rejection`);

    // 10 — ledger before fetch, in the cloud path
    if (/[\\/]route[\\/]cloud\.js$/.test(f) && /fetch\s*\(/.test(cs) && !/ledger\.record/.test(cs))
      fail(app, 10, `${rel}: cloud fetch with no ledger.record() — every outbound byte must be recorded before it leaves`);
  }

  // 14 — bookmarks are read-only where the app declares them read-only.
  // Makes an unenforceable promise into an enforced one.
  if ((mf?.permissions ?? []).includes('bookmarks')) {
    for (const f of files) {
      const cs14 = decomment(src(f));
      const m = cs14.match(/chrome\.bookmarks\.(create|move|update|remove|removeTree)\s*\(/);
      if (m) fail(app, 14, `${relative(ROOT, f)}: calls chrome.bookmarks.${m[1]}() — this app declares itself read-only and the store listing says so`);
    }
  }

  // 12 — no telemetry (TRUST-SPEC T4). The host list is deliberately partial;
  // T4 is documented as only partly enforceable.
  for (const f of files) {
    const cs12 = decomment(src(f));
    for (const h of TELEMETRY.hosts)
      if (cs12.includes(h))
        fail(app, 12, `${relative(ROOT, f)}: references telemetry host ${h} — Limited Use permits transfer only where necessary to the single purpose`);
    const beacons = cs12.match(/sendBeacon\s*\(\s*["'`]([^"'`]+)/g) ?? [];
    for (const b of beacons)
      if (!TELEMETRY.inferenceOrigins.some((o) => b.includes(o)))
        fail(app, 12, `${relative(ROOT, f)}: sendBeacon to a non-inference origin`);
  }

  // 13 — zero undocumented runtime dependencies (TRUST-SPEC B5)
  const pkgPath = join(dir, 'package.json');
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(src(pkgPath));
      const deps = Object.keys(pkg.dependencies ?? {});
      if (deps.length && !pkg._depsReason)
        fail(app, 13, `package.json declares runtime dependencies (${deps.join(', ')}) with no "_depsReason" — every dependency is a supply-chain path into software that reads page content`);
    } catch { /* check 2 already reported malformed JSON */ }
  }

  // 11 — no CPT data. The AMA licenses CPT content for ANY software use (storage,
  // display, internal) with no exempt category. Heuristic and deliberately loose:
  // it errs toward asking. HCPCS Level II is alphanumeric (letter + 4 digits) so
  // the public tables we DO ship don't trip it.
  for (const f of walk(join(dir, 'src', 'data')).concat(walk(join(dir, 'data')))) {
    if (!/\.(json|csv|tsv|txt)$/.test(f)) continue;
    const text = src(f);
    const pairs = text.match(/["']?\b\d{5}\b["']?\s*[:,]\s*["'][^"']{12,}["']/g) ?? [];
    if (pairs.length >= 20)
      fail(app, 11, `${relative(ROOT, f)}: ${pairs.length} five-digit-code → descriptor pairs looks like a CPT table. CPT is AMA-licensed for any software use; read descriptors off the page instead`);
  }

  // 7 — manifest-level claude.ai match
  if (mf) {
    const pats = [
      ...(mf.content_scripts ?? []).flatMap((cs) => cs.matches ?? []),
      ...(mf.host_permissions ?? []), ...(mf.optional_host_permissions ?? [])
    ];
    for (const p of pats)
      if (/claude\.ai/.test(p)) fail(app, 7, `manifest matches ${p} — never automate claude.ai`);
  }

  // 9 — no remote scripts in packaged HTML
  for (const f of walk(dir).filter((x) => x.endsWith('.html'))) {
    if (/<script[^>]+src=["']https?:/i.test(src(f)))
      fail(app, 9, `${relative(ROOT, f)}: remotely hosted script — instant MV3 rejection`);
  }
}

// ---------- report ----------
const CHECKS = {
  1: 'permission allowlist', 2: 'manifest validity', 3: 'no SW timers',
  4: 'static listeners', 5: 'no async listeners', 6: 'cloud call location',
  7: 'no claude.ai automation', 8: 'storage limits', 9: 'no remote code',
  10: 'ledger coverage', 11: 'no CPT data', 12: 'no telemetry',
  13: 'no undocumented deps', 14: 'bookmarks read-only'
};

console.log(`\nverify · ${apps.length} app(s)\n`);
if (TELEMETRY_DEGRADED)
  notes.push('  ! check 12 (no telemetry) is INERT — tools/data/telemetry-hosts.json is missing or empty');
if (notes.length) console.log(notes.join('\n') + '\n');

if (!failures.length) {
  console.log('  ✓ all checks passed\n');
  process.exit(0);
}
const byApp = {};
for (const f of failures) (byApp[f.app] ??= []).push(f);
for (const [app, fs] of Object.entries(byApp)) {
  console.log(`  ✗ ${app}`);
  for (const f of fs) console.log(`      [${f.check}] ${CHECKS[f.check]} — ${f.msg}`);
}
console.log(`\n  ${failures.length} failure(s)\n`);
process.exit(1);
