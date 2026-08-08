#!/usr/bin/env node
/**
 * verify.mjs — machine-checkable conformance for Manifest V3 extensions.
 *
 * Runs over one extension directory, or over a repo of them:
 *
 *     node tools/verify.mjs .                 # this directory is the extension
 *     node tools/verify.mjs ./extensions      # every child with a manifest.json
 *     node tools/verify.mjs . --json          # machine-readable output
 *
 * Optional policy file `conformance.json` beside the target, e.g.
 * {
 *   "allowPermissions": ["activeTab","scripting","storage","alarms","sidePanel","offscreen"],
 *   "allowHostPermissions": [],
 *   "forbidHosts": ["google-analytics.com","segment.io"],
 *   "forbidAutomating": ["claude.ai"],
 *   "requireIcons": true,
 *   "waivers": { "tabGroups": "reason", "src/legacy/x.js": { "4": "reason" } }
 * }
 *
 * A waiver is a decision, not a suppression: every one prints in the report.
 * Exits 0 when clean, 1 on any unwaived failure, 2 on a usage error.
 */
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, resolve, sep, basename } from 'node:path';

/* ------------------------------------------------------------------ warnings
 * Which permissions cost the user a warning at install.
 *
 * Verified against https://developer.chrome.com/docs/extensions/reference/permissions-list
 * on 2026-08-02. This table goes stale — Chrome adds permissions every release.
 * Anything not listed is reported as UNKNOWN rather than assumed safe, because
 * assuming safe is how a warning ships. */
const VERIFIED_ON = '2026-08-02';
const SILENT = new Set([
  'activeTab', 'alarms', 'background', 'contextMenus', 'declarativeContent',
  'declarativeNetRequestWithHostAccess', 'enterprise.hardwarePlatform', 'idle',
  'offscreen', 'power', 'printerProvider', 'scripting', 'sidePanel', 'storage',
  'system.cpu', 'system.display', 'system.memory', 'tts', 'unlimitedStorage',
  'userScripts', 'webRequestBlocking',
]);
const WARNS = {
  tabs: 'Read your browsing history',
  history: 'Read and change your browsing history on all your signed-in devices',
  topSites: 'Read a list of your most frequently visited websites',
  webNavigation: 'Read your browsing history',
  bookmarks: 'Read and change your bookmarks',
  readingList: 'Read and change entries in the reading list',
  tabGroups: 'Read and change your tab groups',
  management: 'Manage your apps, extensions, and themes',
  downloads: 'Manage your downloads',
  geolocation: 'Detect your physical location',
  clipboardRead: 'Read data you copy and paste',
  cookies: 'Read and change cookies on the sites you visit',
  debugger: 'Access the page debugger backend',
  desktopCapture: 'Capture the content of your screen',
  pageCapture: 'Read and change all your data on all websites',
  proxy: 'Read and change all your data on all websites',
  webRequest: 'Read and change all your data on the websites you visit',
  browsingData: 'Read and change all your data on all websites',
  contentSettings: 'Change your settings that control websites’ access to features',
  privacy: 'Change privacy-related settings',
  notifications: 'Display notifications',
  nativeMessaging: 'Communicate with cooperating native applications',
  declarativeNetRequest: 'Block content on any page',
};

/* which permission each chrome.* namespace actually requires */
const API_PERM = {
  alarms: 'alarms', bookmarks: 'bookmarks', browsingData: 'browsingData',
  contextMenus: 'contextMenus', cookies: 'cookies', debugger: 'debugger',
  declarativeNetRequest: 'declarativeNetRequest', downloads: 'downloads',
  history: 'history', idle: 'idle', management: 'management',
  notifications: 'notifications', offscreen: 'offscreen', power: 'power',
  readingList: 'readingList', scripting: 'scripting', sidePanel: 'sidePanel',
  storage: 'storage', tabGroups: 'tabGroups', topSites: 'topSites',
  tts: 'tts', userScripts: 'userScripts', webNavigation: 'webNavigation',
  webRequest: 'webRequest',
};
/* namespaces that need no permission at all — the common false positives */
const FREE_APIS = new Set([
  'runtime', 'i18n', 'extension', 'action', 'commands', 'dom', 'omnibox',
  'permissions', 'windows', 'devtools', 'search', 'instanceID',
]);

const CHECKS = {
  1: 'manifest validity',
  2: 'permission warnings',
  3: 'host access at install',
  4: 'static event listeners',
  5: 'no timers in the service worker',
  6: 'no async message listener',
  7: 'no remote code',
  8: 'API/permission consistency',
  9: 'credential storage',
  10: 'match-pattern breadth',
  11: 'web-accessible resources',
  12: 'CSP not weakened',
  13: 'policy: forbidden hosts',
  14: 'policy: prohibited automation',
};

