# RFC 0002: App icons and PWA from the config

- Start date: 2026-12-09
- Author(s): axxra
- Status: accepted
- Tracking issue: —

## Summary

Two options in `fyrqo.config.ts`:

- `icon`: one source image (SVG, or a PNG of at least 512×512). The build makes `favicon.ico`, the Apple touch icon,
  the manifest icons (plain and maskable) and Tauri's desktop and mobile icons from it, and links them from every page.
- `pwa`: a web app manifest from the config, and (by default) a service worker that keeps the app working offline.

Both are static files written at build time, with their tags added to the app's `head`, so they work for every
rendering mode, on every host and on both runtimes without runtime code.

## Motivation

- Every app needs the same icon set, in sizes and formats that are easy to get wrong (an opaque Apple touch icon, a
  padded maskable icon, PNGs inside `.ico` and `.icns`). Apps today draw them by hand or with a separate tool, and
  Tauri apps start with a placeholder and a separate `tauri icon` step.
- An installable, offline-capable app needs a manifest and a service worker that agree with the build: the worker
  must know the hashed file names of each build and drop the previous build's cache. Only the build knows those.
- `@fyrqo/target-pwa` was a placeholder for this. A PWA is not a deployment target (any host serves it), so it
  becomes an option instead, and the placeholder package is removed.

## Design

### `icon`

`string | { src, background?, maskablePadding?, appleTouchPadding? }`. Sizes, paths, padding and background
defaults live in `@fyrqo/config/defaults` (`FAVICON_SIZES`, `PWA_ICON_SIZES`, `APPLE_TOUCH_ICON_SIZE`,
`ICONS_PREFIX`, `MASKABLE_PADDING`, `ICON_BACKGROUND`, `TAURI_*_SIZES`…).

- SVG sources are drawn at each size by resvg (`@resvg/resvg-wasm`, a build-time dependency of the CLI only; nothing
  reaches the browser or the server bundles). PNG sources are decoded and reduced by area averaging, weighting color
  by alpha, in plain TypeScript (`packages/cli/src/image.ts`), which also writes PNG, `.ico` and `.icns`.
- Generated sets are cached by a hash of the source and settings in `.fyrqo/cache/icons`, so dev rebuilds stay fast.
- Tags are added to `head` unless the app's own `head` already has that kind of tag; files in `public/` replace the
  generated ones (they are copied after).
- Tauri: `fyrqo tauri init` and every build with the Tauri target write `src-tauri/icons` (the set Tauri's own
  `tauri icon` writes) and replace the icons of the Android and iOS projects at the sizes those projects list.
  A `tauri.conf.json` that lists only the init placeholder gets the full list.

### `pwa`

`boolean | { name?, shortName?, description?, themeColor?, backgroundColor?, display?, startUrl?, scope?, id?,
manifest?, offline?, manifestPath?, serviceWorker? }`. `manifest` passes any other member through as written.

- `manifest.webmanifest` gets the `icon` set unless `manifest.icons` is given.
- `offline` (default `true`) writes `sw.js`:
  - install: precache every build file under the assets prefix, the `precache` pages (default: the start URL) and
    the `fallback` page; `skipWaiting`.
  - activate: delete the caches with the Fyrqo prefix that are not this build's; `clients.claim`.
  - fetch: same-origin `GET` only. Build files cache-first; pages (navigations and router fetches) network-first,
    keeping a copy, then the cached copy or the fallback offline.
  - The cache name is a hash of the precache list, so each build has its own.
- One inline script registers the worker on `load`. It is part of `head`, so the CSP hashes it like the other inline
  scripts (RFC 0001).
- Dev writes the manifest but no worker.

### Both runtimes

Nothing new at request time: the files are in the client dir, served by `@fyrqo/serve`, `fyrqo-server` or the host,
and the tags are in `options.json` `head`, which the TS and Rust renderers both emit.

## Alternatives

- **A Vite-style plugin or a separate package** (`@fyrqo/target-pwa`): a target is a deployment, and every target
  can be a PWA. An option keeps it one line, and the build already knows the file names.
- **Precache everything, including pages**: stale pages after a deploy. Network-first for pages keeps them current
  and still opens offline.
- **sharp or native image libraries**: native binaries per platform. resvg in Wasm and a small PNG codec cover icons
  without them.

## Unresolved questions

- Screenshots and shortcut icons could also be generated from sources; for now they are passed through `manifest`.
- Web push and background sync are out of scope.
