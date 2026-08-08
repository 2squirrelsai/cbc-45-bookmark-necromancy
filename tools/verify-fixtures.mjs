#!/usr/bin/env node
/**
 * verify-fixtures.mjs — proves the guardrail actually fires.
 *
 * CC-HANDOFF requires every verify.mjs check to be "proven to fail on a
 * deliberately broken fixture". A conformance checker that has never been
 * observed rejecting anything is an assumption wearing a checkmark, and checks
 * 6, 7, 10, 11 and 12 are the ones carrying this portfolio's trust claims.
 *
 * Each case below builds a minimal app in a temp directory, breaks exactly one
 * thing, runs verify.mjs against it, and asserts that the expected check number
 * appears in the output. The clean baseline runs first: a harness where
 * everything fails proves nothing at all.
 *
 * Run: node tools/verify-fixtures.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, cpSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const VERIFY = join(HERE, 'verify.mjs');

const BASE_MANIFEST = {
  manifest_version: 3,
  name: 'Fixture',
  version: '0.1.0',
  description: 'A minimal conformant extension used to test the verifier.',
  minimum_chrome_version: '138',
  permissions: ['activeTab', 'scripting', 'storage'],
  background: { service_worker: 'src/sw/sw.js', type: 'module' },
  icons: { 16: 'icons/16.png', 32: 'icons/32.png', 48: 'icons/48.png', 128: 'icons/128.png' }
};

const BASE_FILES = {
  'src/sw/sw.js': `chrome.runtime.onMessage.addListener((m, s, r) => { r({ ok: true }); return true; });\n`,
  'icons/16.png': '', 'icons/32.png': '', 'icons/48.png': '', 'icons/128.png': ''
};

/** @type {{check:number|null, name:string, manifest?:object, files?:object}[]} */
const CASES = [
  { check: null, name: 'a conformant app passes' },

  { check: 1, name: 'a permission outside the allowlist',
    manifest: { permissions: ['activeTab', 'tabs'] } },

  { check: 2, name: 'a manifest missing its description',
    manifest: { description: undefined } },

  { check: 3, name: 'setTimeout in the service worker',
    files: { 'src/sw/sw.js': 'setTimeout(() => console.log("dead on revival"), 1000);\n' } },

  { check: 4, name: 'addListener nested inside a function',
    files: { 'src/sw/sw.js': 'function init() {\n  chrome.runtime.onInstalled.addListener(() => {});\n}\ninit();\n' } },

  { check: 5, name: 'an async onMessage listener',
    files: { 'src/sw/sw.js': 'chrome.runtime.onMessage.addListener(async (m) => ({ ok: true }));\n' } },

  { check: 6, name: 'a cloud call from outside the service worker',
    files: { 'src/panel/panel.js': 'fetch("https://api.anthropic.com/v1/messages", { method: "POST" });\n' } },

  { check: 7, name: 'a content script matching claude.ai',
    manifest: { content_scripts: [{ matches: ['https://claude.ai/*'], js: ['src/cs/cs.js'] }] },
    files: { 'src/cs/cs.js': 'document.querySelector("textarea");\n' } },

  { check: 8, name: 'a credential written to storage.sync',
    files: { 'src/sw/sw.js': 'chrome.storage.sync.set({ apiKey: "sk-ant-secret" });\n' } },

  { check: 9, name: 'eval in packaged code',
    files: { 'src/sw/sw.js': 'const f = eval("1 + 1");\n' } },

  { check: 10, name: 'a cloud fetch with no ledger entry',
    files: { 'src/route/cloud.js': 'export async function run() {\n  return fetch("https://api.anthropic.com/v1/messages");\n}\n' } },

  { check: 12, name: 'a telemetry host',
    files: { 'src/sw/sw.js': 'fetch("https://www.google-analytics.com/collect", { method: "POST" });\n' } },

  { check: 11, name: 'a CPT-shaped code table',
    // The heuristic needs 20+ five-digit-code to descriptor pairs; it is
    // deliberately loose because CPT has no exempt category and the cost of
    // asking is far below the cost of shipping AMA-licensed content.
    files: { 'src/data/codes.json': `{
      "99201": "Office or other outpatient visit, established patient, level 1",
      "99202": "Office or other outpatient visit, established patient, level 2",
      "99203": "Office or other outpatient visit, established patient, level 3",
      "99204": "Office or other outpatient visit, established patient, level 4",
      "99205": "Office or other outpatient visit, established patient, level 5",
      "99206": "Office or other outpatient visit, established patient, level 6",
      "99207": "Office or other outpatient visit, established patient, level 7",
      "99208": "Office or other outpatient visit, established patient, level 8",
      "99209": "Office or other outpatient visit, established patient, level 9",
      "99210": "Office or other outpatient visit, established patient, level 10",
      "99211": "Office or other outpatient visit, established patient, level 11",
      "99212": "Office or other outpatient visit, established patient, level 12",
      "99213": "Office or other outpatient visit, established patient, level 13",
      "99214": "Office or other outpatient visit, established patient, level 14",
      "99215": "Office or other outpatient visit, established patient, level 15",
      "99216": "Office or other outpatient visit, established patient, level 16",
      "99217": "Office or other outpatient visit, established patient, level 17",
      "99218": "Office or other outpatient visit, established patient, level 18",
      "99219": "Office or other outpatient visit, established patient, level 19",
      "99220": "Office or other outpatient visit, established patient, level 20",
      "99221": "Office or other outpatient visit, established patient, level 21",
      "99222": "Office or other outpatient visit, established patient, level 22",
      "99223": "Office or other outpatient visit, established patient, level 23",
      "99224": "Office or other outpatient visit, established patient, level 24",
      "99225": "Office or other outpatient visit, established patient, level 25"
}
` } },

  { check: 13, name: 'an undocumented runtime dependency',
    files: {}, pkg: { dependencies: { 'left-pad': '^1.0.0' } } },

  { check: 14, name: 'a bookmark write in a read-only app',
    manifest: { permissions: ['activeTab', 'storage', 'bookmarks'] },
    files: { 'src/sw/sw.js': 'chrome.bookmarks.remove("42");\n' } }
];