/* --------------------------------------------------------------------- io */
const target = resolve(process.argv[2] || '.');
const asJson = process.argv.includes('--json');
if (!existsSync(target)) { console.error(`no such directory: ${target}`); process.exit(2); }

const src = f => { try { return readFileSync(f, 'utf8'); } catch { return ''; } };
const SKIP = new Set(['node_modules', 'dist', 'build', '.git', 'coverage']);
function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir)) {
    if (SKIP.has(e) || e.startsWith('.')) continue;
    const p = join(dir, e);
    statSync(p).isDirectory() ? walk(p, out) : out.push(p);
  }
  return out;
}
/* strip comments, keep string literals — URL and host greps still work */
const decomment = t => t.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/.*$/gm, '$1 ');
/* strip comments and string literals — keyword greps do not fire on prose */
const code = t => decomment(t)
  .replace(/`(?:\\.|[^`\\])*`/g, '``')
  .replace(/'(?:\\.|[^'\\])*'/g, "''")
  .replace(/"(?:\\.|[^"\\])*"/g, '""');

const isSW = (f, mf) => {
  const declared = mf?.background?.service_worker;
  if (declared && f.endsWith(declared.split('/').pop())) return true;
  return /(^|[\\/])(sw|service-worker|background)\.js$/.test(f) || f.includes(`${sep}sw${sep}`);
};

/** A top-level `await` before the first top-level `addListener` defers
 *  registration past worker revival. Both positions must be measured at brace
 *  depth 0 — an `await` inside a handler body is exactly what handlers are for. */
function awaitBeforeListener(c) {
  let depth = 0, firstAwait = -1, firstListener = -1;
  for (let i = 0; i < c.length; i++) {
    const ch = c[i];
    if (ch === '{') depth++;
    else if (ch === '}') depth = Math.max(0, depth - 1);
    else if (depth === 0) {
      if (firstAwait < 0 && c.startsWith('await ', i) && !/[\w$.]/.test(c[i - 1] || ' ')) firstAwait = i;
      if (firstListener < 0 && c.startsWith('.addListener', i)) firstListener = i;
    }
  }
  return firstAwait >= 0 && firstListener > firstAwait;
}

/** Character-accurate brace-depth scan. Chrome re-attaches only listeners
 *  registered synchronously at top level; a nested one silently never fires
 *  after the worker is revived — and it works fine until the worker dies. */
function nestedListener(c) {
  let depth = 0;
  for (let i = 0; i < c.length; i++) {
    const ch = c[i];
    if (ch === '{') depth++;
    else if (ch === '}') depth = Math.max(0, depth - 1);
    else if (depth > 0 && c.startsWith('.addListener', i)) {
      const from = c.lastIndexOf('\n', i) + 1;
      let to = c.indexOf('\n', i); if (to === -1) to = c.length;
      return c.slice(from, to).trim().slice(0, 90);
    }
  }
  return null;
}

/* ---------------------------------------------------------------- targets */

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

const isExt = d => hasAnyManifest(d);
const apps = isExt(target)
  ? [target]
  : readdirSync(target)
      .map(d => join(target, d))
      .filter(d => { try { return statSync(d).isDirectory() && isExt(d); } catch { return false; } });
if (!apps.length) { console.error(`no manifest.json under ${target}`); process.exit(2); }

const policyPath = [join(target, 'conformance.json'), join(apps[0], 'conformance.json')]
  .find(existsSync);

/** Index just past the `)` matching the `(` at `open`, or -1. */
function closeParen(code, open) {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    if (code[i] === '(') depth++;
    else if (code[i] === ')' && --depth === 0) return i + 1;
  }
  return -1;
}

/** Body of the block starting at the first `{` at or after `from`. */
function blockRange(code, from) {
  const open = code.indexOf('{', from);
  if (open < 0) return null;
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    if (code[i] === '{') depth++;
    else if (code[i] === '}' && --depth === 0) return [open, i];
  }
  return null;                       // unbalanced: fail closed, leave text intact
}

/** Blank out every function body that is injected into a page via
 *  chrome.scripting.executeScript({func}). Brace matching, not parsing: a miss
 *  leaves the text in place, so the DOM check still runs on it. */
function stripInjected(code) {
  let out = code;

  // func: (a) => { … }   |   func: function (a) { … }   |   func: async () => { … }
  const literal = /func\s*:\s*(?:async\s+)?(?:function\b[^{(]*\([^)]*\)|\([^)]*\)\s*=>|\w+\s*=>)\s*(?=\{)/g;
  for (const m of [...out.matchAll(literal)].reverse()) {
    const r = blockRange(out, m.index + m[0].length);
    if (r) out = out.slice(0, r[0]) + '{/* injected into the page */}' + out.slice(r[1] + 1);
  }

  // func: extractInPage  ->  strip that declaration's body.
  // Skip the parameter list first: a destructured parameter — which is what
  // minification produces, function oe({mode:e,skipTags:t}) — opens a brace
  // before the body does, and matching that one strips the params and leaves
  // the DOM code untouched.
  for (const m of [...out.matchAll(/func\s*:\s*(\w+)\s*[,}]/g)]) {
    const decl = new RegExp(`function\\s+${m[1]}\\s*\\(`).exec(out);
    if (!decl) continue;
    const afterParams = closeParen(out, decl.index + decl[0].length - 1);
    if (afterParams < 0) continue;
    const r = blockRange(out, afterParams);
    if (r) out = out.slice(0, r[0]) + '{/* injected into the page */}' + out.slice(r[1] + 1);
  }

  return out;
}

const POLICY = policyPath ? JSON.parse(src(policyPath)) : {};
const waiverFile = [join(target, 'waivers.json'), join(apps[0], 'waivers.json')].find(existsSync);
/* Merge per app, not per file. A shallow spread lets a partial entry in
   conformance.json REPLACE the fuller entry for the same app in waivers.json,
   silently dropping every waiver the partial one omits — which is how
   08-tab-choreographer lost its "tabs" waiver while 06-tab-harvest, absent
   from conformance.json entirely, kept its own. A waiver disappearing because
   a second file mentioned the same app is exactly the quiet suppression this
   toolchain exists to prevent. */
const ALL_WAIVERS = (() => {
  const merged = { ...(waiverFile ? JSON.parse(src(waiverFile)) : {}) };
  for (const [k, v] of Object.entries(POLICY.waivers || {})) {
    merged[k] = v && typeof v === 'object' && merged[k] && typeof merged[k] === 'object'
      ? { ...merged[k], ...v }
      : v;
  }
  return merged;
})();
/* waivers may be flat ({"tabGroups": "reason"}) or scoped by extension
   ({"08-tab-choreographer": {"tabGroups": "reason"}}). Both resolve here. */
const waiversFor = app => ({ ...ALL_WAIVERS, ...(ALL_WAIVERS[app] || {}) });

const failures = [], notes = [], waived = [];
const fail = (app, n, msg) => failures.push({ app, n, msg });
const note = (app, msg) => notes.push(`  · ${basename(app)}: ${msg}`);

/* ------------------------------------------------------------------- run */
for (const dir of apps) {
  const app = basename(dir);
  const waivers = waiversFor(app);
  let mf = null;
  try { mf = JSON.parse(src(manifestPath(dir))); }
  catch (e) { fail(app, 1, `manifest.json is not valid JSON: ${e.message}`); continue; }

  /* 1 — manifest validity */
  if (mf.manifest_version !== 3) fail(app, 1, 'manifest_version must be 3');
  for (const k of ['name', 'version']) if (!mf[k]) fail(app, 1, `missing required key: ${k}`);
  if (mf.version && !/^\d{1,5}(\.\d{1,5}){0,3}$/.test(mf.version))
    fail(app, 1, `version "${mf.version}" is not 1–4 dot-separated integers, each 0–65535`);
  if (!mf.description) fail(app, 1, 'missing description — required by the Web Store');
  else if (mf.description.length > 132)
    fail(app, 1, `description is ${mf.description.length} chars; the Store caps it at 132`);
  if (POLICY.requireIcons !== false && !mf.icons) fail(app, 1, 'missing icons — required by the Web Store');

  const perms = mf.permissions ?? [];
  const optPerms = mf.optional_permissions ?? [];
  const hosts = mf.host_permissions ?? [];

  /* 2 — permission warnings */
  const allow = POLICY.allowPermissions;
  for (const p of perms) {
    if (p in waivers) { waived.push(`${app}: permission "${p}" — ${waivers[p]}`); continue; }
    if (WARNS[p]) fail(app, 2, `"${p}" shows the install warning “${WARNS[p]}”. Move it to optional_permissions and request it at the moment of use, or waive it with a reason.`);
    else if (!SILENT.has(p)) fail(app, 2, `"${p}" is not in the table verified on ${VERIFIED_ON} — check https://developer.chrome.com/docs/extensions/reference/permissions-list and add it, rather than assuming it is silent`);
    if (allow && !allow.includes(p) && !(p in waivers))
      fail(app, 2, `"${p}" is outside this project's allowPermissions list`);
  }
  for (const p of optPerms)
    if (!WARNS[p] && !SILENT.has(p)) note(dir, `optional permission "${p}" is not in the verified table`);

  /* 3 — host access at install time */
  const allowHosts = POLICY.allowHostPermissions;
  for (const h of hosts) {
    if (h in waivers) { waived.push(`${app}: host "${h}" — ${waivers[h]}`); continue; }
    if (allowHosts && !allowHosts.includes(h))
      fail(app, 3, `install-time host_permission "${h}" — use optional_host_permissions and chrome.permissions.request() at first use`);
    else if (/^(<all_urls>|\*:\/\/\*\/\*|https?:\/\/\*\/\*)$/.test(h))
      fail(app, 3, `host_permission "${h}" reads as “Read and change all your data on all websites” — the most expensive warning there is`);
  }
  if (!perms.includes('activeTab') && !hosts.length && !(mf.content_scripts ?? []).length
      && (mf.permissions ?? []).includes('scripting'))
    note(dir, 'declares scripting with no activeTab and no host access — executeScript will fail at runtime');

  /* 10 — match-pattern breadth */
  for (const cs of mf.content_scripts ?? [])
    for (const m of cs.matches ?? [])
      if (/^(<all_urls>|\*:\/\/\*\/\*|https?:\/\/\*\/\*)$/.test(m) && !(m in waivers))
        fail(app, 10, `content script matches "${m}" — declared at install, warns on every site, and re-triggers the warning on every update that touches it`);

  /* 11 — web-accessible resources */
  for (const w of mf.web_accessible_resources ?? []) {
    const ms = w.matches ?? [];
    if (ms.some(m => /^(<all_urls>|\*:\/\/\*\/\*)$/.test(m)))
      fail(app, 11, `web_accessible_resources exposed to ${ms.join(', ')} — any page can fingerprint the extension by requesting them; scope to the origins that need them`);
  }

  /* 12 — CSP */
  const csp = mf.content_security_policy?.extension_pages || '';
  if (/unsafe-eval|unsafe-inline|https?:\/\//.test(csp))
    fail(app, 12, `content_security_policy weakens the MV3 default (“${csp.slice(0, 60)}…”) — remote or eval'd code is rejected at review`);

  /* ------------------------------------------------------------ sources */
  const files = walk(dir).filter(f => f.endsWith('.js') || f.endsWith('.mjs'));
  const usedApis = new Set();

  for (const f of files) {
    const rel = relative(dir, f);
    const fw = waivers[rel] || {};
    const raw = src(f), c = code(raw), cs = decomment(raw);
    const F = (n, msg) => { if (n in fw) waived.push(`${app}/${rel}: check ${n} — ${fw[n]}`); else fail(app, n, `${rel}: ${msg}`); };

    for (const m of c.matchAll(/\bchrome\.([a-zA-Z]+)(?:\.([a-zA-Z]+))?/g)) {
      usedApis.add(m[1] === 'system' && m[2] ? `system.${m[2]}` : m[1]);
    }

    if (isSW(f, mf)) {
      /* 5 — timers die with the worker */
      if (/\b(setTimeout|setInterval)\s*\(/.test(c))
        F(5, 'setTimeout/setInterval in the service worker — it is terminated after ~30s idle and the timer never fires. Use chrome.alarms (minimum period 30s).');
      /* 4 — listeners must be static and synchronous */
      const nested = nestedListener(c);
      if (nested) F(4, `addListener nested inside a function body ("${nested}") — Chrome re-attaches only listeners registered synchronously at top level, so this fires until the worker dies and never again`);
      if (awaitBeforeListener(c))
        F(4, 'a top-level await runs before addListener — registration is deferred past worker revival, so the event fires and no handler exists');
      /* localStorage is not available in a worker */
      if (/\blocalStorage\b|\bsessionStorage\b/.test(c))
        F(5, 'localStorage/sessionStorage in the service worker — not available there. Use chrome.storage.');
      /* DOM is not available either.
       *
       * Exception: a function handed to chrome.scripting.executeScript({func})
       * is DEFINED in the worker but SERIALIZED and RUN in the page, so DOM
       * access inside it is correct and unavoidable — passing arguments to an
       * injected script requires func:, not files:. Those bodies are removed
       * before the test; everything else is still checked strictly. Both an
       * inline literal (func: (x) => {...}) and a named reference
       * (func: extractInPage) are recognised. */
      if (/\bdocument\.|window\.(?!location)/.test(stripInjected(c)))
        F(5, 'touches document/window in the service worker — there is no DOM. Use an offscreen document.');
    }

    /* 6 — async onMessage */
    if (/onMessage(External)?\.addListener\(\s*async\b/.test(c))
      F(6, 'async onMessage listener — it returns a Promise, Chrome reads that as “no response”, and it can shadow another listener that would have answered. Return true and call sendResponse later.');

    /* 7 — no remote code */
    if (/\beval\s*\(|new\s+Function\s*\(/.test(c))
      F(7, 'eval / new Function is blocked by the MV3 CSP and is an automatic Web Store rejection');

    /* 9 — credentials in synced storage */
    if (/storage\.sync\.set/.test(c) && /(apiKey|api_key|x-api-key|bearer|token|secret|password)/i.test(raw))
      F(9, 'writes what looks like a credential to chrome.storage.sync — it replicates to every signed-in Chrome profile. Use chrome.storage.local (or session for anything short-lived).');

    /* 13 — policy: forbidden hosts */
    for (const h of POLICY.forbidHosts ?? [])
      if (cs.includes(h)) F(13, `references ${h}, which this project forbids`);

    /* 14 — policy: prohibited automation */
    /* The sanctioned deep links are navigation, not automation, and cannot be
     * injection targets: a custom scheme cannot appear in a content-script
     * match pattern, and /new is a page to open. They only look like a
     * violation once the bundler puts them in the same file as an unrelated
     * executeScript call. Anything else naming the host still fails, including
     * a match pattern like https://claude.ai/*. */
    const cAutomation = cs
      .replace(/claude:\/\/[^\s"'`,)]*/g, 'claude-deeplink')
      .replace(/https:\/\/claude\.ai\/new\b/g, 'claude-web-handoff');
    for (const h of POLICY.forbidAutomating ?? [])
      if (new RegExp(h.replace(/\./g, '\\.')).test(cAutomation) && /(executeScript|content_scripts|matches\s*:)/.test(cs))
        F(14, `appears to inject into ${h}, which this project prohibits automating`);
  }

  /* 8 — every API used must have its permission, and vice versa */
  for (const api of usedApis) {
    if (FREE_APIS.has(api)) continue;
    const need = API_PERM[api];
    if (!need) continue;
    if (!perms.includes(need) && !optPerms.includes(need) && !(need in waivers))
      fail(app, 8, `code calls chrome.${api}.* but "${need}" is not declared — the call throws at runtime`
        + (SILENT.has(need) ? `. "${need}" shows no install warning, so there is no reason to omit it.` : ''));
  }
  for (const p of perms) {
    const api = Object.keys(API_PERM).find(k => API_PERM[k] === p);
    if (api && !usedApis.has(api) && !(p in waivers))
      note(dir, `declares "${p}" but never calls chrome.${api}.* — drop it before submitting, or it is breadth you cannot justify in review`);
  }

  /* 7 — remotely hosted script tags in packaged HTML */
  for (const f of walk(dir).filter(x => x.endsWith('.html')))
    if (/<script[^>]+src=["']https?:/i.test(src(f)))
      fail(app, 7, `${relative(dir, f)}: remotely hosted script — MV3 forbids remote code, this is an instant rejection`);

  /* the offscreen trap: ten reviewed extensions shipped chrome.offscreen with no
     "offscreen" permission. It is warning-free, so omitting it buys nothing. */
}

/* ---------------------------------------------------------------- report */
if (asJson) {
  console.log(JSON.stringify({ apps: apps.map(basename), failures, waived, notes }, null, 2));
  process.exit(failures.length ? 1 : 0);
}
console.log(`\nverify · ${apps.length} extension(s) · warning table verified ${VERIFIED_ON}\n`);
if (notes.length) console.log(notes.join('\n') + '\n');
if (waived.length) console.log('  waived (decisions, not suppressions):\n    ' + waived.join('\n    ') + '\n');
if (!failures.length) { console.log('  ✓ all checks passed\n'); process.exit(0); }

const byApp = {};
for (const f of failures) (byApp[f.app] ??= []).push(f);
for (const [app, fs] of Object.entries(byApp)) {
  console.log(`  ✗ ${app}`);
  for (const f of fs) console.log(`      [${f.n}] ${CHECKS[f.n]} — ${f.msg}`);
}
console.log(`\n  ${failures.length} failure(s)\n`);
process.exit(1);
