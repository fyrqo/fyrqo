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
| [fyrqo/fyrqo](https://github.com/fyrqo/fyrqo) (this one) | the `fyrqo` and `create-fyrqo` packages, crates, the shared spec, examples, the user docs (`docs/guide`), all cross-runtime tests |
| [fyrqo/site](https://github.com/fyrqo/site) | www.fyrqo.com; it copies `docs/guide` from here at build time |
| [fyrqo/templates](https://github.com/fyrqo/templates) | the `create-fyrqo` starters, written by `bun scripts/export-templates.ts ../templates` |

A change to both runtimes is one PR here: TS, Rust, docs and parity tests land together.

## Generated files

Never edit these by hand; change the source and run `bun run gen` (CI runs `bun run gen:check`):

| Generated | From |
| --- | --- |
| `packages/fyrqo/src/spec/types.ts`, `packages/fyrqo/spec/schema.json`, `crates/*/src/spec.rs` | `packages/fyrqo/spec/defs` (every JSON shape both runtimes share) |
| `crates/fyrqo/src/defaults.rs` | `packages/fyrqo/src/config/defaults.ts` |
| the options table in `docs/guide/config.md` | the config schema, `packages/fyrqo/src/cli/schema.ts` |
| the API reference in `docs/guide` (between `<!-- api:start … -->` and `<!-- api:end -->`; all of `docs/guide/api.md`) | the JSDoc and signatures of the package's exports, read from its declarations by `scripts/gen-api-docs.ts` |
| `packages/fyrqo/README.md` (what the npm page shows) | the root `README.md`, by `scripts/gen-readme.ts`: links made absolute, the part about the checkout left out |

## Before you open a PR

- [ ] `bun run preflight` ends with `PREFLIGHT OK` (what CI's main job runs: generated files, lint, typecheck, tests with coverage, sizes; `--rust` and `--e2e` add those jobs, `--codeql` the code scanning, when the CodeQL CLI is installed). The pre-push hook runs it
- [ ] New behaviour has tests. Bug fixes include a test that failed before the fix
- [ ] Public API changes have an accepted [RFC](docs/rfcs/README.md)
- [ ] A changeset: `bun run changeset` (skip for docs, tests or internal refactors)
- [ ] A feature (a minor or major changeset) changes `docs/guide` in the same PR. CI checks it (`scripts/feature-docs.ts`); when no docs change is needed, the changeset says why: `<!-- docs: none, <reason> -->`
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
Scopes are the areas of `packages/fyrqo/src` (`compiler`, `dom`, `cli`, `adapters`, …) or `create-fyrqo`.

## Tests

| What | Where |
| --- | --- |
| Reactivity semantics | `packages/fyrqo/test/core` |
| Compiler output | `packages/fyrqo/test/compiler` (assert on emitted code) |
| DOM runtime + compiled components | `packages/fyrqo/test/dom` (happy-dom) |
| Request handling, SSR | `packages/fyrqo/test/server` |
| Real browser, adapters | `e2e/` |

## Releasing (maintainers)

Two npm packages are published, `fyrqo` and `create-fyrqo`, each versioned on its own ([RFC 0010](docs/rfcs/0010-one-package.md)). The Rust crates follow `fyrqo`'s version (the CLI pins them exactly), and `create-fyrqo` writes `^<fyrqo's version>` into new apps: `bun run version` moves both (`packages/create-fyrqo/src/versions.ts`). A change under `crates/` needs a changeset for `fyrqo`.

`scripts/publish.ts` builds the `.d.ts` declarations, packs the two public packages with `bun pm pack` (which pins `workspace:*`) into `.publish/tarballs/`, writes the dependency order to `.publish/order.json`, then publishes the tarballs in that order. Versions already on npm are skipped, so a run that stopped half way can be run again. It uses `npm` from the PATH, or `bunx npm@latest` when there is none. `e2e/package.test.ts` installs the packed packages into a fresh app, so a broken package fails CI before it reaches npm.

| Command | Does |
| --- | --- |
| `bun run release:dry` | build and pack only; nothing is sent |
| `bun run release:npm` | from your machine: opens the npm login in the browser if you aren't logged in, then publishes |
| `bun run release` | what the release workflow runs: trusted publishing (OIDC) with provenance |

### First release (by hand, once)

1. `bun run release:npm`. Log in on the page it opens. If the account stages publishes, approve each version at npmjs.com → Staged Packages (or `npm stage approve`).
2. For each package on npmjs.com → Settings → Trusted publishing → GitHub Actions: repository `fyrqo/fyrqo`, workflow `release.yml`, environment `npm`, and tick "Allow npm publish" (without it the workflow can only stage). Then set "Require two-factor authentication and disallow tokens".
3. GitHub → repository Settings → Environments → create `npm` (optionally with a required reviewer).
4. The crates: `cargo login` with a crates.io token (scopes publish-new and publish-update, crates `fyrqo*`), then `cargo publish --workspace` from the release commit, then `cargo logout` and revoke the token. For each crate on crates.io → Settings → Trusted Publishing → GitHub: repository `fyrqo/fyrqo`, workflow `release.yml`, environment `crates`.

### Every release after that

Changesets opens a "chore: version packages" PR on `main`. Merging it runs `bun run release` in `.github/workflows/release.yml` once CI has passed on that commit (its first job waits for CI's run on the same commit; a failed CI fails the release, a superseded one skips it), then the `crates` job publishes the crates at the same version, with no token stored anywhere. Both skip versions already published, and the `crates` job runs after every release run, publishing any crate still missing once `fyrqo` at its version is published to npm (by that run, or on npm already): rerunning a failed run, or the next push to `main`, finishes a release that stopped half way.

### The packages that moved into `fyrqo` (once)

The 26 packages that were published before RFC 0010 (`@fyrqo/core`, `@fyrqo/adapter-node`, …) get one last release, after the first one-package release of `fyrqo`: `bun scripts/publish-moved.ts` writes them into `.publish/moved/` (each depends on `fyrqo` alone and re-exports its new import path) with `deprecations.json`, the message for `npm deprecate`. To publish them, run the Release workflow by hand with **moved** ticked (Actions → Release → Run workflow): it writes them at `fyrqo`'s version and publishes them through trusted publishing, once that `fyrqo` is on npm, skipping any already there. `npm deprecate` needs a maintainer's login, so it stays a manual step.

Crates go to crates.io by hand, after npm, in this order: `fyrqo-macros`, `fyrqo`, `fyrqo-server`, `fyrqo-worker`, `fyrqo-tauri` (`cargo publish -p <name>`).
