# Technical Spec — Bookmark Necromancy

Depends on `@cbc/core` for `route/` (local tier), `offscreen/`, `store/`, `panel/`.
Shares liveness checking with project 36 — extract into `@cbc/core` `liveness/`
when the second consumer lands.

---

## 1. Manifest

```json
{
  "manifest_version": 3,
  "name": "Bookmark Necromancy — read your bookmarks back to yourself",
  "version": "0.1.0",
  "description": "Finds what's dead, what's duplicated, and what you were trying to learn in 2019. Reads your bookmarks; never changes them. Nothing is uploaded.",
  "minimum_chrome_version": "138",
  "permissions": ["bookmarks", "storage", "unlimitedStorage", "offscreen"],
  "optional_host_permissions": ["https://web.archive.org/*", "https://api.anthropic.com/*"],
  "background": { "service_worker": "src/sw/sw.js", "type": "module" },
  "options_page": "src/options/options.html",
  "action": { "default_title": "Excavate my bookmarks" },
  "icons": { "16": "icons/16.png", "32": "icons/32.png", "48": "icons/48.png", "128": "icons/128.png" }
}
```

**One install-time warning: "Read and change your bookmarks."** Unavoidable and
waived — reading the tree is the entire product.

**The extension never writes.** Despite holding a read-and-change permission, no
write API is ever called. The listing says so, and a build check enforces it (§7).

No `activeTab`, no `scripting`, no content scripts. This extension never touches a
web page.

---

## 2. Pipeline

```
 chrome.bookmarks.getTree()          ← the whole corpus, one call
        │
        ▼
 ┌──────────────────────────────────────────────────────┐
 │ 1 · NORMALIZE        deterministic · local           │
 │   canonicalize URLs (strip utm_*, fragments,         │
 │   session ids) · flatten tree, keep folder path      │
 │   · parse dateAdded                                  │
 └──────────────────┬───────────────────────────────────┘
                    ▼
 ┌──────────────────────────────────────────────────────┐
 │ 2 · DUPLICATES       deterministic · local           │
 │   exact canonical match · near-match by normalized   │
 │   host+path · title similarity within a host         │
 └──────────────────┬───────────────────────────────────┘
                    ▼
 ┌──────────────────────────────────────────────────────┐
 │ 3 · ERAS             deterministic · local           │
 │   density over time → change-point detection         │
 │   an era is a contiguous window of elevated saving   │
 └──────────────────┬───────────────────────────────────┘
                    ▼
 ┌──────────────────────────────────────────────────────┐
 │ 4 · TOPICS           local model · titles + hosts    │
 │   cluster within eras, then name each cluster        │
 └──────────────────┬───────────────────────────────────┘
                    ▼
 ┌──────────────────────────────────────────────────────┐
 │ 5 · LIVENESS         network · OPT-IN · resumable    │
 │   rate-limited; archive recovery for the dead        │
 └──────────────────┬───────────────────────────────────┘
                    ▼
 ┌──────────────────────────────────────────────────────┐
 │ 6 · STILL USEFUL     local                           │
 │   live · not duplicate · topic still active in       │
 │   recent saves                                       │
 └──────────────────────────────────────────────────────┘
```

Stages 1–4 and 6 make **no network requests**. The whole report is available
offline; liveness only adds the dead/recovered counts.

---

## 3. Era detection — `sw/eras.js`

Deterministic, and the most enjoyable part of the product.

Bucket `dateAdded` by week. Run change-point detection over the resulting series —
an era is a contiguous run of weeks whose save rate is materially above the
trailing baseline, with a minimum of 8 bookmarks and 3 weeks.

Then, per era: the dominant topics (stage 4), the date range, the count, and —
the line that makes it land — **when the topic last appeared in the corpus**.

> *You had a six-month obsession with Kubernetes networking in 2019. 84 bookmarks.
> You have not saved anything about it since March 2020.*

That sentence is deterministic apart from the topic label. It's arithmetic over
timestamps, and it reads as insight.

**Tone rule:** eras are described factually. No "you never finished," no
"abandoned," no commentary on follow-through. The user supplies their own feelings
about their bookmark folder; the product supplies the dates.

---

## 4. Duplicates