function build(root, { manifest = {}, files = {}, pkg = {} }) {
  const dir = join(root, '01-fixture');
  mkdirSync(dir, { recursive: true });

  const mf = { ...BASE_MANIFEST, ...manifest };
  for (const [k, v] of Object.entries(mf)) if (v === undefined) delete mf[k];
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(mf, null, 2));
  writeFileSync(join(dir, 'package.json'),
    JSON.stringify({ name: 'fixture', private: true, ...pkg }, null, 2));

  for (const [rel, body] of Object.entries({ ...BASE_FILES, ...files })) {
    const target = join(dir, rel);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, body);
  }
  writeFileSync(join(root, 'waivers.json'), '{}');

  // Several checks load their data from tools/data and degrade to a no-op when
  // it is absent — check 12 is entirely inert without its host list. Copying it
  // in is what makes the fixture root a faithful stand-in rather than a softer
  // version of the real thing.
  const data = join(HERE, 'data');
  if (existsSync(data)) cpSync(data, join(root, 'tools', 'data'), { recursive: true });
}

function runVerify(root) {
  try {
    return { code: 0, out: execFileSync(process.execPath, [VERIFY], { cwd: root, encoding: 'utf8' }) };
  } catch (err) {
    return { code: err.status ?? 1, out: `${err.stdout ?? ''}${err.stderr ?? ''}` };
  }
}

let failed = 0;
console.log(`\nverify-fixtures · ${CASES.length} case(s)\n`);

for (const c of CASES) {
  const root = mkdtempSync(join(tmpdir(), 'cbc-fixture-'));
  try {
    build(root, c);
    const { code, out } = runVerify(root);

    const fired = new Set([...out.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1])));
    const ok = c.check === null
      ? code === 0 && fired.size === 0
      : code !== 0 && fired.has(c.check);

    console.log(`  ${ok ? '✓' : '✗'} ${c.check === null ? 'baseline' : `check ${String(c.check).padStart(2)}`} — ${c.name}`);
    if (!ok) {
      failed++;
      console.log(`      expected ${c.check === null ? 'a clean pass' : `check ${c.check} to fire`}; ` +
                  `got exit ${code}, checks [${[...fired].join(', ') || 'none'}]`);
      console.log(out.split('\n').map((l) => `      | ${l}`).join('\n'));
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

if (failed) {
  console.log(`\n  ${failed} fixture(s) did not behave as expected — the guardrail is not doing what it claims\n`);
  process.exit(1);
}
console.log(`\n  ✓ every fixture was rejected by the check it was built to break\n`);
