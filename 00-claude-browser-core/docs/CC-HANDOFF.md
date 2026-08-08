# Claude Code Handoff — `@cbc/core`

## Context

Build the shared foundation package for a portfolio of 28 Chrome extensions that
pipe web page context into Claude. This package is **not** a shippable extension —
it is the substrate the other 27 import. Its job is to make "capture part of a
page, decide which model should handle it, send it by a sanctioned route, and log
exactly what left the machine" a 30-line operation for every app downstream.

Three research findings drive the architecture and are non-negotiable:
reading the DOM and transmitting it is the malware signature of 2026 (so the
transmission ledger is structural, not a feature); Chrome Web Store policy as of
2026-08-01 requires data collection be strictly necessary to a disclosed single
purpose; and Chrome ships Gemini Nano free to extensions, so paying Anthropic for
work a local model can do burns margin for no reason.

## Tech Stack

- **Platform**: Chrome Extension Manifest V3, `minimum_chrome_version: 138`
- **Language**: JavaScript, ESM (`"type": "module"` everywhere). No TypeScript —
  extension tooling friction outweighs the benefit at this size. JSDoc types on
  all public surfaces instead.
- **Build**: pnpm workspaces + esbuild. No bundler config framework, no webpack.
- **Local inference**: Chrome built-in AI — `LanguageModel`, `Summarizer`,
  `Translator`, `LanguageDetector`
- **Cloud inference**: Anthropic Messages API, `anthropic-version: 2023-06-01`,
  BYOK, called only from the service worker
- **Storage**: `chrome.storage.local` for config, IndexedDB (offscreen-hosted) for
  content
- **Testing**: `node:test` for pure logic; manual `chrome://extensions` load for
  everything else
- **Zero runtime dependencies.** MV3 forbids remote code; every dependency is a
  supply-chain risk in a package that reads page content. Write the markdown
  converter and the fuzzy matcher.

## Project Location

```
/Users/anthonyturner/projects/claude-browser-extensions/00-claude-browser-core
```

Workspace root is `/Users/anthonyturner/projects/claude-browser-extensions`.

## Requirements

1. Create the pnpm workspace root with `pnpm-workspace.yaml` matching `*/`.
2. Create `@cbc/core` as a package with `"type": "module"` and a single public
   entry at `src/index.js`.
3. Implement `manifest.base.json` with exactly the permissions
   `["activeTab","scripting","storage","sidePanel","alarms"]` and
   `optional_host_permissions: ["https://*/*"]`. No `host_permissions`.
4. Implement `capture/extract.js` — an injectable function returning a
   `PageCapture` for selection / article / full modes. Article mode uses text
   density, link density, and `<p>` count scoring. Strip nav, aside, footer,
   `[role=banner]`, `[aria-hidden=true]`, zero-size elements, and cookie banners.
5. Implement `capture/anchor.js` — W3C TextQuoteSelector (32-char prefix/suffix)
   and TextPositionSelector creation, plus `resolve()` with a four-step cascade:
   exact → position-validated → fuzzy (Levenshtein ratio ≥ 0.8, sliding window) →
   `null`.
6. Implement `capture/markdown.js` — DOM to markdown, runs in the offscreen
   document, preserves tables and fenced code, absolutizes URLs.
7. Implement `route/router.js` — `TaskProfile` to tier resolution using the
   documented first-match-wins order.
8. Implement `route/local.js` wrapping Chrome built-in AI, feature-detecting at
   call time, caching sessions in the offscreen document keyed by task type.
9. Implement `route/cloud.js` — Messages API from the service worker only, with
   `cache_control: {type:'ephemeral'}` on the system block, `claude-haiku-4-5` as
   default and Sonnet only for `quality: 'final'`, `AbortSignal` support, and
   `retry-after` honored without a retry loop.
10. Implement `consent/ledger.js` — append-only ring buffer in
    `chrome.storage.local`, 2,000 entries, storing a SHA-256 of the payload and
    never the payload. `record()` returns an id; `commit(id, outcome)` closes it;
    an alarm sweeps uncommitted entries older than 60s to `'aborted'`.
11. Implement `consent/gate.js` — first-transfer-per-origin affirmative consent,
    storing the grant with a policy version string and re-prompting when that
    version changes.
