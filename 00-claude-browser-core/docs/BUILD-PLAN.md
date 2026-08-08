# Build Plan — `@cbc/core`

Derived from `docs/TECH-SPEC.md` and `docs/CC-HANDOFF.md`, against the tree as it
stands on 2026-08-04. This document supersedes the four-phase ordering in
CC-HANDOFF §Phasing; the reasons for each departure are stated inline.

---

## Status: stages 0–6 complete

All 32 stubbed module bodies are implemented. 96 unit tests, 95 passing, 1 todo,
0 failing. Both verifiers pass, and all fourteen `verify.mjs` checks are proven
to reject a deliberately broken fixture.

| Stage | | Notes |
|---|---|---|
| 0 · git + PF-1 | partial | Repo under version control. **PF-1 still unsettled** — encoded as `WEB_ACCEPTS_Q` |
| 1 · substrate | done | `config`, `offscreen` host + document, `db` |
| 2 · capture | done | `extract`, `markdown`, `anchor`; Chromium-verified |
| 3 · trust | done | `vault`, `ledger`, `gate` |
| 4 · routing | done | `deeplink`, `local`, `cloud`, `route()` |
| 5 · shell | done | `panel/shell.js` |
| 6 · harden | partial | Verifier proven; **worker lifecycle still unverified** |

Two things remain, and neither is more code:

1. **Service-worker lifecycle, DevTools closed** (TECH-SPEC §11). Terminate the
   worker to "inactive", fire an alarm, confirm the feature still works. Open
   DevTools pins the worker alive and hides every violation of iron rules 1–3,
   so this cannot be checked casually. Extending `loadtest.mjs` would turn it
   into a machine check, as was already done for the first two DoD items.
2. **PF-1.** Two minutes in a browser. Gates nothing else now that the answer is
   a single flag.

### Departures from the spec, and why

Three places the implementation does not match TECH-SPEC as written. Each is
commented at the site; collected here so they are findable.

- **The TextPositionSelector is not its own resolution step** (§3). Implemented
  literally it cannot do useful work — either the offsets hold the quote, in
  which case step 1 already found it, or they do not, in which case returning
  them returns the wrong span. A first draft accepted "close enough" at the
  offsets and returned a range clipped mid-word. The offsets now break ties
  between duplicate occurrences and seed the fuzzy window.
- **Fuzzy matching is windowed before it is global** (§3). A full scan is
  quadratic: 640ms over 400KB. §3 asks for a sliding window, and the recorded
  offsets are where to slide it.
- **`vault.set()` takes an injected validator** (§6). §6 has the vault ping the
  API; check 6 permits exactly one file in the package to call
  `api.anthropic.com`. The verifier caught the collision and validation moved to
  `cloud.validateKey()`.

---

---

## Where the package actually is

Phase 1 of CC-HANDOFF is **done**, and further than the READMEs admit. The
workspace, the manifest contract, the public surface, the message envelope, and
the entire tooling chain are real and passing:

| Built | Evidence |
|---|---|
| Workspace + root scripts | `package.json` — `build`, `verify`, `verify:mv3`, `loadtest`, `check` |
| `manifest.base.json` | Correct five-permission set, no `host_permissions` |
| `src/index.js` | Full public surface, 13 exports, matches TECH-SPEC §1 |
| `src/msg.js` | **Fully implemented** — envelope + `createListener()`, correct sync/`return true` shape |
| `route/resolveTier()` | **Fully implemented** — the first-match-wins ladder from §4 |
| `route/local.js` `localAvailable()` | **Fully implemented** — call-time feature detect |
| `tools/build.mjs` | 9.2 KB, esbuild driver + manifest rewrite |
| `tools/verify.mjs` + `verify-mv3.mjs` | 12 KB + 18 KB, two-layer conformance |
| `tools/loadtest.mjs` | Launches Chromium against every `dist/`, asserts no Errors badge |

That is why the first two boxes in TECH-SPEC §11 are already ticked. The
skeleton is not a sketch — it is a working harness with the runtime removed.

**What remains is 32 `not implemented` throws across 15 files.** Every one of
them is a leaf: the contracts, the types, and the call sites are settled. This is
a fill-in-the-bodies job, not a design job.

```
consent/ledger.js        5      keys/vault.js            4
consent/gate.js          3      store/db.js              3
store/config.js          3      offscreen/document.js    3
capture/anchor.js        2      deeplink/claude-link.js  2
capture/extract.js       1      capture/markdown.js      1
route/router.js          1      route/local.js           1
route/cloud.js           1      offscreen/host.js        1
panel/shell.js           1
```

---

## Stage 0 — Two things before any implementation code

