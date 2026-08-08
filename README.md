# cbc-45-bookmark-necromancy

Standalone repo for one extension from the claude-browser-extensions
portfolio. This repo is self-contained: it vendors its own copy of the
shared `@cbc/core` package (`00-claude-browser-core/`) rather
than depending on the monorepo, so it clones, installs, builds, and loads on
its own.

Product docs live in [`45-bookmark-necromancy/README.md`](45-bookmark-necromancy/README.md) and [`45-bookmark-necromancy/docs/`](45-bookmark-necromancy/docs).

## Layout

- `45-bookmark-necromancy/` — the extension source (manifest, service worker, content
  scripts, UI)
- `00-claude-browser-core/` — vendored copy of `@cbc/core`, the shared
  routing/storage/consent layer. MV3 forbids remotely hosted code and Chrome
  resolves neither bare specifiers nor `node_modules` at runtime, so
  `tools/build.mjs` inlines this into the packaged extension rather than
  loading it as a dependency.
- `tools/` — build, verify, and loadtest tooling (see below)

## Commands

```
npm install
npm run build         # -> dist/45-bookmark-necromancy, a loadable unpacked extension
npm run verify         # TRUST-SPEC checks (permissions, SW discipline, no telemetry, ...)
npm run verify:mv3     # portable MV3 conformance checks, against conformance.json
npm test                # unit tests
npm run loadtest        # loads the built extension in real Chromium, checks it enables clean
npm run check            # the full pipeline above, in order
```

Load it manually via `chrome://extensions` → Developer mode → Load unpacked
→ `dist/45-bookmark-necromancy`.

## Provenance

This repo was extracted from the `claude-browser-extensions` monorepo, where
`00-claude-browser-core` is shared and edited once across ~27 extensions.
This copy is vendored (frozen at extraction time) rather than linked — core
bugfixes made upstream are not automatically reflected here and need to be
re-applied if this extension is revisited.
