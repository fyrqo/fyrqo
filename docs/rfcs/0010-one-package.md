# RFC 0010: One package

- Start date: 2026-12-10
- Author(s): axxra
- Status: accepted (decided by the maintainer)
- Tracking issue: —

## Summary

Fyrqo is published as two npm packages instead of 28: `fyrqo` (the framework, the CLI, every adapter and target)
and `create-fyrqo` (the starter, which `bun create fyrqo` needs as its own package). The code of today's internal
packages moves into `packages/fyrqo/src/<area>/`. What apps import does not change: they already import `fyrqo` and
`fyrqo/*`. Adapters become `fyrqo/adapters/<name>` and the Tauri target `fyrqo/tauri`. Every old package gets one
last release that re-exports its new path and is then deprecated on npm.

## Motivation

Users already see one package. Every import in the guide is `fyrqo` or `fyrqo/server`, `fyrqo/store`,
`fyrqo/config`, … The `fyrqo` package depends on 17 `@fyrqo/*` packages and re-exports them. Those packages
exist because the code is organised in folders, not because anyone installs them on their own.

The split costs on every release:

- **Releases of unchanged packages.** All packages share one version (Changesets `fixed`), so one fix in
  `@fyrqo/config` published 28 packages (0.6.1), 27 of them with "Updated dependencies" as their only change.
  Dependency bots open pull requests in every app for packages that did not change.
- **Half-published releases.** 0.6.0 stopped at a new package, `@fyrqo/image`: npm trusted publishing (OIDC) cannot
  publish a package that does not exist yet. 22 packages were out, and the new one and the 5 after it were not until it was published by hand.
  Every new package repeats that, plus a trusted-publisher setup on npmjs.com.
- **Version skew.** An app can end up with `@fyrqo/server` from one release and `@fyrqo/dom` from another. Nothing
  tests that combination.

Independent versions (each package released only when it changes) remove the first cost but make the third worse,
and keep the second.

Other frameworks publish one main package: `next` (adapters included), `astro`, `@sveltejs/kit`, `vite`. Radix UI
moved from about 30 packages to one `radix-ui` package in 2024 for the same reasons.

## Detailed design

### Layout

```
packages/
  fyrqo/                  the one published package (today's packages/cli, renamed)
    package.json          name "fyrqo", bin "fyrqo"
    src/
      cli/                commands (dev, build, preview, sync, add, …)
      core/ compiler/ dom/ server/ router/ config/ spec/ data/ fmt/ openapi/ realtime/ serve/ api-docs/ store/ image/
      adapters/utils/ adapters/bun/ adapters/node/ adapters/deno/ adapters/static/ adapters/cloudflare/
      adapters/vercel/ adapters/netlify/ adapters/aws-lambda/ adapters/rust/
      targets/tauri/
    test/<area>/          each area's tests, moved with it
  create-fyrqo/           unchanged
crates/                   unchanged
```