Three tiers, all deterministic:

| Tier | Rule |
|---|---|
| Exact | Identical canonical URL after stripping tracking params and fragments |
| Near | Same host and normalized path, differing query strings |
| Probable | Same host, title similarity ≥ 0.9 |

Report the **span**: *"saved four times between 2017 and 2021"* is much more
interesting than *"4 duplicates,"* and it costs nothing to compute.

---

## 5. Liveness

Same contract as project 36 §4 — extract to `@cbc/core` when this lands.

Critical differences here: the corpus is larger (thousands, not hundreds) and
entirely historical, so:

- Resumable across service-worker restarts, with persisted progress
- 2 req/s per origin, batched by origin to amortize connections
- `unknown` never means dead
- The panel shows a live count and a stop button. Checking 4,000 URLs takes a
  while and the user must be able to abandon it and keep the rest of the report

Archive recovery runs only on confirmed-dead items, only when enabled.

---

## 6. The report

A full extension page, designed to be screenshotted.

```
┌──────────────────────────────────────────────────────┐
│  4,214 bookmarks · 2009 – last Tuesday               │
├──────────────────────────────────────────────────────┤
│  1,847 dead        1,203 recoverable from archives   │
│    612 duplicates  one saved 4× between 2017–2021    │
│     31 still genuinely useful                        │
├──────────────────────────────────────────────────────┤
│  ERAS                                                │
│  2019 · Mar–Sep   Kubernetes networking      84      │
│                   nothing since Mar 2020             │
│  2021 · Jan–Feb   Buying a house             46      │
│  2023 · all year  Rust                      212      │
├──────────────────────────────────────────────────────┤
│  OLDEST SURVIVOR                                     │
│  A 2009 jQuery plugin page. It still loads.          │
└──────────────────────────────────────────────────────┘
```

- Export as a self-contained HTML file, PNG, or Markdown
- **Cleanup plan** exports as Netscape bookmark HTML (dead and duplicates removed)
  or CSV. The user imports it themselves. We never write

---

## 7. Never-write enforcement

`chrome.bookmarks` write APIs — `create`, `move`, `update`, `remove`,
`removeTree` — are **never called**.

**New `verify.mjs` check 14:** fails on any reference to those methods anywhere in
an app's source. It's a one-line grep and it makes an unenforceable promise into an
enforced one.

The listing states it plainly: *"This extension can change your bookmarks —
Chrome requires that permission to read them. It never does. Any cleanup is a file
you import yourself."*

---

## 8. Failure modes

| Condition | Behavior |
|---|---|
| Bookmark tree is enormous (>20k) | Process in chunks with progress; report generates incrementally |
| No `dateAdded` on imported bookmarks | Era detection skipped for those, and the report says which and why |
| Liveness interrupted | Resume from persisted progress; partial counts labeled as partial |
| Archive unavailable | Dead stays dead. Never retried in a loop |
| Local model unavailable | Everything except topic naming works. Eras still detected, labeled by dominant host instead |
| Every bookmark is dead | Say so plainly and make the archive recovery offer prominent |
| Fewer than 50 bookmarks | "Not enough here to excavate." Offer the liveness check alone |
| User stops liveness midway | Keep everything computed; label dead-count as partial |

---

## 9. Definition of done

- [ ] Loads unpacked with **exactly one** warning: "Read and change your bookmarks"
- [ ] **Never calls a bookmarks write API** — enforced by `verify.mjs` check 14
- [ ] 4,000 bookmarks process in under 60s excluding liveness
- [ ] Stages 1–4 and 6 make zero network requests
- [ ] Duplicates report the span of years, not just a count
- [ ] A real era is detected with an accurate date range and last-seen date
- [ ] Era descriptions are factual — no judgment about follow-through
- [ ] Liveness is resumable, rate-limited, stoppable, and `unknown` never means dead
- [ ] Archive recovery runs only on confirmed-dead items, only when enabled
- [ ] No URL or bookmark tree is ever transmitted; cloud tier sends titles only
- [ ] Cleanup plan exports as a file the user imports themselves
- [ ] Report exports as self-contained HTML, PNG, and Markdown
- [ ] Full analysis works with no network and no API key
- [ ] `pnpm verify 45` passes
