# Claude Code Handoff — Bookmark Necromancy

## Context

Build a one-time excavation tool for the bookmark folder everyone has and nobody
opens: thousands of links accreted over fifteen years, mostly dead, heavily
duplicated, nested in folders called `misc` and `_temp`.

The output is **not a cleaned folder. It's a report about the user.** What's dead,
what's duplicated, and — the part people will screenshot — the *eras*: "you had a
six-month obsession with Kubernetes networking in 2019, 84 bookmarks, and you
haven't saved anything about it since March 2020." A bookmark folder is an
unintentional diary and nobody has ever read it back to them.

**This is a toy, deliberately.** One-time, delightful, shareable, no retention
model, no subscription. It's a free wedge that earns the install and produces a
genuinely surprising artifact. Do not expand it into a bookmark manager — Chrome
has one and nobody wants a second.

**Distinct from project 36.** That manages an ongoing reading list. This excavates
something that already exists and has been rotting for a decade. Different job,
different emotional register.

## Tech Stack

- Chrome Extension MV3, `minimum_chrome_version: 138`
- JavaScript, ESM, JSDoc types, no TypeScript
- `@cbc/core`: `route/` (local tier), `offscreen/`, `store/`, `panel/`
- Local inference: Chrome Prompt API (stable in extensions at 138)
- Network: `web.archive.org` only, opt-in, dead items only
- Runtime dependencies: none. No backend, no account, no telemetry.

## Project Location

```
/Users/anthonyturner/projects/claude-browser-extensions/45-bookmark-necromancy
```

## Requirements

1. Ship the manifest in `docs/TECH-SPEC.md` §1. Add the `bookmarks` waiver to
   `waivers.json`.
2. **Never call `chrome.bookmarks.create`, `move`, `update`, `remove`, or
   `removeTree`.** Add `verify.mjs` **check 14** enforcing this by grep.
3. Implement the six-stage pipeline in §2. **Stages 1–4 and 6 make zero network
   requests.**
4. URL canonicalization strips tracking params, fragments, and session ids.
5. Three-tier duplicate detection, deterministic, reporting the **span of years**.
6. Era detection per §3: weekly bucketing, change-point detection, minimum 8
   bookmarks and 3 weeks, plus the last-seen date for each era's topic.
7. Era descriptions are **factual only** — no judgment about follow-through.
8. Topic clustering local, on **titles and hosts only**.
9. Liveness per §5: resumable, 2 req/s per origin, stoppable mid-run, `unknown`
   never means dead.
10. Archive recovery only on confirmed-dead items, only when enabled.
11. **Never transmit URLs or the bookmark tree.** Any cloud call sends titles only.
12. Report exports as self-contained HTML, PNG, and Markdown.
13. Cleanup plan exports as Netscape bookmark HTML or CSV, applied by the user.
14. Handle every row of the §8 failure-mode table.

## Architecture & Design Decisions

Settled. Do not revisit.

- **Never write to bookmarks.** Not once, not with confirmation, not as an opt-in.
  The permission is held only because Chrome requires it to read.
- **A bookmark tree is one of the most revealing datasets a person owns** — health,
  job hunts, legal problems, finances, politics, timestamped. Local by default,
  titles-only for any cloud call, nothing uploaded, and said in the first screen of
  the listing.
- **Eras are described factually.** The user supplies their own feelings about
  their bookmark folder; the product supplies the dates.
- **Duplicates report the span.** "Saved four times between 2017 and 2021" is the
  interesting version and it's free to compute.
- **`unknown` never means dead**, and liveness must be stoppable — 4,000 URLs takes
  a while and the user must be able to abandon it and keep the report.
- **It's a toy and should be scoped as one.** No ongoing management, no sync, no
  recurring runs.

## File Structure

```
45-bookmark-necromancy/
├── manifest.json
├── icons/{16,32,48,128}.png     # node tools/icons.mjs 45-bookmark-necromancy "#b98ad4"
└── src/
    ├── sw/{sw.js,excavate.js,eras.js,dupes.js,liveness.js}
    ├── offscreen/{offscreen.html,offscreen.js,db.js}
    ├── report/{report.html,report.js,report.css}   # full tab, screenshot-friendly
    └── options/{options.html,options.js}
```

## What NOT to Do

- Do NOT call any `chrome.bookmarks` write API. Check 14 fails the build.
- Do NOT transmit URLs, folder names, or the bookmark tree anywhere.
- Do NOT judge the user's follow-through in any string.
- Do NOT treat a network failure as a dead link.
- Do NOT exceed 2 req/s per origin or ignore `retry-after`.
- Do NOT query the archive for links that aren't confirmed dead.
- Do NOT make liveness un-stoppable or non-resumable.
- Do NOT build ongoing bookmark management, sync, or a recurring scan.
- Do NOT build recommendations or discovery.
- Do NOT add `activeTab`, `scripting`, or content scripts. This never touches a page.
- Do NOT use `setTimeout`/`setInterval` in the service worker.
- Do NOT make the `onMessage` listener `async`.
- Do NOT add runtime npm dependencies.

## Phasing

1. **Read + normalize + dupes** — tree read, canonicalization, three-tier duplicate
   detection with spans, `verify.mjs` check 14. *Verify:* no write API referenced
   anywhere; duplicates saved years apart are matched.
2. **Eras** — weekly bucketing, change-point detection, last-seen dates, local topic
   naming. *Verify:* a real era detected with accurate range; descriptions factual.
3. **Liveness + archive** — resumable rate-limited checking, stop button, opt-in
   archive recovery. *Verify:* stopping mid-run keeps the report; `unknown` never
   dead.
4. **Report + export** — screenshot-friendly report, HTML/PNG/Markdown export,
   cleanup plan as an importable file. *Verify:* full analysis with no network and
   no API key.

## Deliverable Checklist

- [ ] Loads unpacked with exactly one warning: "Read and change your bookmarks"
- [ ] `pnpm verify 45` passes, including new check 14
- [ ] No bookmarks write API referenced anywhere in source
- [ ] 4,000 bookmarks process in under 60s excluding liveness
- [ ] Stages 1–4 and 6 make zero network requests
- [ ] Duplicates report the span of years
- [ ] A real era detected with accurate range and last-seen date
- [ ] No string judges the user's follow-through
- [ ] Liveness resumable, rate-limited, stoppable; `unknown` never dead
- [ ] Archive recovery dead-only and opt-in
- [ ] No URL or tree ever transmitted; cloud sends titles only
- [ ] Cleanup plan exports as a file the user imports
- [ ] Report exports as self-contained HTML, PNG, Markdown
- [ ] Full analysis works offline with no API key
- [ ] Zero runtime dependencies