Files move with `git mv`, so `git log --follow` and blame keep their history. The area boundaries in
`docs/ARCHITECTURE.md` stay; they are checked by a test instead of by package borders (an area imports another only
through that area's entry, never its files).

### Imports inside the package

Code inside `fyrqo` reaches another area through the package's own `imports` map, never `../../`:

```json
"imports": {
  "#core": "./src/core/index.ts",
  "#core/*": "./src/core/*.ts",
  "#server": "./src/server/index.ts",
  "#server/*": "./src/server/*.ts"
}
```

`import { signal } from '#core'` resolves the same way in Bun, Node, Deno, TypeScript, Vite and esbuild. The map is
generated from the list of areas (`bun run gen`) and checked in CI (`gen:check`).

### What apps import

| Today | After |
| --- | --- |
| `fyrqo`, `fyrqo/server`, `fyrqo/store`, `fyrqo/config`, `fyrqo/client`, `fyrqo/navigation`, `fyrqo/image`, `fyrqo/openapi`, `fyrqo/realtime`, `fyrqo/fmt`, `fyrqo/cloudflare`, `fyrqo/jsx-runtime` | unchanged |
| `@fyrqo/adapter-node` (and the other adapters) | `fyrqo/adapters/node` |
| `@fyrqo/adapter-cloudflare/runtime` | `fyrqo/adapters/cloudflare/runtime` |
| `@fyrqo/target-tauri`, `@fyrqo/target-tauri/client` | `fyrqo/tauri`, `fyrqo/tauri/client` |
| `@fyrqo/core`, `@fyrqo/server`, … (not in the guide) | `fyrqo`, `fyrqo/server`, … |

```ts
// fyrqo.config.ts
import { defineConfig } from 'fyrqo/config'
import { staticAdapter } from 'fyrqo/adapters/static'

export default defineConfig({ adapter: staticAdapter() })
```

The default adapter (Bun) needs no import, as today.

### Dependencies

- `fyrqo`'s dependencies are the union of the areas' third-party dependencies: today `oxc-parser`, `magic-string`,
  `satori`, `@resvg/resvg-wasm`, the `@jsquash/*` codecs and `@fontsource/inter`. All but the compiler's two are
  already dependencies of `fyrqo` now.
- Platform tools are **optional peers**, installed only by apps that use that platform: `wrangler` and
  `@cloudflare/workers-types` (Cloudflare), `@tauri-apps/api` (Tauri). `fyrqo add cloudflare` and the Tauri guide
  install them, as today.
- A test fails when an area imports a package that is not in `fyrqo`'s `dependencies` or optional peers.
- (0.8, RFC 0013's amendment: no optional peers either. These packages, the codecs and resvg are the app's own, and
  `magic-string` is ported; `fyrqo` depends on `oxc-parser` alone.)

Install size grows by the adapters `fyrqo` does not depend on today: about 125 KB of TypeScript source, almost all of
it the Cloudflare adapter (which `fyrqo` already depends on). The client runtime is unchanged: what reaches the browser
is decided by imports, not by packages (`bun run size` before and after, in the implementation PR).

### Versions and releases

- Two npm packages, each versioned on its own: `fyrqo` and `create-fyrqo`.
- The Rust crates keep following `fyrqo`'s version, as they do now (`scripts/version.ts`; the CLI pins them with
  `=<its version>`).
- `create-fyrqo` writes `^<fyrqo's version>` into new apps from a generated `versions.ts`, not its own version.
- Changesets `fixed` goes; a change under `crates/` needs a changeset for `fyrqo` (checked in CI).
- Trusted publishing already covers both packages, so no release needs a manual first publish again.

### The old packages

One last release of each of the 26 other packages, at the version after the one on npm:

- Its only dependency is `fyrqo` at the matching version; its entry re-exports the new path
  (`export * from 'fyrqo/adapters/node'`).
- `npm deprecate` with the new import: "Moved into fyrqo: import from 'fyrqo/adapters/node'".
- They are generated and published once by a script (`scripts/publish-moved.ts`), not kept in the repository.

Apps keep working without changes; installs print the deprecation with the new import.

## Cost

- One large, mechanical change: moves, the imports map, and imports rewritten from `@fyrqo/<area>` to `#<area>`.
  Done in one PR with nothing else in it, so a review checks only that nothing but paths changed.
- Repo scripts that know package paths change with it: `affected.ts`, `size-check.ts`, `coverage-check.ts`,
  `publish.ts`, `export-templates.ts`, `version.ts`, and the CI's affected areas.
- Teaching cost goes down: the guide names one package.

## Alternatives

- **Bundle the internal packages into `fyrqo`'s tarball** (`bundleDependencies`), keeping the folders as private
  packages. Tested on 2026-12-10 with a two-package workspace: `bun pm pack` bundles them, and npm installs the
  result, but **Bun and pnpm try to fetch the bundled package from the registry and fail** (`404 @x/inner`). Fyrqo is
  Bun-first, so this is out.
- **Independent versions** for the 28 packages. Removes the releases of unchanged packages, but keeps the new-package
  problem and makes version skew more likely.
- **Keep one shared version** (today). Every release publishes every package.

## Adoption

Not breaking for apps: the old packages keep working, deprecated, and the imports in the guide do not change.

- `fyrqo migrate one-package` rewrites an app's `@fyrqo/*` imports and `package.json` entries to the new paths (named
  like the existing `fyrqo migrate typed-routes`).
- In the same release: the guide (`deployment.md`, `cloudflare.md`, `config.md`, `apps.md`), `AGENTS.md`,
  `CONTRIBUTING.md`, `docs/ARCHITECTURE.md`, the starters and the templates repo, www.fyrqo.com and Prismora's Fyrqo
  example.

Prismora does the same in its own repository (one `prismora` package, plus `@prismora/icons`, `@prismora/fonts` and
`@prismora/mcp`), with its own RFC.

## Unresolved questions

- `fyrqo/adapters/node` or `fyrqo/adapter-node`. This RFC uses the first: it groups them and reads as a path.
- Whether `fyrqo/cloudflare` (binding types) and `fyrqo/adapters/cloudflare/runtime` should be one entry.
