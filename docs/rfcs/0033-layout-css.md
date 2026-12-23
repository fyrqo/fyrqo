# RFC 0033: Reusable layout stylesheets

- Start date: 2026-12-19
- Status: implemented (2026-12-19; accepted by the maintainer)
- Tracking: `layout-css` in [the feature tracker](tracker.json)

## Summary

Set `css.split: 'layout'` to reuse the ordered CSS introduced by nested layouts on pages with
different leaf imports. `false` keeps one stylesheet. `true` keeps [the existing page split](0009-page-css.md).
All three modes use the same routes, including pathless groups, parameter routes and services.

## Motivation

Two pages with identical styles already share a file. One extra page rule makes a different
bundle containing the entire layout. An independent stylesheet lets the browser keep the common
part when moving between those pages.

## Detailed design

1. Collect the app, root layout, loading and error boundary styles as in RFC 0009. Preserve an
   explicit `css.shared` fraction. In layout mode the implicit fraction is 1 so a popular section
   stays local. The existing page split keeps its default fraction.
2. Walk the route scanner's ordered layouts and page through the import graph. Keep only the
   first occurrence of each file. Record the end of each layout's contribution after removing
   shared files. Group by actual layout ancestry and identical ordered inputs. URL spelling is
   irrelevant.
3. Split only contiguous prefixes used across routes with differing styles. Coalesce adjacent
   layouts with the same consumers. Omit empty sheets, reuse identical ordered sets and keep a
   single sheet where splitting would provide no additional reuse. Preserve the ordered cascade
   and the existing warning for selectors whose order differs from the unified sheet.
4. Handle transitive imports, layer order, scope, media conditions, URL rewriting and legacy
   transpilation. When separate processing cannot preserve order or import ownership, use the
   ordinary combined page sheet. Each sheet follows the existing inline limit and security policy.
   Applications wanting external cacheable assets at every size can set `inlineCssLimit: 0`.
5. Extend `RouteCss` with optional ordered preceding sheets. Keep its required `css` field as
   the final sheet, and continue to read old manifests. Render shared CSS first, then the ordered
   route sequence. Deduplicate font hints under the existing per-page limit. Cover asset prefixes,
   integrity, nonces, static files, streaming and both server runtimes.
6. A navigation keeps the current page styled until the swap. Load missing links without
   activating them. Reuse only applicable sheets, reconcile them in destination order, and
   discard stale pending work on cancellation. Preserve the timeout and error behavior and
   distinguish preload hints from applied sheets.
7. Attribute each sheet to its routes in the detailed build report. The CSS budget compares
   shared bytes plus the largest sum of separately compressed route sheets. Count unique build
   outputs separately from what one page uses.

## Cost and alternatives

An additional request and a separate compression dictionary can cost more on a cold visit.
The option lets applications choose after measuring both cold and repeated visits. Independent
URL globs would duplicate the scanner's route and layout rules. Sorting CSS by popularity can
change which declaration wins. Keep the existing single development sheet and client router
when no split is requested.

## Adoption and validation

No migration is required. Test two different leaves and a layout-only page, nested and unrelated
groups, explicit sharing, inline and linked sheets, imports and fonts, failures and rapid navigation,
back and forward, strict policy, production reports and TypeScript/Rust HTML parity. Compare
computed styles and transferred assets against the existing page split.

## Unresolved questions

None for layout-based splitting. Arbitrary user-defined chunk graphs are outside this contract.
