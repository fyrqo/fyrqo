# Contributing to Fyrqo

Thanks for helping. Fyrqo's promise is **small, fast, correct**, and every change is reviewed against it.

## Setup

```sh
git clone https://github.com/fyrqo/fyrqo && cd fyrqo
bun install          # Bun ≥ 1.4
bunx lefthook install
bun run test         # unit tests
bun run e2e          # browser + adapter tests (Chrome; set CHROME_PATH if needed)
cd examples/basic && bun run dev
```

The Rust side needs [rustup](https://rustup.rs) (stable, with `wasm32-unknown-unknown`):
`cargo test --workspace`, and `bun run e2e:rust` for the TS ↔ Rust parity tests. Builds use half
the CPU cores by default (`rust.jobs`), so they fit in little memory.

## Where things live

| Repo | What |
| --- | --- |
| [fyrqo/fyrqo](https://github.com/fyrqo/fyrqo) (this one) | packages, crates, `@fyrqo/spec`, examples, the user docs (`docs/guide`), all cross-runtime tests |
| [fyrqo/site](https://github.com/fyrqo/site) | fyrqo.com; it copies `docs/guide` from here at build time |
| [fyrqo/templates](https://github.com/fyrqo/templates) | the `create-fyrqo` starters, written by `bun scripts/export-templates.ts ../templates` |

A change to both runtimes is one PR here: TS, Rust, docs and parity tests land together.

## Generated files

Never edit these by hand; change the source and run `bun run gen` (CI runs `bun run gen:check`):

| Generated | From |
| --- | --- |
| `packages/spec/src/types.ts`, `packages/spec/schema.json`, `crates/*/src/spec.rs` | `packages/spec/defs` (every JSON shape both runtimes share) |
| `crates/fyrqo/src/defaults.rs` | `packages/config/src/defaults.ts` |
| the options table in `docs/guide/config.md` | the config schema, `packages/cli/src/schema.ts` |

## Before you open a PR

- [ ] `bun run lint && bun run typecheck && bun run test && bun run size` all pass
- [ ] New behaviour has tests. Bug fixes include a test that failed before the fix
- [ ] Public API changes have an accepted [RFC](docs/rfcs/README.md)
- [ ] A changeset: `bun run changeset` (skip for docs, tests or internal refactors)
- [ ] No new runtime dependency in `core`, `dom` or `server`. Any dependency elsewhere is justified in the PR

## Code discipline

- **TypeScript strict**, plus `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`. No `any`; use `unknown` and narrow.
- **Named exports only** (except route modules and config files, where defaults are the convention).
- **ESM only**, `"sideEffects": false`. Modules must be tree-shakeable.
- **Package boundaries** are documented in [ARCHITECTURE.md](docs/ARCHITECTURE.md). Server code must stay web-standard (no Node or Bun APIs).
- **Size is a feature.** Client code changes must show `bun run size` before/after in the PR description.
- Comments explain *why*, not *what*. Public functions get a one-line JSDoc.
- Formatting is Biome's job. Don't fight it.

## Commits

[Conventional Commits](https://www.conventionalcommits.org): `feat(compiler): …`, `fix(dom): …`, `docs: …`, `perf(core): …`, `chore: …`.
Scopes are package names without the `@fyrqo/` prefix.

## Tests

| What | Where |
| --- | --- |
| Reactivity semantics | `packages/core/test` |
| Compiler output | `packages/compiler/test` (assert on emitted code) |
| DOM runtime + compiled components | `packages/dom/test` (happy-dom) |
| Request handling, SSR | `packages/server/test` |
| Real browser, adapters | `e2e/` |

## Releasing (maintainers)

Changesets opens a "Version Packages" PR on `main`. All npm packages and the Rust crates share one version (Changesets `fixed`); `bun run version` moves the crates with them. Merging it publishes to npm with provenance (the `NPM_TOKEN` repository secret must be set).

`bun run release` (what CI runs) builds `.d.ts` declarations into each package's `dist/`, pins `workspace:*` dependencies to the released versions, runs `changeset publish` (which needs `npm` on the PATH) and restores the manifests. `bun scripts/publish.ts --dry-run` does everything except publishing. `e2e/package.test.ts` installs the packed packages into a fresh app, so a broken package fails CI before it reaches npm.
