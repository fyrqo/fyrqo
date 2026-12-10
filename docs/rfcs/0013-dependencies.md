# RFC 0013: Dependencies, few and reviewed

- Start date: 2026-12-10
- Author(s): axxra
- Status: accepted (decided by the maintainer)
- Tracking issue: —

## Summary

Every package an app installs with `fyrqo` is code it runs at build time, and part of its supply chain. `fyrqo` keeps
its required dependencies to a reviewed list of first-party-grade packages, with a small budget for what they pull in.
A feature that needs a large tree installs it only in the apps that use the feature (`fyrqo add <feature>`), as the
Cloudflare adapter already does with `wrangler`.

## Motivation

`fyrqo` 0.6 installs 122 packages. 109 of them come from one dependency, `satori`, which draws link preview images
(`og`, RFC 0008). It pins old releases of small modules, several with a single maintainer and some with a platform
replacement (`base64-js`, `pako`, `unicode-trie`, `linebreak`, `fflate`, `harfbuzzjs`, …). Most apps never turn on
`og`, yet every app installs and audits all of it.

The other required packages are few and close to their source: `oxc-parser` (the compiler's parser),
`magic-string` (source edits with maps), the Squoosh codecs (`@jsquash/*`, image sizes) and `@resvg/resvg-wasm`
(icons). Each one brings at most one package with it.

## Design

### The list

`fyrqo`'s `dependencies` are written down, each with its reason, in `scripts/deps.test.ts`. The test fails when:

- a dependency is added or removed without changing the list (a review sees the reason in the diff);
- the packages they pull in, counted from `bun.lock` (platform binaries counted once), exceed a budget: **16** today.

`devDependencies` are not part of an app's install and are not limited, but `bun audit` runs on them in CI and OSV
findings are fixed or recorded in `osv-scanner.toml` with a reason and an expiry.

### Optional features

A feature whose packages do not fit the budget lists them as optional `peerDependencies` and imports them when it
runs. When they are missing it fails with the command that installs them, never with a bare module error.

| Feature | Packages | Installed by |
| --- | --- | --- |
| Link preview images (`og`) | `satori`, `@fontsource/inter` | `fyrqo add og` |
| Cloudflare adapter | `wrangler`, `@cloudflare/workers-types` | `fyrqo add cloudflare` |
| Tauri client (`fyrqo/tauri/client`) | `@tauri-apps/api` | the app (`bun add @tauri-apps/api`) |

`fyrqo migrate one-package` (RFC 0010) adds the `og` packages to apps whose config has `og`, so moving to 0.7
keeps their previews.

### Choosing a dependency

In order of preference: a web platform API (`CompressionStream`, `atob`/`btoa`, `Intl`, `URLPattern`), Bun's or the
runtime's own API (CLI code only), a few lines in Fyrqo, then a package. A package needs a reason, its transitive size
and its maintainers checked, and no install scripts. `core`, `dom` and `server` keep having no runtime dependencies.

### Type checking

Fyrqo checks its types with TypeScript 7 (the native compiler). `tsrs`, Oxc's Rust port of the TypeScript 7 checker,
is watched: it is a release candidate today. When it is stable and agrees with `tsc` on this repository, it can
replace `tsc` in `bun run typecheck`.

## Drawbacks

An app that turns on `og` runs one more command. The error names it, and the starter does not use `og`.

## Alternatives

- **Replace satori with Fyrqo's own layout.** The built-in card is fixed, but `src/og.tsx` lets an app draw any card
  with flexbox and text wrapping, which is what satori implements. Not worth owning.
- **Keep everything required.** Simple, but every app carries the tree.

## Adoption

`fyrqo` 0.7.0, with RFC 0010: `satori` and `@fontsource/inter` move to optional peers, `fyrqo add og` installs them,
`fyrqo migrate one-package` adds them where `og` is configured, and the guide's `og` section says so.
