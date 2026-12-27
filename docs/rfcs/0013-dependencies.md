# RFC 0013: Dependencies, few and reviewed

- Start date: 2026-12-10
- Author(s): axxra
- Status: accepted (decided by the maintainer); amended for 0.8.0: no peers, small code ported, tools installed
  by the app
- Tracking issue: —

## Summary

Every package an app installs with `fyrqo` is code it runs at build time, and part of its supply chain. `fyrqo` keeps
its dependencies to a reviewed list, with a small budget for what they pull in. Since 0.8 that list is one package,
`oxc-parser`. Fyrqo does not proxy or wrap other tools: the packages of an external tool or an optional feature
(image codecs, resvg, satori, Wrangler, Tauri's API) are not in `fyrqo`'s package.json at all, not even as optional
peers. The apps that use the feature install them; the docs give the exact command, and a build that needs one that
is missing fails with that command. A small library Fyrqo uses only a little of is ported as its own tested code.

## Motivation

`fyrqo` 0.6 installs 122 packages. 109 of them come from one dependency, `satori`, which draws link preview images
(`og`, RFC 0008). It pins old releases of small modules, several with a single maintainer and some with a platform
replacement (`base64-js`, `pako`, `unicode-trie`, `linebreak`, `fflate`, `harfbuzzjs`, …). Most apps never turn on
`og`, yet every app installs and audits all of it.

The other required packages are few and close to their source: `oxc-parser` (the compiler's parser),
`magic-string` (source edits with maps), the Squoosh codecs (`@jsquash/*`, image sizes) and `@resvg/resvg-wasm`
(icons). Each one brings at most one package with it.

### Amendment (0.8.0)

0.7 made `og`'s packages and the platform tools optional `peerDependencies`. That was not enough:

- **Scanners count optional peers as dependencies.** Socket and others list a package's peers in its dependency
  count and alerts, whether or not an install ever gets them. `fyrqo` looked like it depended on Wrangler and satori.
- **Fyrqo does not proxy other tools.** A peer range in `fyrqo` decides which Wrangler or satori an app may use, and
  `fyrqo add og` installed the ranges `fyrqo` declared. The tool's own releases are the app's business.
- **Most apps don't draw images.** The codecs (six packages) and resvg were required, for `<Image>` and app icons
  that many apps never use.
- **`magic-string` was used a little.** Seven operations, without the source maps it exists for.

So 0.8 lists no peers, moves the codecs and resvg out, and ports `magic-string`'s operations to
`compiler/edits.ts` (same semantics; the compiled output is unchanged byte for byte).

## Design

### The list

`fyrqo`'s `dependencies` are written down, each with its reason, in `scripts/deps.test.ts`. Today the list is
`oxc-parser`. The test fails when:

- a dependency is added or removed without changing the list (a review sees the reason in the diff);
- the packages they pull in, counted from `bun.lock` (platform binaries counted once), exceed a budget: **3** today
  (`oxc-parser`, its types and its native build);
- `fyrqo` has `peerDependencies` or `optionalDependencies`, or lists a package of a feature.

Each is asked for with one exact version, the one the tests ran with, so an install never gets a version that no test
has seen. It is also the newest: Dependabot looks every day, and `scripts/newest-deps.ts` stops the next release when a
newer version has been out for three days.

`devDependencies` are not part of an app's install and are not limited, but `bun audit` runs on them in CI and OSV
findings are fixed or recorded in `osv-scanner.toml` with a reason and an expiry.

### Packages of features and tools

The packages a feature needs are the app's own dev dependencies. Fyrqo lists them in one place
(`src/config/packages.ts`), finds them from the app's root when the feature runs, and never declares them. When one
is missing, the feature fails with the command that installs it and the docs section that shows it, never with a
bare module error. `fyrqo add <feature>` runs the same command, with package names only: no versions, so the app's
package manager picks them and its lockfile keeps them.

| Feature | Packages | Without them |
| --- | --- | --- |
| `<Image>` | `@jsquash/avif`, `@jsquash/jpeg`, `@jsquash/oxipng`, `@jsquash/png`, `@jsquash/resize`, `@jsquash/webp` | a build importing a JPEG, PNG, WebP or AVIF fails |
| App icons from an SVG | `@resvg/resvg-wasm` | a build with an SVG `icon` fails |
| Link preview images (`og`) | `satori`, `@resvg/resvg-wasm`, `@fontsource/inter` | a build with `og` fails |
| Cloudflare adapter | `wrangler`, `@cloudflare/workers-types` | the build works; `fyrqo sync` and `fyrqo dev` say what to install |
| Tauri client (`fyrqo/tauri/client`) | `@tauri-apps/api` | a build importing it fails |

`fyrqo/tauri/client` imports `@tauri-apps/api` statically, as client code must; Fyrqo's bundler resolves that import
from the app, so it works whatever layout the package manager uses.

### Choosing a dependency

In order of preference: a web platform API (`CompressionStream`, `atob`/`btoa`, `Intl`, `URLPattern`), Bun's or the
runtime's own API (CLI code only), a few lines in Fyrqo, then a package. A package needs a reason, its transitive size
and its maintainers checked, and no install scripts. `core`, `dom` and `server` keep having no runtime dependencies.

### Type checking

Fyrqo checks its types with TypeScript 7 (the native compiler). `tsrs`, Oxc's Rust port of the TypeScript 7 checker,
is watched: it is a release candidate today. When it is stable and agrees with `tsc` on this repository, it can
replace `tsc` in `bun run typecheck`.

## Drawbacks

An app that uses one of these features runs one more command. The error names it, and the default starter uses none
of them (the Cloudflare starter lists Wrangler and the Workers types itself). Fyrqo no longer says which versions of
those tools it was tested with; its docs and CI use their latest releases.

## Alternatives

- **Replace satori with Fyrqo's own layout.** The built-in card is fixed, but `src/og.tsx` lets an app draw any card
  with flexbox and text wrapping, which is what satori implements. Not worth owning.
- **Keep everything required.** Simple, but every app carries the tree.
- **Optional peers** (0.7). An install skips them, but scanners count them, and the ranges tie the app's tools to
  Fyrqo's releases.

## Adoption

`fyrqo` 0.7.0, with RFC 0010: `satori` and `@fontsource/inter` move to optional peers, `fyrqo add og` installs them,
`fyrqo migrate one-package` adds them where `og` is configured, and the guide's `og` section says so.

`fyrqo` 0.8.0: no peers; the codecs and resvg leave `dependencies`; `magic-string` is ported. Every feature page of
the guide starts with its install command, the CLI page lists them all, and `fyrqo add images | icons | og |
cloudflare | tauri` runs them. Upgrading needs no migration: a build that needs a missing package names the command.
