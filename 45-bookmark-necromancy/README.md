# 45 · Bookmark Necromancy

> You have four thousand dead bookmarks. Let's find out what you were trying to
> learn in 2019.

**Status:** skeleton. **Low build.** A deliberate toy.

## What it produces

Not a cleaned folder — **a report about you.**

> 4,214 bookmarks, 2009 to last Tuesday · 1,847 dead, 1,203 recoverable ·
> 612 duplicates, one saved 4× between 2017 and 2021 ·
> **you had a six-month obsession with Kubernetes networking in 2019, 84 bookmarks,
> and haven't saved anything about it since March 2020** ·
> oldest survivor: a 2009 jQuery plugin page, still loading · 31 still useful

The era detection is deterministic — arithmetic over timestamps — and it reads as
insight. A bookmark folder is an unintentional diary and nobody has ever read it
back to them.

## It never writes

`bookmarks` is a read-**and-change** permission with no read-only variant, so the
warning is unavoidable. But no write API is ever called — enforced by
`verify.mjs` **check 14**, and stated in the listing. Any cleanup is a file you
import yourself.

## The privacy problem, stated plainly

A bookmark tree is one of the most revealing datasets a person owns: health
searches, job hunts, legal problems, finances, politics, all timestamped in one
file. Analysis is local. Any cloud call sends **titles only** — never URLs, never
folder names, never the tree. Nothing is uploaded.

## Tone rule

Eras are described **factually**. No "you never finished", no "abandoned", no
commentary on follow-through. The user supplies their own feelings about their
bookmark folder; the product supplies the dates.

## Docs

| | |
|---|---|
| [`docs/PRD.md`](docs/PRD.md) | The report, why it's separate from 36, the permission cost, privacy |
| [`docs/TECH-SPEC.md`](docs/TECH-SPEC.md) | Six-stage pipeline, era detection, duplicates, never-write enforcement |
| [`docs/CC-HANDOFF.md`](docs/CC-HANDOFF.md) | Paste-ready Claude Code build brief |
