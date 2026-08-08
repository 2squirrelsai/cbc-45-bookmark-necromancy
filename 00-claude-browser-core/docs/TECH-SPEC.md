# Technical Spec — `@cbc/core`

**Target:** Chrome 138+ (Prompt API and Summarizer stable in extensions at 138).
`"minimum_chrome_version": "138"` in every app manifest.

---

## 1. Package shape

```
00-claude-browser-core/
├── package.json                  name: "@cbc/core", type: "module"
├── manifest.base.json            merged into every app manifest at build time
├── src/
│   ├── index.js                  public surface — apps import only from here
│   ├── capture/
│   │   ├── extract.js            injected function; runs in the page
│   │   ├── anchor.js             W3C text-quote / text-position selectors
│   │   ├── markdown.js           DOM → markdown (offscreen)
│   │   └── types.js              PageCapture, Block, Anchor
│   ├── route/
│   │   ├── router.js             TaskProfile → tier resolution
│   │   ├── local.js              Chrome built-in AI wrapper
│   │   ├── cloud.js              Anthropic Messages API (SW only)
│   │   └── handoff.js            delegates to deeplink/
│   ├── consent/
│   │   ├── ledger.js             append-only transmission record
│   │   └── gate.js               first-transfer consent per origin
│   ├── keys/
│   │   └── vault.js              BYOK get/set/validate
│   ├── deeplink/
│   │   └── claude-link.js        claude:// and https fallback
│   ├── panel/
│   │   ├── shell.js              side-panel bootstrap
│   │   └── tokens.css            design tokens
│   ├── offscreen/
│   │   ├── host.js               SW-side lifecycle manager
│   │   └── document.html/.js     the offscreen page itself
│   └── store/
│       ├── config.js             chrome.storage.local, small values
│       └── db.js                 IndexedDB, offscreen-hosted
└── docs/
```

`src/index.js` is the only import path apps may use. `tools/verify.mjs` rejects
deep imports into `@cbc/core/src/...`.

---

## 2. `manifest.base.json` — the permission contract

```json
{
  "manifest_version": 3,
  "minimum_chrome_version": "138",
  "permissions": ["activeTab", "scripting", "storage", "sidePanel", "alarms"],
  "optional_host_permissions": ["https://*/*"],
  "host_permissions": [],
  "background": { "service_worker": "sw.js", "type": "module" },
  "side_panel": { "default_path": "panel.html" },
  "options_page": "options.html",
  "icons": { "16": "icons/16.png", "32": "icons/32.png", "48": "icons/48.png", "128": "icons/128.png" }
}
```

**Warning audit** — every entry verified against Chrome's permissions list:

| Permission | Warning shown |
|---|---|
| `activeTab` | none |
| `scripting` | none |
| `storage` | none |
| `sidePanel` | none |
| `alarms` | none |
| `optional_host_permissions` | none at install; per-site prompt at runtime |

Net: **zero install-time warnings.**

`api.anthropic.com` is deliberately **not** in `host_permissions`. It is requested
at runtime when the user first configures a key:

```js
await chrome.permissions.request({ origins: ["https://api.anthropic.com/*"] });
```

An app that never uses the cloud tier never asks for it.

### Escalation waivers

An app needing more must add to its own manifest **and** register the reason in
`waivers.json` at the repo root:

```json
{ "18-extension-auditor": { "management": "reads the user's own installed extension list — the entire product" } }
```

`verify.mjs` fails on any unwaived permission.

---

## 3. `capture/` — page to structure

### `PageCapture`

```js
{
  url, canonicalUrl, title, siteName, capturedAt,   // ISO string
  mode: 'selection' | 'article' | 'full' | 'intent',
  blocks: [ Block ],
  meta: { lang, wordCount, byline?, publishedAt?, description? },
  screenshot?: dataUrl                               // only if the app asks
}

Block = { id, type: 'heading'|'para'|'list'|'code'|'table'|'quote',
          text, markdown, anchor: Anchor }
```