12. Implement `keys/vault.js` — set (with a validation ping before storing), get
    (service-worker context only, throws elsewhere), clear, status.
13. Implement `deeplink/claude-link.js` — `claude://` for chat/cowork/code with
    13,500-char enforcement on `q` returning `{truncated, dropped}`, plus the
    focus-timer availability probe and the clipboard fallback.
14. Implement `offscreen/host.js` — lazy creation, single document, reasons
    `DOM_PARSER`, `DOM_SCRAPING`, `WORKERS`, `BLOBS`.
15. Implement `panel/shell.js` and `panel/tokens.css` — side-panel bootstrap
    opened only on user gesture, plus design tokens.
16. Implement `store/config.js` and `store/db.js` with the documented limits
    enforced (`storage.sync` guarded to config-only, under 8KB per item).
17. Implement the versioned message envelope `{v:1, kind, reqId, payload}` and a
    `createListener()` helper that produces the correct synchronous-listener /
    `return true` shape.
18. Build `tools/verify.mjs` with all ten checks from the tech spec.
19. Add `pnpm build`, `pnpm build <n>`, `pnpm verify`, `pnpm pack:<n>` scripts.

## Architecture & Design Decisions

These are settled. Do not revisit them.

- **The core provides no agentic actuation.** No clicking, no form filling, no
  navigation. This sidesteps the entire prompt-injection class and is the
  deliberate product differentiator against Anthropic's own extension.
- **Ledger before fetch.** `ledger.record()` is awaited *before* the network call,
  never after. A crash mid-request must still leave a trace.
- **Payload hashes, never payloads.** Storing transmitted content in the ledger
  recreates the exact liability the ledger exists to disprove.
- **All `api.anthropic.com` calls originate in `src/sw/`.** Content scripts are
  bound by same-origin and will fail. `verify.mjs` enforces the file location.
- **Feature-detect Chrome AI at call time, never at module load.** Availability
  changes between sessions and by device.
- **`src/index.js` is the only public import path.** Deep imports are rejected by
  the verifier.
- **JSDoc, not TypeScript.**
- **Zero runtime dependencies.**
- **Handoff is the floor tier.** Every code path must terminate in something
  useful even with no API key, no local model, and no host permission.

## File Structure

```
claude-browser-extensions/
├── pnpm-workspace.yaml
├── package.json                     # root scripts: build, verify, pack
├── waivers.json                     # per-app permission escalations + reasons
├── tools/
│   ├── verify.mjs                   # the 10 checks
│   ├── build.mjs                    # esbuild driver, manifest merge
│   └── icons.mjs                    # generates 16/32/48/128 PNGs from a glyph
└── 00-claude-browser-core/
    ├── package.json                 # "@cbc/core", type: module
    ├── manifest.base.json
    └── src/
        ├── index.js                 # THE public surface
        ├── msg.js                   # envelope + createListener()
        ├── capture/
        │   ├── extract.js           # injectable; runs in ISOLATED world
        │   ├── anchor.js            # create() + resolve() 4-step cascade
        │   ├── markdown.js          # offscreen-only
        │   └── types.js             # JSDoc typedefs
        ├── route/
        │   ├── router.js
        │   ├── local.js
        │   ├── cloud.js             # SW-ONLY — verifier enforces
        │   └── handoff.js
        ├── consent/
        │   ├── ledger.js
        │   └── gate.js
        ├── keys/vault.js            # SW-ONLY
        ├── deeplink/claude-link.js
        ├── offscreen/
        │   ├── host.js              # SW-side manager
        │   ├── document.html
        │   └── document.js
        ├── panel/
        │   ├── shell.js
        │   └── tokens.css
        └── store/
            ├── config.js
            └── db.js
```

## What NOT to Do

- Do NOT inject into, automate, scrape, or add a content script matching
  `claude.ai`. Anthropic's consumer terms bar automated access to their services
  and enforcement is active. `verify.mjs` check 7 fails the build on this.
- Do NOT route requests through a user's Claude Pro/Max subscription, offer
  "sign in with Claude", or touch subscription credentials. BYOK or handoff only.
- Do NOT use `setTimeout` or `setInterval` in the service worker. They die with
  the worker. `chrome.alarms` only.
- Do NOT store state in service-worker globals.
- Do NOT make a `chrome.runtime.onMessage` listener `async`. Keep it synchronous,
  do async work inside, `return true`.
