# `@cbc/core` — Claude Browser Core

The shared substrate for all 28 extensions in this portfolio.

Every extension here does some version of the same four things: **read part of a
web page**, **decide whether that content is worth spending a frontier model on**,
**get it to Claude by a sanctioned route**, and **prove to the user exactly what
left their machine**. This package does those four things once, correctly, so the
28 apps on top of it contain nothing but their own idea.

---

## How it reaches an extension

`@cbc/core` is a workspace package, not a runtime dependency. It is **inlined**
into every extension at build time, because MV3 forbids remotely hosted code and
Chrome resolves neither bare specifiers nor `node_modules` at runtime. Each
packaged extension therefore carries its own flattened copy of the parts of core
it imports — esbuild's ESM tree-shaking means an app that never calls
`ensureOffscreen()` ships none of the offscreen host.

```
00-claude-browser-core/src/     the source of truth, edited here
        │
        │  tools/build.mjs — esbuild, @cbc/core aliased to the package source
        ▼
dist/<app>/src/sw/sw.js         one self-contained file, no imports left
```

```bash
node tools/build.mjs            # every app -> dist/
node tools/build.mjs 01         # just the reference app
node tools/loadtest.mjs         # load each dist/ into Chromium, assert no errors
npm run check                   # build + both verifiers on source and on dist
```

Nothing is "installed" into an extension and nothing is shared between them:
Chrome has no mechanism for sharing code across extensions, so 27 copies is not
a shortcut, it is the only shape available. The per-app `package.json` declares
`"@cbc/core": "workspace:*"` so editors and the workspace agree with the
bundler; the bundler itself resolves by alias, so a clean checkout builds with no
install step.

**`manifest.base.json` is a template, not a parent.** Only policy keys are
inherited — `minimum_chrome_version`, `optional_host_permissions`,
`host_permissions`. Anything that names a file must come from the app, and
permissions are never unioned: each app's set is minimal and separately verified,
and widening it at build time would undo the property the portfolio is built on.

---

## Why this exists

Three constraints, discovered during research, shape every line of this package:

1. **Reading the DOM and shipping it somewhere is the malware signature of 2026.**
   287 extensions with 37.4M installs were caught doing exactly that in February.
   Anything we build has to be legible as *not that* — which is an architectural
   property, not a marketing claim.

2. **Chrome Web Store policy changed on August 1, 2026.** Collected data must be
   *strictly necessary to the disclosed single purpose*, all collection needs
   prominent disclosure, and data-handling changes require proactive user
   notification post-install. The consent ledger in this package is how we comply.

3. **"Summarize this page" is now worth $0.** Chrome ships Gemini Nano free to
   extensions (Prompt API and Summarizer stable since Chrome 138). Any product
   that pays Anthropic for work a local model can do is burning margin. The router
   in this package is the economic engine of the whole portfolio.

---

## What it provides

| Module | Job |
|---|---|
| `capture/` | DOM → a canonical `PageCapture`: article extraction, selection, clean markdown, and W3C text-quote anchors for every extracted block |
| `route/` | Picks local Gemini Nano, cloud Claude (BYOK), or pure deep-link handoff per task, and degrades gracefully when a tier is unavailable |
| `consent/` | The transmission ledger. Nothing leaves the machine without an entry. Exportable by the user, first-transfer consent gate per origin |
| `keys/` | BYOK storage and validation. The key lives in the service worker and never touches a content script or `storage.sync` |
| `panel/` | Side-panel shell + a small design system so 28 apps don't each invent one |
| `offscreen/` | The one offscreen document: DOM parsing, markdown conversion, IndexedDB, WASM hosting, and the sanctioned service-worker keepalive |
| `deeplink/` | `claude://` and `https://claude.ai` handoff with availability probing and the 14,000-character cap enforced |
| `store/` | Config in `chrome.storage.local`, content in IndexedDB. Enforces the limits that bite people later |

---

## The permission contract

Every app in this portfolio ships this and nothing more at install time:

```json
"permissions": ["activeTab", "scripting", "storage", "sidePanel", "alarms"],
"optional_host_permissions": ["https://*/*"]
```

That set produces **zero user-facing permission warnings**. Host access is
requested per-site at runtime, at the moment of use, via
`chrome.permissions.request()`.

`tools/verify.mjs` fails the build if an app adds a permission outside the
allowlist without an explicit, documented waiver. This is the single most
important guardrail in the repo — Anthropic's own extension requests `debugger`
plus broad host access and sits at 2.7 stars.

---

## The iron rules

Lifted from Chrome's own docs and enforced by `tools/verify.mjs` where possible:

1. No state in service-worker globals. It dies after 30 seconds idle.
2. No `setTimeout` / `setInterval` in the service worker. `chrome.alarms` only.
3. Event listeners registered synchronously at module top level. Chrome only
   re-attaches static listeners when it revives the worker.
4. Message listeners are never `async`. Do async work inside and `return true`.
5. All network calls to `api.anthropic.com` originate in the service worker.
   Content scripts are bound by same-origin and will fail.
6. No remote code, no `eval`. Everything ships in the package (MV3 hard rule,
   and the Blue Argon rejection code).
7. The product must work with no API key configured. A Web Store reviewer who
   installs it and sees a dead UI files a Yellow Magnesium rejection.

Test with DevTools **closed**. Open DevTools pins the worker alive and hides
violations of rules 1 through 3.

---

## Repo layout

```
extensions/                        pnpm workspace root
├── pnpm-workspace.yaml
├── tools/verify.mjs               permission + iron-rule linter
├── 00-claude-browser-core/        this package (@cbc/core)
├── 01-cowork-dropbox/             app
├── 03-zero-warning/               app
└── …                              26 more
```

Each app declares `"@cbc/core": "workspace:*"` and bundles it. There is no shared
runtime and no remote loading — every app ships its own flattened copy.

---

## Status

**Implemented.** Every module body is written; there are no `not implemented`
stubs left. `docs/TECH-SPEC.md` remains the contract and `docs/BUILD-PLAN.md`
records the sequence it was built in, including three places the implementation
departs from the spec and why.

96 unit tests (`npm test`), and `node tools/verify-fixtures.mjs` proves all
fourteen `verify.mjs` checks reject a deliberately broken fixture.

Not yet done, and both need a browser rather than more code:

- the service-worker lifecycle item in TECH-SPEC §11 — terminate the worker to
  "inactive", fire an alarm, confirm the feature still works, **with DevTools
  closed**, since open DevTools pins the worker alive and masks every violation
  of iron rules 1 through 3
- capture verified against live versions of the five fixture page types. The
  shapes are covered by Chromium fixtures; real pages are messier than fixtures

`OPEN-QUESTIONS.md` **PF-1** is still unsettled. It is encoded as
`WEB_ACCEPTS_Q` in `deeplink/claude-link.js` with a test asserting the fallback
matches the flag, so settling it is a one-line change and not an archaeology
expedition.
