# PRD — `@cbc/core` (Claude Browser Core)

**Project 00 · Shared foundation · Not a shippable product**

---

## 1. Problem

Twenty-eight browser extensions are planned. Roughly twenty of them need the same
five capabilities, and each one is individually easy to get wrong in a way that
kills the product months later:

| Capability | The way it goes wrong |
|---|---|
| Extract page content | Naive `innerText` produces nav chrome, cookie banners, and ad copy. Every app reinvents a worse Readability. |
| Decide which model to use | Ship everything to Claude and the unit economics die. Ship nothing to Claude and the product is a Chrome feature. |
| Get content to Claude | The obvious path — automating claude.ai's UI — is explicitly banned by Anthropic's terms and actively enforced. Apps that reach for it get killed. |
| Prove what left the machine | Post-hoc auditing is impossible. Either every transmission goes through one chokepoint from day one, or the trust claim is a lie. |
| Survive the service worker | Globals, `setTimeout`, and nested listeners all work in testing and silently fail in production after 30 seconds of idle. |

Building each of these 20 times produces 20 different bugs and 20 different
permission footprints. Building them once produces one thing to get right and one
thing to audit.

## 2. Who this is for

The developer — Tony, or Claude Code acting on his behalf — building apps 01
through 47. There is no end user. Success is measured in how little each app has
to think about the substrate.

## 3. Goals

**G1 — An app should be able to capture, route, transmit, and log in under 30
lines of its own code.** If an app is writing its own fetch to `api.anthropic.com`,
the core has failed.

**G2 — Zero install-time permission warnings across the whole portfolio.** Not as
a default that apps can override, but as a build-time assertion that fails CI.

**G3 — Every byte that leaves the machine is recorded before it leaves.** The
ledger is not a feature of project 03 (Zero-Warning); it is a property of the
substrate that project 03 happens to expose as UI.

**G4 — The cheapest capable tier wins.** Local Gemini Nano handles triage,
classification, ranking, and redaction. Claude handles reasoning. The app declares
intent; the router decides.

**G5 — Every app works with no Anthropic API key configured.** Degraded, but
functional, via local models and deep-link handoff. This is a Web Store review
requirement, not a nicety.

## 4. Non-goals

- **Not a runtime.** No shared background page, no cross-extension messaging, no
  single "Claude for Chrome" umbrella app. Each app is independently installable
  and independently reviewable.
- **Not a UI framework.** `panel/` provides a shell and tokens. Apps own their
  interface.
- **Not an abstraction over Chrome.** Apps call `chrome.*` directly. The core
  wraps only the things that are genuinely shared or genuinely dangerous.
- **No agentic actuation.** The core will not click, fill, or navigate. That is a
  deliberate product boundary — it sidesteps the entire prompt-injection class and
  it is the differentiator against Anthropic's own extension. An app that needs
  actuation must justify it and build it itself.

## 5. The four sanctioned routes to Claude

Research verified exactly four legitimate paths. The core implements three of
them and refuses the banned one.

| Route | Status | Where it lives |
|---|---|---|
| **BYOK Messages API** from the service worker with `host_permissions` on `api.anthropic.com` | ✅ Implemented | `route/cloud.js` |
| **`claude://` deep links** — `claude.ai/new?q=`, `cowork/new?q=&folder=&file=`. `q` truncates at ~14,000 characters | ✅ Implemented | `deeplink/` |
| **Remote MCP server** registered as a claude.ai custom connector | ⬜ Out of scope for core; app-level (see 24, 27, 30) | — |
| **Native messaging** to local Claude Code | ⬜ Out of scope for core; app-level (see 01 optional tier) | — |
| **Injecting into the claude.ai web UI** | 🚫 **Refused.** Anthropic's consumer terms bar automated access; third parties may not offer claude.ai login or route Free/Pro/Max credentials. Enforcement is real and recent. | Blocked by `tools/verify.mjs` |

The verifier greps for `claude.ai` in any content-script match pattern and fails
the build. This is deliberate: it should be hard to do the wrong thing by accident
at 2am.

## 6. The routing policy

Apps do not choose a model. They declare a `TaskProfile` and the router decides.

| Field | Values | Effect |
|---|---|---|
| `sensitivity` | `low` \| `high` | `high` forbids the cloud tier entirely unless the user has granted per-task consent |
| `size` | token estimate | Over the local model's window → cloud or chunked-local |
| `quality` | `triage` \| `draft` \| `final` | `triage` is local-only. `final` prefers Claude |
| `budget` | `free` \| `metered` | `free` never spends an API call |

Resolution order, first match wins:

1. `quality: triage` **or** `budget: free` → **local**
2. `sensitivity: high` and no explicit per-task consent → **local**, or **handoff** if local can't do it
3. Cloud tier available (key present, host permission granted, consent recorded) → **cloud**
4. Otherwise → **handoff** (deep link, zero inference, zero cost, zero risk)

The handoff tier is the floor. It is always available and it is why G5 holds.

## 7. Success criteria

- **C1** An app implementing "select text → get a Claude answer in the side panel"
  is under 30 lines on top of the core.
- **C2** `pnpm verify` fails on: a permission outside the allowlist, `setTimeout`
  in a service worker, a `chrome.storage.sync` write over 8KB, a fetch to
  `api.anthropic.com` outside `src/sw/`, or any content-script match on claude.ai.
- **C3** Every app loads unpacked at `chrome://extensions` with no red Errors
  badge and no permission dialog.
- **C4** With the API key cleared, every app still does something useful.
- **C5** The ledger export for a session accounts for every outbound byte, and a
  test that transmits without recording throws.

## 8. Risks

| Risk | Impact | Mitigation |
|---|---|---|
| Chrome's built-in AI APIs change shape or availability | Router's local tier breaks | Feature-detect at call time, never at load. Cache capability per session. Fall through to cloud/handoff on any failure |
| `https://claude.ai/new?q=` may not accept `q` on web | Handoff degrades on machines without Claude Desktop | Probe once, cache the result, fall back to opening claude.ai with the payload on the clipboard and an explicit "paste it" instruction |
| BYOK key storage is unencrypted `storage.local` | Key theft by another compromised extension | Documented honestly in the options UI. Never `storage.sync`. Never in a content script. Offer the handoff tier as the no-key alternative |
| Anthropic re-enables Agent SDK credit pools | Any app that assumed subsidized subscription inference breaks | The core never touches subscription auth. BYOK or handoff only. This risk is designed out |
| A single core bug ships to 28 apps at once | Portfolio-wide breakage | Apps pin a core version and bundle it. No shared runtime means no simultaneous failure |
| Over-abstraction — the core becomes the product | Velocity death | Non-goal 3. If an app needs something once, it builds it. Two apps needing it is the promotion threshold |

## 9. Open questions

1. **Does `https://claude.ai/new?q=` work today?** 🔴 **Pre-flight blocker — see
   [`OPEN-QUESTIONS.md#pf-1`](../../OPEN-QUESTIONS.md).** It broke around October
   2025 and the bug was closed "not planned." Two minutes in a browser settles it.
   Currently assumed **dead on the web URL, working via `claude://`**; the specs
   are written to that assumption, so a pass is upside and a fail costs nothing.
2. **Is `anthropic-dangerous-direct-browser-access` still required?** Moot if all
   calls originate in the service worker with host permissions, which is the
   design — but worth confirming during the first cloud-tier build.
3. **WASM embeddings in the offscreen document** — needed by apps 07, 36, 45. Model
   choice and bundle-size budget deferred until app 36.
