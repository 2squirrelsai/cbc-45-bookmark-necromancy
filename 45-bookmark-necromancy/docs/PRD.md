# PRD — Bookmark Necromancy

**Project 45 · Weird · Low build**

> You have four thousand dead bookmarks. Let's find out what you were trying to
> learn in 2019.

---

## 1. Problem

Everybody has the folder. Two thousand, four thousand, sometimes more, accreted
over fifteen years across three computers and two browser migrations. Nested in
folders named `misc`, `read`, `_temp`, and `Bookmarks bar (1)`.

A large fraction of them are dead. Another large fraction are duplicates. The rest
are a genuine archaeological record of everything you have ever intended to
understand — and it is completely inaccessible, because nobody is going to click
four thousand links to find out.

Chrome's bookmark manager offers search over titles. That's it.

## 2. Why this is a different product from 36

Project 36 manages an **ongoing** reading list — things you save from now on, with
a triage that keeps the pile honest.

This is a **one-time excavation** of something that already exists and has been
rotting for a decade. Different job, different emotional register, different
product shape. 36 is a habit. This is an afternoon.

They're deliberately separate. Someone with four thousand dead bookmarks may have
no interest in a reading list, and someone starting a reading list may have no
bookmark problem.

## 3. What it produces

Not a cleaned folder. **A report about you.**

> **4,214 bookmarks, spanning 2009 to last Tuesday.**
>
> · **1,847 are dead.** 1,203 recovered from archives.
> · **612 are duplicates**, some saved four times across three years.
> · **You had a six-month obsession with Kubernetes networking in 2019.** 84
>   bookmarks. You have not saved anything about it since March 2020.
> · **Your oldest surviving bookmark** is a 2009 jQuery plugin page. It still loads.
> · **Nine things you saved repeatedly and never read.** Here they are.
> · **31 of these are still genuinely useful** and you've forgotten all of them.

The clustering-into-eras is the part people will screenshot. A bookmark folder is
an unintentional diary, and nobody has ever read it back to them.

## 4. Honest scope: this is a toy, and that's the point

One-time. Delightful. Highly shareable. Essentially zero ongoing cost, zero
retention model, no subscription.

That's fine. It's a **free wedge** that earns the install and the trust for
something else in the portfolio, and it produces a genuinely surprising artifact
about the user — which is rare and worth more than most features.

It should be built cheaply and honestly, and it should not be expanded into a
bookmark manager. Chrome has one, it's fine, and nobody wants a second.

## 5. The permission cost

`bookmarks` shows **"Read and change your bookmarks."** It is unavoidable — reading
your bookmarks is the entire product — and it is exactly the kind of warning that's
easy to justify because it names precisely what the extension does.

**Waived and documented.** And the product goes further than it needs to: it
**never writes**. Despite holding a read-and-change permission, it only reads, and
it says so in the listing. Any cleanup is an export you apply yourself.

## 6. Scope

### In
- Read the full bookmark tree, including folder structure and date-added
- Liveness check with archive recovery for dead links
- Exact and near-duplicate detection
- Temporal clustering — "eras" of interest, with date ranges
- Topic clustering within and across eras
- "Still useful" identification — dead-topic vs. still-live
- The report: shareable, exportable, screenshot-friendly
- Export a cleanup plan the user applies themselves

### Out
- **Writing to bookmarks.** Never. Not once. Not with confirmation.
- Ongoing management, sync, or a replacement bookmark manager.
- Anything recurring. This runs when asked and then it's done.
- Recommendations or discovery.
- Uploading the bookmark tree anywhere. It is an extraordinarily revealing dataset.

## 7. The privacy problem, stated plainly

**A bookmark tree is one of the most revealing datasets a person owns.** Health
searches, job hunts, legal problems, relationship trouble, finances, politics — all
of it, timestamped, in one file.

So:

- Clustering and analysis run **locally**, always
- The cloud tier is **per-era, opt-in**, and sends titles only — never URLs, never
  the full tree
- Liveness checking is the only network activity, it's opt-in, and the panel says
  plainly that it means visiting those URLs
- Nothing is uploaded. There is no server, no account, no telemetry

The store listing should say this in the first screen, because it is the first
question a thoughtful person will ask.

## 8. Requirements

1. Read the complete bookmark tree with folders and date-added
2. Liveness check, rate-limited, opt-in, with archive recovery
3. Exact-URL and near-duplicate detection, deterministic
4. Temporal clustering into eras with date ranges
5. Topic clustering, locally
6. Identify still-useful items — live, non-duplicate, in a topic still active
7. Generate a shareable report
8. Export a cleanup plan as HTML bookmarks or CSV, applied by the user
9. **Never write to the bookmark tree**
10. Never transmit URLs or the tree

## 9. Success criteria

- **C1** Install shows exactly one warning: "Read and change your bookmarks"
- **C2** A 4,000-bookmark tree processes in under 60 seconds excluding liveness
- **C3** Dead links are correctly identified; archive recovery works where captures
  exist
- **C4** Duplicates saved years apart are matched
- **C5** A real era is identified with an accurate date range
- **C6** Nothing is ever written to bookmarks — verified by assertion
- **C7** Full analysis runs with no network and no API key
- **C8** The report is worth screenshotting

## 10. Risks

| Risk | Mitigation |
|---|---|
| The bookmark tree is deeply personal | Local by default, titles-only for any cloud call, no URLs transmitted, nothing uploaded. Stated in the first screen of the listing |
| Accidental writes | The write APIs are never called. A build-time check greps for `chrome.bookmarks.remove`, `update`, `create`, `move` and fails on any of them |
| The report says something painful | Eras are described neutrally and factually. No judgments about the user's follow-through, no "you never finished" framing |
| Liveness checking 4,000 URLs looks like abuse | Rate-limited at 2/s per origin, batched, resumable, `retry-after` respected, and opt-in |
| Users expect it to clean up for them | The listing says it produces a plan you apply. Reading-only is a feature, and it's stated |
| No retention model | Correct. It's a free wedge, and it should be priced and scoped as one |