**0.1 · Put the repo under version control.** There is no `.git` directory
anywhere in the tree. 273 files of specification work — 29 PRDs, 29 tech specs,
29 handoffs, and a two-layer conformance toolchain — exist in exactly one place
with no history and no undo. This is the single largest risk in the project and
it is ten seconds of work.

```bash
git init && git add -A && git commit -m "Skeleton: 29 specs, tooling, stubbed core"
```

Commit the skeleton *before* the first implementation lands, so the diff that
fills in each module is legible on its own.

**0.2 · Settle PF-1.** `OPEN-QUESTIONS.md` marks it a live blocker; it takes two
minutes and it decides the shape of `deeplink/claude-link.js`, which Stage 4
builds. Load `https://claude.ai/new?q=hello` in a profile without Claude Desktop.
Pre-filled composer means the web fallback is a real one-click path and
`openInClaude()` should prefer it over the clipboard; empty composer means the
current spec stands and no code changes. Either way, record the answer in
`OPEN-QUESTIONS.md` first, then the specs that cite it.

PF-2 needs no action here — it self-settles on the first successful service-worker
call in Stage 4.

---

## Stage 1 — Substrate

`store/config.js` · `offscreen/host.js` · `offscreen/document.js` · `store/db.js`

**This moves up from CC-HANDOFF phase 4, and that reordering is the main
correction this plan makes.** The existing phasing builds capture in phase 2 and
storage in phase 4, but `markdown.js` is offscreen-only by spec (§3 — it needs
`DOMParser`), `db.js` is offscreen-hosted (§8), and `ledger.js` writes through
storage. Building capture before the offscreen document exists means writing
`markdown.js` with nowhere to run it, and building the ledger before `config.js`
means either duplicating the storage wrapper or reaching past it.

Order within the stage: `config.js` first (it depends on nothing), then the
offscreen document and its host, then `db.js` inside it.

Ship criteria: `ensureOffscreen()` creates exactly one document, is idempotent
under concurrent calls, and a round-trip message to it returns. `config.get/set`
survives a service-worker restart.

---

## Stage 2 — Capture

`capture/extract.js` → `capture/markdown.js` → `capture/anchor.js`

Sequenced in that order because `markdown.js` needs Stage 1's offscreen document
and `extract.js`'s block output, and `anchor.js` needs blocks to anchor.

**`anchor.js` gets its own slot and the stage's largest budget.** TECH-SPEC §3
calls it "the hardest correct thing in this package," it is the provenance
guarantee three downstream apps (02, 27, 46) are built on, and — unlike every
other module here — it is **pure logic with no Chrome API surface**. That makes
it the one piece of this package that can be unit-tested properly, and there are
currently **zero tests in the repository**.

CC-HANDOFF specifies `node:test` for pure logic. Stage 2 is where that stops
being a stated intention:

- `createAnchor()` / `resolveAnchor()` against fixture HTML strings
- The four-step cascade, each step forced independently: exact hit;
  position-validated after surrounding text shifts; fuzzy at the 0.8 Levenshtein
  boundary (assert both sides of it); and `null` on deletion
- `resolveTier()` across all four ladder branches — already implemented, still
  untested, and it is the economic engine of the portfolio

Ship criteria: TECH-SPEC §11 boxes 3 and 4 — well-formed `PageCapture` on a news
article, a GitHub repo page, a Google Doc, a PDF tab, and a heavy SPA; anchors
surviving reload and paragraph edit, returning `null` on deletion. Restricted
pages return a typed `CaptureError('restricted_page')` rather than throwing.

---

## Stage 3 — Trust

`keys/vault.js` · `consent/ledger.js` · `consent/gate.js`

Before routing, because `verify.mjs` check 10 fails any `cloud.js` fetch not
preceded by a `ledger.record()` in the same function — the ledger is a hard build
dependency of the cloud tier, not a companion to it.

The invariants to hold, all from §5 and §6:

- `record()` is awaited **before** `fetch`, and stores `sha256(payload)` only
- Uncommitted entries older than 60s sweep to `'aborted'` — via `chrome.alarms`,
  never a timer
- The ring buffer holds at 2,000 entries under sustained append
- `vault.get()` throws outside a service-worker context
- `gate` stores the policy version alongside the grant and re-prompts on change

Ship criteria: `vault.get()` throws from panel and options contexts. A cloud call
aborted mid-flight leaves a swept `'aborted'` entry.

---

## Stage 4 — Routing

`deeplink/claude-link.js` → `route/local.js` → `route/cloud.js` → `route/router.js`

