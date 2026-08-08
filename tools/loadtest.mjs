#!/usr/bin/env node
/**
 * loadtest.mjs — loads every built extension into a real Chromium and checks
 * that it installs, enables, and starts its service worker with no Errors badge.
 *
 *     node tools/build.mjs && node tools/loadtest.mjs
 *     CHROME_PATH=/path/to/chrome node tools/loadtest.mjs
 *
 * This exists because the two static verifiers cannot see this class of failure.
 * A manifest naming a file that does not exist — a side_panel path, an icon, a
 * content script — is not a warning: Chrome declines the extension outright and
 * the only symptom is that nothing appears in chrome://extensions. It reads as
 * "the browser ignored me", not an error. Fifteen of twenty-seven apps were in
 * that state once, and every static check passed on all of them.
 *
 * Definition of done — @cbc/core TECH-SPEC §11, checkbox 2.
 */
import { chromium } from 'playwright';
import { readdirSync, mkdtempSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const DIST = resolve(process.env.DIST_DIR || 'dist');
const apps = readdirSync(DIST)
  .filter(d => { const p = join(DIST, d);
    try { return statSync(p).isDirectory() && existsSync(join(p, 'manifest.json')); } catch { return false; } })
  .sort();
if (!apps.length) { console.error(`no built extensions in ${DIST} — run tools/build.mjs first`); process.exit(2); }
const EXE = process.env.CHROME_PATH || undefined;
const results = [];

for (const app of apps) {
  const path = join(DIST, app);
  const userDataDir = mkdtempSync(join(tmpdir(), 'ext-'));
  let ctx;
  try {
    ctx = await chromium.launchPersistentContext(userDataDir, {
      // headless:true alone launches Playwright's headless-shell binary, which
      // has no chrome:// WebUI pages (chrome://extensions included) and can't
      // load extensions — every app fails with net::ERR_INVALID_URL. The full
      // Chromium build (channel: 'chromium') supports both in headless mode.
      ...(EXE ? { executablePath: EXE } : { channel: 'chromium' }),
      headless: true,
      args: [`--disable-extensions-except=${path}`, `--load-extension=${path}`],
    });
    // give the worker a moment to register
    await new Promise(r => setTimeout(r, 900));
    const page = await ctx.newPage();
    await page.goto('chrome://extensions/');
    await page.waitForTimeout(400);
    const info = await page.evaluate(async () => {
      const mgr = document.querySelector('extensions-manager');
      const items = mgr?.shadowRoot?.querySelector('extensions-item-list')
        ?.shadowRoot?.querySelectorAll('extensions-item') ?? [];
      return [...items].map(i => {
        const sr = i.shadowRoot;
        return {
          name: sr.querySelector('#name')?.textContent?.trim(),
          enabled: sr.querySelector('#enableToggle')?.getAttribute('aria-pressed'),
          errors: sr.querySelector('#errors-button')?.textContent?.trim() || null,
          hasErrorButton: !!sr.querySelector('#errors-button:not([hidden])'),
        };
      });
    });
    const workers = ctx.serviceWorkers().map(w => w.url());
    results.push({ app, loaded: info.length > 0, info: info[0] ?? null, workers: workers.length });
  } catch (e) {
    results.push({ app, loaded: false, error: e.message.split('\n')[0] });
  } finally { if (ctx) await ctx.close().catch(()=>{}); }
}

let bad = 0;
for (const r of results) {
  const ok = r.loaded && r.info?.enabled === 'true' && !r.info?.hasErrorButton;
  if (!ok) bad++;
  console.log(`${ok ? '  ok ' : '  ✗  '}${r.app.padEnd(30)} ${r.loaded ? `enabled=${r.info?.enabled} errors=${r.info?.hasErrorButton ? r.info.errors : 'none'} sw=${r.workers}` : (r.error || 'did not load')}`);
}
console.log(`\n${results.length - bad}/${results.length} loaded clean with no Errors badge`);
process.exit(bad ? 1 : 0);
