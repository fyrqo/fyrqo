# RFC 0041: Select public assets and reuse prebuilt social images

- Start date: 2026-12-22
- Status: implemented (2026-12-22; accepted by the maintainer on 2026-12-22)

## Motivation

Named apps sharing a source tree can have different public files. A prebuilt preview should
survive a clean build when the app wants the framework to complete its social metadata.

## Design

1. Accept `publicAssets.include` and `publicAssets.exclude` as arrays of globs relative to
   `publicDir`. Missing inclusions select all files. Empty inclusions select none. Exclusions
   win. Reuse named-app inheritance and array replacement. Compile each glob once.
2. Apply the selection in dev after request decoding and file lookup, during public image
   discovery and before packaging by any adapter. With filters, only regular files are
   eligible. Keep the existing recursive copy for unfiltered projects.
3. Include sorted `{ path, bytes, included }` records under `publicAssets` in the existing
   local `--report files` output. No report walk for route-only budgets. This inventories
   the public inputs. Generated and imported assets keep their existing processing.
4. Add `og.mode: 'files'` to the shared prerender step for TypeScript and Rust. Check local
   image headers in the deployment tree and keep explicit tags. Use the first explicit
   Open Graph image, then a Twitter image, then the route's conventional PNG. Never fetch
   remote images. Fill missing tags without loading a renderer or writing image bytes.
   Fail with all affected paths, or skip affected pages with `og.missing: 'warn'`.
5. Disabled previews, `og: true` and the default rendering mode keep their behavior.
   No change to request-time rendering, route discovery or host-specific packaging.

## Verification

Build two independent static services with an inherited exclusion and disjoint file lists.
Compare their deployment trees and local reports, assert byte-identical prebuilt images
and exercise dev aliases, invalid files, external images and generated card caching.