**Deep link first, ahead of local and cloud.** CC-HANDOFF groups all four
together, but handoff is the floor tier — CC-HANDOFF's own architecture section
says every code path must terminate in something useful with no key, no local
model, and no host permission. That property is only demonstrable once handoff
works, and handoff is the one tier with no external dependency at all: no API
key, no Gemini Nano availability, no network. Building it first means every
subsequent tier is an upgrade over something that already works, and a failure in
the local or cloud path degrades visibly rather than dead-ending.

Its shape is decided by Stage 0.2. Enforce 13,500 chars on `q` and return
`{truncated, dropped}` — never clip silently.

Then `local.js` (sessions cached in the offscreen document, keyed by task type —
never in a service-worker global), then `cloud.js` (`cache_control: ephemeral` on
the system block, `claude-haiku-4-5` default, Sonnet only at `quality: 'final'`,
`AbortSignal` on every call, `retry-after` honored without a loop), then wire
`route()` over the already-working `resolveTier()`.

Ship criteria: TECH-SPEC §11 boxes 5, 6, and 8. Router picks `local` for a triage
profile with no key, `cloud` with key and consent, `handoff` with neither. Every
cloud call has a ledger entry. With the key cleared, capture and handoff still
work. PF-2 closes here.

---

## Stage 5 — Shell

`panel/shell.js`

Last, because it is the thinnest remaining stub and it consumes everything above.
`tokens.css` already exists. Open only on a user gesture (Chrome 116+).

---

## Stage 6 — Harden

The two DoD items no amount of implementation produces on its own:

**Prove the verifier.** CC-HANDOFF requires each `verify.mjs` check to be *proven
to fail on a deliberately broken fixture*. A conformance checker that has never
been observed failing is an assumption, and checks 6, 7 and 10 are the ones
carrying the portfolio's trust claims. Build the broken-fixture set and assert
each check rejects it.

While there: the check counts disagree across the tree — TECH-SPEC §10 documents
ten checks, the root README says fourteen, and `conformance.json` describes
`verify-mv3.mjs` as a separate platform-rules layer beneath `verify.mjs`. Two
verifiers with two numbering schemes is fine; two numbers for the same verifier is
a documentation bug worth closing before 27 apps cite it.

**Lifecycle, DevTools closed.** Terminate the service worker to "inactive," fire
an alarm, confirm the feature still works. TECH-SPEC and CC-HANDOFF both warn
that open DevTools pins the worker alive and masks every violation of iron rules
1 through 3. `loadtest.mjs` already drives Chromium and asserts a clean Errors
badge across all 27 apps; extending it to terminate the worker and re-poke it
would convert the last manual DoD item into a machine check, matching what was
already done for the first two.

---

## Critical path

```
0.1 git init ──┐
0.2 PF-1 ──────┼─→ 1 substrate ─→ 2 capture ─→ 3 trust ─→ 4 routing ─→ 5 shell ─→ 6 harden
               │                     │                        │
               └─────────────────────┴────────────────────────┘
                     PF-1 gates deeplink shape only
```

Stage 1 gates everything. Stage 3 gates Stage 4 by way of verify check 10.
Within Stage 2, `anchor.js` is the schedule risk — it is the only module here
whose correctness is genuinely hard rather than merely detailed, and it is worth
front-loading its tests rather than discovering the fuzzy-match boundary is wrong
after three apps depend on it.

## Findings logged while planning

**Rule 1 of the tier ladder does not check local availability.** In
`route/router.js`, rule 2 guards on `caps.localAvailable` before returning
`'local'`; rule 1 does not. A `quality: 'triage'` task on a device without Gemini
Nano therefore resolves to a tier that cannot run, instead of degrading to
handoff. That contradicts CC-HANDOFF's standing rule — "handoff is the floor
tier; every code path must terminate in something useful even with no API key, no
local model, and no host permission."

The fix is one clause. It is pinned in `test/router.test.js` as a `todo` test
that goes green when the clause lands, next to a passing test that documents
today's behavior so the change shows up as a visible diff. Land it in Stage 4
when `route()` is wired.

**`npm run check` deliberately does not run the tests yet.** The existing gate is
green and useful; folding a red TDD suite into it would take that away. Adding
`npm test` to `check` is Stage 2's exit criterion, once `anchor.js` is
implemented and its 13 tests pass.

## What this unblocks

`00-claude-browser-core` is item 1 in the root README's build order and the
substrate for all 28 apps. Nothing downstream can be more than a skeleton until
Stage 4 closes, at which point the first five apps — 01, 18, 33, 24, 03 — become
buildable. Those five are deliberately disjoint across the substrate (handoff
tier, local tier, cloud tier, consent gate, waiver mechanism, capture,
anchoring), so they are also the real integration test of everything above.