### `extract.js`

Runs as the `func` argument to `chrome.scripting.executeScript` in the **ISOLATED**
world. It receives no page JS access and needs none.

Extraction order:
1. **selection** — if `window.getSelection()` is non-empty, capture only that,
   expanded to enclosing block elements.
2. **article** — Readability-equivalent scoring: candidate containers ranked by
   text density, link density, comma count, and `<p>` count. Strip `nav`, `aside`,
   `footer`, `[role=banner]`, `[aria-hidden=true]`, elements with zero rendered
   size, and known cookie-banner selectors.
3. **full** — whole `<body>`, chrome stripped, used when article scoring finds no
   confident candidate.
4. **intent** — app supplies a natural-language selector ("just the methods
   section"). Extract at `article` fidelity, then let `route/` narrow it. Used by
   app 13.

Restricted pages (`chrome://`, the Chrome Web Store, `file://` without the user
toggle) cannot be injected into. Detect and return a typed
`CaptureError('restricted_page')` rather than throwing — every app surfaces the
same message.

### `anchor.js` — provenance

Every `Block` carries a W3C Web Annotation selector pair:

```js
Anchor = {
  quote:    { exact, prefix, suffix },   // TextQuoteSelector, 32 chars context
  position: { start, end },              // TextPositionSelector, body text offsets
  path:     string                       // CSS path, last-resort hint only
}
```

`resolve(anchor, document)` returns a `Range` or `null`, trying in order:
1. Exact quote match, disambiguated by prefix/suffix
2. Position offsets, validated against the quote
3. Fuzzy quote match — Levenshtein ratio ≥ 0.8 over a sliding window
4. `null`, and the caller reports "this passage has changed or been removed"

Step 4 is a feature, not a failure. It is what lets apps 02, 27, 46 tell the user
the source was edited.

**Do not** rewrite this from scratch per app. It is the hardest correct thing in
the package.

### `markdown.js`

DOM → markdown, bundled (no remote code). Runs in the offscreen document because
it needs `DOMParser`. Preserves tables, code fences with detected language, and
converts relative URLs to absolute against the capture's base.

---

## 4. `route/` — the model router

### API

```js
import { route } from '@cbc/core';

const result = await route({
  task: 'compare-specs',
  profile: { sensitivity: 'low', size: 12_000, quality: 'final', budget: 'metered' },
  system: '…',
  input:  capture,
  schema: {…}          // optional; forces structured output
});
// → { tier: 'local'|'cloud'|'handoff', output, usage, ledgerId }
```

### `local.js` — Chrome built-in AI

Feature-detect **at call time**, never at module load:

```js
const ok = 'LanguageModel' in self &&
           (await LanguageModel.availability()) === 'available';
```

Wrapped surfaces: `LanguageModel` (Prompt API), `Summarizer`, `Translator`,
`LanguageDetector`. `Writer` / `Rewriter` / `Proofreader` are behind trials — probe
and treat absence as normal.

Sessions are expensive to create and cheap to reuse. Keep one per task type,
destroy on `chrome.runtime.onSuspend`. Never hold a session in a global that the
service worker's death would orphan — key it in the offscreen document.

**What local is for:** relevance triage, classification, chunk ranking, PII
detection before a cloud call, verb-menu generation, feed-item filtering, and
first-pass noise rejection in diff watching. Cheap, private, high-frequency.

### `cloud.js` — Anthropic Messages API

**Service worker only.** Content scripts are bound by same-origin policy and will
fail; `verify.mjs` enforces the file location.

```js
POST https://api.anthropic.com/v1/messages
  x-api-key: <from keys/vault.js>
  anthropic-version: 2023-06-01
  content-type: application/json
```

Required behaviors:
- **Prompt caching on the system block.** Cached reads bill at 0.1× and do not
  count against the input-tokens-per-minute limit. Every repeated system prompt in
  this portfolio is marked `cache_control: {type: 'ephemeral'}`.
- **Model default `claude-haiku-4-5`.** Escalate to Sonnet only when
  `quality: 'final'`. Note Sonnet's $2/$10 introductory pricing runs through
  Aug 31, 2026 and rises to $3/$15 after.
- **Abort on tab close.** Pass an `AbortSignal`; a 30-second unresolved `fetch`
  kills the service worker.
- **Never retry blind.** On 429, read `retry-after`, surface it, do not loop.
- **Record before send.** `ledger.record()` is awaited *before* `fetch`, not after.
  A crash mid-request must still leave a trace.

### `handoff.js`

Zero inference, zero cost, zero ToS surface. Delegates to `deeplink/`. This is the
tier that makes the portfolio work without an API key.

---

## 5. `consent/` — the ledger

### `ledger.js`

Append-only, in `chrome.storage.local` under `cbc:ledger`. Ring buffer, default
2,000 entries.

```js
LedgerEntry = {
  id, at,                    // ISO
  origin,                    // the page the content came from
  destination,               // 'api.anthropic.com' | 'local' | 'deeplink' | app-declared
  tier,                      // local | cloud | handoff
  task,                      // app-supplied label
  bytes,                     // payload size
  sha256,                    // hash of payload — NOT the payload
  blockIds: [...],           // which captured blocks went
  outcome                    // 'sent' | 'failed' | 'aborted'
}
```

**Payloads are never stored.** The hash lets a user verify what was sent if they
still have the source; storing the content would recreate the exact liability the
ledger exists to disprove.

`record()` returns a `ledgerId` that the caller must pass to `commit(id, outcome)`.
An entry left uncommitted for over 60 seconds is swept to `'aborted'` by an alarm.

### `gate.js`

Before the first cloud transmission from any origin:

1. Show the affirmative-consent panel — what will be sent, where, why, and the
   byte count.
2. Record the grant with a timestamp and the policy version string.
3. Re-prompt if the disclosure text changes — this is the Aug 1 "proactively
   notify users when data handling changes" requirement, and it is why the
   policy version is stored alongside the grant.

No consent, no cloud tier. The router falls through to local or handoff.

---

## 6. `keys/vault.js`

```js
await vault.set(key)      // validates with a 1-token ping before storing
await vault.get()         // SW context only — throws elsewhere
await vault.clear()
await vault.status()      // 'absent' | 'present' | 'invalid' | 'unverified'
```

Rules, all enforced by `verify.mjs`:
- `chrome.storage.local` only. **Never `storage.sync`** — it would replicate the
  key to every signed-in Chrome profile.
- Never returned to a content script, a panel, or an options page. The options
  page writes and checks status; it never reads back.
- `storage.local` is not encrypted. The options page says so in plain language.
  Users who won't accept that use the handoff tier, which is the honest answer.

---

## 7. `deeplink/claude-link.js`

```js
openInClaude({ prompt, files?, folder?, target: 'chat'|'cowork'|'code' })
```

| Target | URL |
|---|---|
| chat | `claude://claude.ai/new?q=<enc>` |
| cowork | `claude://cowork/new?q=<enc>&folder=<enc>&file=<enc>` (folder/file repeatable) |
| code | `claude://code/new?q=<enc>&folder=<enc>` |

Hard constraints:
- **`q` truncates at ~14,000 characters.** The module enforces 13,500 and returns
  `{truncated: true, dropped: n}` so the app can decide what to do — never
  silently clips.
- All values URL-encoded.
- Folders passed by link are treated as untrusted and always show a confirmation
  dialog. Expected, not a bug.

**Availability probing.** `claude://` requires Claude Desktop. There is no
reliable feature detection for a custom scheme, so: attempt navigation, start a
1,200ms timer, and if the document never loses focus, assume failure and fall back
to `https://claude.ai/new` with the payload copied to the clipboard and an explicit
instruction. Cache the outcome in config; offer a manual override in options.

> 🔴 **PRE-FLIGHT — do this before building the fallback path.**
> **Assume `?q=` does not work on the `https://` form until proven otherwise.**
> Load `https://claude.ai/new?q=hello` in a profile without Claude Desktop. If the
> composer pre-fills, the web fallback becomes a real one-click path and
> `openInClaude()` should prefer it over the clipboard. If it doesn't, no code
> changes — that's what's already specced. Full procedure:
> [`OPEN-QUESTIONS.md#pf-1`](../../OPEN-QUESTIONS.md).

---

## 8. `offscreen/` — the one document

One per extension, created lazily, reasons: `DOM_PARSER`, `DOM_SCRAPING`,
`WORKERS`, `BLOBS`.

Hosts: markdown conversion, IndexedDB, local-model session cache, and (later)
WASM embeddings.

`chrome.runtime` is the only extension API available inside it — everything else
round-trips through the service worker.

Messages from the offscreen document reset the service-worker idle timer. That is
the **sanctioned** keepalive; do not add a heartbeat loop on top of it. Chrome's
docs explicitly warn against fighting termination.

---

## 8b. Overlay convention — what a closed shadow root does and does not buy

Twelve apps in this portfolio render their UI in a **closed shadow root attached to
`document.documentElement`**, so the page's own DOM is never mutated and page script
cannot restyle, read or remove our surface. That much holds.

What it does **not** buy, and no spec in this portfolio may claim it does:

- **It does not hide us from other extensions.**
  `chrome.dom.openOrClosedShadowRoot(host)` returns a closed root to any content
  script, with **no permission required**. Another extension can read our overlay.
  Treat everything rendered there as visible to any extension the user has installed
  — never put a key, a token, or a raw document body in the DOM of an overlay.
- **It does not hide the host element.** The `<div>` we attach to is an ordinary
  child of `documentElement` and is trivially findable. Closed-ness protects the
  *contents*, not the *presence*.
- **It is not a security boundary against the page in the ordinary sense.** The page
  can observe that a node was added, can measure layout shifts, and can detect us by
  timing. It simply cannot reach inside.

Symmetrically: a closed root does not stop *us* reading someone else's. Two apps
depend on that — 33 Hidden Layer scans inside closed roots because hiding text there
is the technique it exists to reveal, and 39 Receipts serializes them because a
receipt that silently dropped their contents would be the defect it exists to avoid.
34 Semantic Repair reads them and declines to repair them, as a stated policy rather
than a platform limit.

Verified against the Chrome documentation on 2026-08-02. An earlier revision of four
specs described closed shadow roots as unreachable "by design of the platform"; that
was wrong, and this section exists so the mistake is corrected in one place that the
others inherit.

## 9. Messaging contract

One envelope, versioned, so 28 apps don't invent 28 protocols:

```js
{ v: 1, kind: 'capture.request' | 'route.run' | 'ledger.read' | …,
  reqId, payload }
```

Listener pattern — the shape that avoids the single most common extension bug:

```js
// top level, synchronous, NOT async
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.v !== 1) return;                  // not ours; let others answer
  handle(msg, sender).then(sendResponse, e =>
    sendResponse({ error: String(e?.message ?? e) }));
  return true;                               // keeps the channel open
});
```

Never make the listener itself `async` — an async listener always returns a
promise resolving to `undefined`, which Chrome converts to `null` and which can
shadow another listener's real response.

---

## 10. Build

**Path convention.** The checked-in manifest is `manifest.src.json` and
references `src/…` paths; `tools/build.mjs` reads it, merges the base, and writes
a real `manifest.json` into `dist/`, keeping that layout. Every tool resolves
`manifest.src.json` first and falls back to `manifest.json`, so `dist/` and the
fixture harness work unchanged.

> **Load `dist/<app>`, not `<app>`.** An earlier revision of this section said
> every app "loads unpacked straight from source with no build step". That was
> true only while the apps were skeletons that imported nothing. The moment an
> app does `import { route } from '@cbc/core'`, loading it from source fails at
> registration with *Failed to resolve module specifier "@cbc/core"* — Chrome
> resolves neither bare specifiers nor `node_modules`, which is the whole reason
> the core is inlined at build time. Run `npm run build` first and load
> `dist/<app>`. `tools/build.mjs` prints that path when it finishes.
>
> Apps affected today: 01, 06, 08, 18, 33 — every app that imports the core.
> `tools/loadtest.mjs` is the machine check for exactly this failure; it needs
> `npx playwright install chromium` before it can run.

pnpm workspace. Per app: `esbuild` → flat `dist/`, one bundle per entry point
(`sw.js`, `panel.js`, `options.js`, content scripts). `@cbc/core` is bundled in,
not shared at runtime.

```
pnpm build            all apps
pnpm build 01         one app
pnpm verify           the linter
pnpm pack:01          zip for Web Store upload
```

`tools/verify.mjs` checks:

| # | Check | Fails on |
|---|---|---|
| 1 | Permission allowlist | Any permission outside the base set without a `waivers.json` entry |
| 2 | Manifest validity | `manifest_version !== 3`, missing `name`/`version`/`description`/`icons` |
| 3 | No SW timers | `setTimeout`/`setInterval` in any `src/sw/**` file |
| 4 | Static listeners | `addListener` reached only via top-level statements in SW entry |
| 5 | No async listeners | `onMessage.addListener(async` anywhere |
| 6 | Cloud call location | Network I/O to `api.anthropic.com` outside `src/sw/**`. Naming the origin in `chrome.permissions.request({origins})` is **allowed** — permission requests require a user gesture and must run in a document, so the check only fires when the same file also does `fetch`/XHR/WebSocket/`sendBeacon` |
| 7 | claude.ai automation | Any content-script match or `executeScript` target on `claude.ai` |
| 8 | Storage limits | `storage.sync` write with a literal over 8KB, or any key write |
| 9 | No remote code | `eval(`, `new Function(`, remote `<script src>` in packaged HTML |
| 10 | Ledger coverage | A `route/cloud.js` fetch not preceded by a `ledger.record` in the same function |

Checks 6, 7, 10, 11 and 12 are the ones that matter. The rest are hygiene.

The table above lists the original ten. `tools/verify.mjs` now implements
fourteen — 11 (no CPT data), 12 (no telemetry), 13 (no undocumented runtime
dependencies) and 14 (bookmarks read-only) were added after this section was
written. `tools/verify-fixtures.mjs` proves each of the fourteen rejects a
fixture built to break it; run it with `pnpm verify:fixtures`.

Check 12 loads its host list from `tools/data/telemetry-hosts.json` and is inert
without it. The verifier now says so in its output rather than reporting a clean
pass it did not earn.

---

## 11. Definition of done

- [x] `pnpm build && pnpm verify` passes clean — `tools/build.mjs` bundles all 27,
      both verifiers pass on the source tree and on `dist/`
- [x] A reference app (01) loads unpacked with **no permission dialog** and no red
      Errors badge — `tools/loadtest.mjs` asserts this for all 27, not just 01,
      by launching Chromium against each `dist/` directory and reading
      `chrome://extensions`. This is a machine check now, not a manual one
- [ ] Capture returns well-formed `PageCapture` on: a news article, a GitHub repo
      page, a Google Docs document, a PDF viewer tab, and a heavy SPA
- [ ] `anchor.resolve()` re-finds a highlight after a page reload and after the
      surrounding paragraph is edited; returns `null` when the passage is deleted
- [ ] Router selects `local` for a `triage` profile with no key present, `cloud`
      with a key and consent, `handoff` with neither
- [ ] Ledger has an entry for every cloud call, including one that was aborted
      mid-flight
- [ ] Service worker terminated (card shows "inactive"), then an alarm fires and
      the feature still works — **tested with DevTools closed**
- [ ] With the API key cleared, the reference app still captures and still hands
      off via deep link
