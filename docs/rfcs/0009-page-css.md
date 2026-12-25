# RFC 0009: Each page loads only its own CSS

- Start date: 2026-12-10
- Author(s): axxra
- Status: implemented (2026-12-16), opt-in (`css.split`). Asked for by the maintainer: "don't load what a page does not use"
- Tracking issue: —

> **Amended 2026-12-16 (maintainer's decision):** per-page CSS is **opt-in**, not the default: "do it proper as opt
> in options either all built to one css or each page only its own css". `css.split` defaults to `false` (one
> stylesheet, as before); `true` turns on what this RFC describes. Nothing in it is fixed where it can be an option:
> the share threshold is `css.shared` (default `0.5`), the ordering warning can be turned off (`css.warnConflicts`),
> and the router's wait is bounded by `navigation.cssTimeout` (default 3000 ms). The manifest keeps `css` as the
> sheet every page links and adds `routeCss` (route pattern → its own sheet and fonts) instead of reshaping `css`.
> The sections below are updated to match.

## Summary

Today the build joins `src/app.css` and every CSS file any component imports into one stylesheet, and every page
links it. With this change the build knows which routes import which CSS (through layouts, pages and components,
transitively) and writes a **shared** stylesheet plus one **per route**. A page links the shared sheet and its own.
The client router loads the next page's stylesheet before it swaps, so a navigation never shows unstyled content.
Both runtimes emit the same links. It is opt-in: `css: { split: true }`; the default (`false`) keeps one stylesheet.

## Motivation

Measured on prismora.design (a real Fyrqo site): its stylesheet is 130 KB, and the home page uses 14% of it. Every
page pays for every other page's styles: more bytes, and a render-blocking request that grows with the site. JS is
already split per island, and server-only code never reaches the browser; CSS is the one asset that is not.

## Design

### What goes where

- The SSR build already sees every CSS import (the `onCss` hook of the compiler plugin). With Bun's `metafile` it also
  gets the import graph, so for each route the build computes the CSS reachable from its layouts and its page, in
  import order.
- **Shared** = `src/app.css` + CSS reachable from the root layout (and from `+error`, `+404`, `+loading` and their
  layouts, which can show on any page) + CSS used by more than `css.shared` of the routes (default half: a sheet
  that would be in most pages anyway is better cached once). Everything else is **per route**: the CSS of its own
  layouts below the root, its page, and its components, minus what is shared.
- Routes with identical per-route sets share one file (the file name is the hash of its contents).
- A route with no CSS of its own links only the shared sheet. The small-sheet rule stays: a sheet under
  `inlineCssLimit` with no `url()` is inlined, now per sheet.
- `extractDataUrls` and font preloads apply to every sheet as today.

### Order

Within a sheet, rules keep import order. The shared sheet comes first, then the route's sheet, so a page's own CSS
still wins over shared CSS of equal specificity, as it did when it came later in the one file. What can change: two
route-only files that both style the same selector with equal specificity, imported by different routes, no longer
sit in one global order. Each page still gets its files in its own import order, which is the order its author sees.
The build warns when two files that define the same selector reach a page in the other order than the one
stylesheet had them (rare; the fix is to import the file from a shared component, or `@scope` it). It is a warning,
never an error, and `css.warnConflicts: false` turns it off.

### Manifest and both runtimes

`ClientManifest.css` (spec `Css`) stays the sheet every page links (the shared one with `css.split`), and
`ClientManifest.routeCss` (spec `RouteCss`: `{ css: Css, fonts: string[] }`) maps a route pattern to its own sheet
and the fonts it adds to preload, generated into TS, JSON Schema and Rust as every spec type. A page's route is
`ctx.route.id`; an error page under a route links that route's sheet too. `documentStart` (TS) and `app.rs` (Rust) emit the shared sheet then the route's.
Parity tests cover a page with shared CSS only, one with its own sheet, and one inlined.

### Client navigation

`mergeHead` today appends new `<link rel="stylesheet">` elements and swaps the body at once, which would flash
unstyled content for a page with its own sheet. The router adds the next page's new stylesheets first, waits for them
(load or error, bounded by `navigation.cssTimeout`), then swaps; until the swap they are
added with `media="not all"`, so they don't restyle the page being left; stylesheets the next page does not have are removed
after the swap. Prefetch (`prefetch: 'hover'`) also preloads the next page's stylesheet.

### Dev

`fyrqo dev` gives a page the same stylesheets as the build, following `css.split` (amended 2026-12-25). It kept one
stylesheet before, so a page that misses its own looked right until it was built. The build also names such a page
(`css.missing`): it compares the classes in the prerendered HTML with the rules that page loads.

## Costs

- One more request for a page with its own CSS (shared + route); both are cacheable and the route sheet is small.
- Build time: one graph walk and up to N small CSS builds (one per distinct route set).

## Alternatives

- **Per-component sheets** (one per CSS file): the most precise, but many requests and harder ordering.
- **Critical CSS inlining** (inline the rules above the fold): needs a browser at build time; complementary.
- **Leave it to the app** (`@import` per page by hand): what Fyrqo exists to spare its users.

## Rollout

Opt-in in the next minor: `css: { split: true }`, documented in `styling.md` with the ordering note. (The RFC first
proposed it on by default; the maintainer chose opt-in on 2026-12-16.)