- Do NOT register event listeners inside async functions or callbacks. Top-level
  and synchronous only.
- Do NOT put the API key in `chrome.storage.sync` — it would replicate to every
  signed-in Chrome profile.
- Do NOT return the API key to a content script, panel, or options page.
- Do NOT call `fetch('https://api.anthropic.com/...')` from a content script.
- Do NOT use `eval`, `new Function`, or any remotely hosted script. Instant MV3
  rejection (Blue Argon).
- Do NOT add `tabs`, `debugger`, `tabCapture`, `<all_urls>`, or `webRequest` to
  the base manifest. Any one of them costs the zero-warning property.
- Do NOT add npm runtime dependencies. Write the markdown converter and the fuzzy
  matcher.
- Do NOT build a shared runtime, a cross-extension message bus, or an umbrella
  app. Each extension is independently installable and reviewable.
- Do NOT add retry loops around 429s. Read `retry-after`, surface it, stop.
- Do NOT silently truncate the deep-link `q` parameter. Return
  `{truncated, dropped}` and let the caller decide.
- Do NOT store transmitted payloads in the ledger. Hash only.
- Do NOT conclude the service worker works because it works with DevTools open.
  DevTools pins it alive and masks every lifecycle bug.

## Environment Variables

None. The Anthropic API key is user-supplied at runtime through the options page
and stored in `chrome.storage.local`. There is no `.env`, no build-time secret,
and no key ships in the package.

## Dependencies to Install

```bash
pnpm add -D esbuild
# devDependencies only. Runtime dependencies: none.
```

## Phasing

### Phase 1 — Workspace and contract
- Workspace root, `pnpm-workspace.yaml`, root `package.json` scripts
- `@cbc/core` package skeleton, `manifest.base.json`, `src/index.js` surface
- `tools/verify.mjs` with checks 1, 2, 9 working
- `tools/icons.mjs` generating placeholder icons
- **Verify**: `pnpm verify` runs and passes on an empty tree

### Phase 2 — Capture
- `capture/types.js`, `extract.js`, `anchor.js`, `markdown.js`
- Offscreen document + `offscreen/host.js`
- **Verify**: capture returns well-formed `PageCapture` on a news article, a
  GitHub repo page, a Google Doc, a PDF tab, and a heavy SPA. `anchor.resolve()`
  re-finds a highlight after reload, after the surrounding paragraph is edited,
  and returns `null` when the passage is deleted.

### Phase 3 — Routing and trust
- `keys/vault.js`, `consent/ledger.js`, `consent/gate.js`
- `route/router.js`, `local.js`, `cloud.js`, `handoff.js`
- `deeplink/claude-link.js`
- **Verify**: router picks `local` for a triage profile with no key, `cloud` with
  key + consent, `handoff` with neither. Ledger has an entry for every cloud
  call including one aborted mid-flight.

### Phase 4 — Shell, verifier, hardening
- `panel/shell.js` + `tokens.css`, `store/config.js` + `db.js`, `msg.js`
- `verify.mjs` checks 3 through 8 and 10
- **Verify**: full definition-of-done list below, with DevTools closed

## Deliverable Checklist

- [ ] `pnpm build && pnpm verify` passes clean
- [ ] `manifest.base.json` contains exactly the five allowlisted permissions
- [ ] A consuming app loads unpacked with **no permission dialog** and no red
      Errors badge
- [ ] `capture` handles article / selection / full on all five test page types
- [ ] `anchor.resolve()` passes the reload, edit, and deletion cases
- [ ] `route` resolves correctly across all four tier-selection scenarios
- [ ] `cloud.js` sets `cache_control: ephemeral` on the system block
- [ ] Ledger records before fetch, stores hashes only, sweeps aborted entries
- [ ] `vault.get()` throws outside the service worker
- [ ] Deep link enforces 13,500 chars and reports truncation
- [ ] Service worker terminated to "inactive", then an alarm fires and the
      feature still works — **verified with DevTools closed**
- [ ] With the key cleared, capture and handoff still function
- [ ] All ten `verify.mjs` checks implemented and each proven to fail on a
      deliberately broken fixture
- [ ] Zero runtime dependencies in `@cbc/core`'s `package.json`
- [ ] Public surfaces carry JSDoc types
