# AGENTS.md

Guidance for AI coding assistants working on the Fyrqo framework itself. Humans: read
[CONTRIBUTING.md](CONTRIBUTING.md), which this file summarizes and never overrides. Building an
app *with* Fyrqo instead? See [docs/guide](docs/guide) or https://www.fyrqo.com/llms.txt.

Fyrqo is a TypeScript web framework: server-rendered HTML, compiled signals, lazy islands, and an
optional Rust runtime that serves the same HTML byte for byte. Tooling runs on Bun ≥ 1.4.5 (CI: the version
`packageManager` in `package.json` names).

## Layout

| Path | What |
| --- | --- |
| `packages/fyrqo` | **The `fyrqo` package**, the only one an app installs (RFC 0010). `src/<area>/` and `test/<area>/` below; areas import each other only through `#<area>` (`imports` map, generated from `scripts/areas.ts`) |
| `packages/fyrqo/src/cli` | CLI (`dev`, `build`, `preview`, `sync`, `add`), and the public entry points (`fyrqo`, `fyrqo/server`, `fyrqo/store`, `fyrqo/config`, …) |
| `src/core` | Signals, computed, effects, context, `For`/`Show`/`Suspense` |
| `src/compiler` | TSX → DOM and SSR output, island detection (`islands.ts`), TS → Rust (`rust/`) |
| `src/dom` | Browser runtime, island loader, client router |
| `src/server` | Web-standard request handler and SSR runtime |
| `src/router` | Route scanning, matching, route module types |
| `src/config` | Option defaults (`defaults.ts`), validation |
| `src/store`, `data`, `jobs`, `fmt`, `image`, `i18n`, `openapi`, `realtime`, `serve`, `api-docs` | Stores, `ctx.kv`/`ctx.db`, background jobs and schedules, formatting, responsive images (`<Image>`), translation, OpenAPI, realtime, the production server, the API reference page |
| `src/spec`, `packages/fyrqo/spec` | JSON shapes shared by both runtimes (`spec/defs/` → generated TS in `src/spec`, JSON Schema, Rust) |
| `src/adapters/*`, `src/targets/tauri` | Deployment adapters (bun, node, deno, static, cloudflare, vercel, netlify, aws-lambda, rust; apps import `fyrqo/adapters/<name>`) and the Tauri target (`fyrqo/tauri`). PWA and app icons are built into the CLI (`pwa`, `icon`). Extension and additional Tauri builds are on hold. |
| `packages/create-fyrqo` | `bun create fyrqo` assembles `template/` and optional parts in `templates/`. Export the seven starters to fyrqo/templates |
| `crates/*` | Rust: `fyrqo` (runtime), `fyrqo-macros` (`#[fyrqo::export]`), `fyrqo-server`, `fyrqo-worker` (Cloudflare), `fyrqo-tauri` |
| `docs/guide` | **The user docs, single source of truth.** www.fyrqo.com copies them at build time |
| `docs/ARCHITECTURE.md`, `docs/adr`, `docs/rfcs` | Package boundaries, decisions, proposals |
| `examples/` | `basic`, `blog`, `cloudflare`, `i18n`, `rust-app`, `services`: used by e2e and parity tests |
| `e2e/`, `scripts/` | Browser/adapter/runtime tests; codegen, size, release and parity scripts |

## Commands

```sh
bun install
bun run lint          # biome check .   (bun run format to fix)
bun run typecheck     # fyrqo sync for the examples, then tsc -p tsconfig.json --noEmit
bun run typecheck:workers  # the runtime sources against @cloudflare/workers-types (tsconfig.workers.json)
bun run test          # unit tests: bun test packages scripts
bun run preflight     # what CI runs on a PR, before the push (--oldest, --rust, --e2e, --codeql add those jobs);
                      # what passed is cached (--affected: what runs and why, --no-cache, --status)
bun run size          # client runtime size budgets
bun run gen           # regenerate generated files; CI runs bun run gen:check
bun run e2e           # real-browser and adapter tests (Chrome; CHROME_PATH)
cargo test --workspace && bun run e2e:rust   # Rust side and TS ↔ Rust parity
bun scripts/rust-same.ts  # after a refactoring of the compiler: it still writes the same Rust, to the byte (--base <ref>)
```

Before a push: `bun run preflight` ends with `PREFLIGHT OK`. It runs what CI's main job runs (generated files, lint,
typecheck, typecheck:workers, tests with coverage, sizes); add `--oldest` after a change in code an app runs (the unit
tests on the oldest supported Bun, installed by itself), `--rust` after a Rust change and `--e2e` after a change the browser
tests cover, and `--codeql` to run GitHub's code scanning itself (needs the CodeQL CLI, see `scripts/codeql.ts`).
The pre-push hook runs the plain one. A unit (an area's unit tests, a script's test, a crate's fmt, clippy or tests, an
example's parity, an e2e file) whose hash over the files it reaches in `scripts/registry.json` and the tools outside
(lockfiles, Bun, Node, Rust, Chrome, CodeQL) is that of a recorded pass is skipped: `cached <unit> (passed <date>)`,
`PREFLIGHT OK (<n> run, <m> cached)`. `--affected` lists what would run and why, `--no-cache` runs everything, `--status`
prints the results (`.preflight/status.json`). CI keeps its passes on the branch `preflight-results` (`scripts/preflight-results.ts`): a unit any CI run passed with the same inputs is not run again, by a PR or by main after the merge. A new file belongs to an area of
`scripts/registry.config.ts` (`bun run gen` fails otherwise); `bun scripts/registry.ts --usage` lists which real app
uses which export of `fyrqo`.
Run one area's tests with `bun test packages/fyrqo/test/<area>`. Builds and Rust compiles are memory-hungry:
run them one at a time.

## Conventions

- **Commits**: Conventional Commits, enforced by lefthook's `commit-msg` hook
  (`scripts/check-commit-msg.ts`): `feat(compiler): …`, `fix(dom): …`, `docs: …`. Scope = package
  area (`compiler`, `dom`, `cli`, `adapters`…). The pre-commit hook runs Biome on staged files and the typecheck.
- **Changesets**: `bun run changeset` for any user-facing change (skip for docs, tests, internal
  refactors). Two packages: `fyrqo` and `create-fyrqo`, each with its own version; the crates follow `fyrqo`'s.
  What an app notices after an update gets a `Changes (<area>):` paragraph there (CONTRIBUTING.md, "Changes an app notices");
  `bun scripts/compare-release.ts` finds what differs from the last release and fails when no changeset tells it.
- **Defaults live only in `packages/fyrqo/src/config/defaults.ts`** and its area files (`config/defaults/*.ts`,
  imported directly: a re-export from `defaults.ts` grows client bundles). Never hardcode a default elsewhere;
  `crates/fyrqo/src/defaults.rs` is generated from them (`bun run gen`; `config/all-defaults.ts` lists every file).
- **Generated files** (never edit by hand): `packages/fyrqo/src/spec/types.ts`, `packages/fyrqo/spec/schema.json`,
  `crates/*/src/spec.rs` (from `packages/fyrqo/spec/defs`), `crates/fyrqo/src/defaults.rs`, the
  options table in `docs/guide/config.md` (from `packages/fyrqo/src/cli/schema.ts`), and the API reference between
  `<!-- api:start … -->` and `<!-- api:end -->` in `docs/guide` (from the JSDoc and signatures of the exports),
  `packages/fyrqo/README.md` (the npm page; from the root `README.md`), and `scripts/registry.json` (the test
  registry the preflight hashes units by; from every file and `scripts/registry.config.ts`).
- **Docs**: `docs/guide/*.md` is the docs SSOT. Frontmatter (`title`, `description`, `section`,
  `order`) places a page in the site's nav and in llms.txt. A feature and its docs change together. Every sample is
  checked: `bun scripts/guide-samples.ts <page>` (rules in CONTRIBUTING.md).
- **Both runtimes**: a behaviour change lands in TS, Rust, docs and parity tests in one PR.
- **Code**: strict TS (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`), no `any`
  (use `unknown` and narrow), no new casts or non-null assertions (`scripts/types.test.ts` counts them from the
  syntax tree: a count that rises fails, and one that falls must be lowered there; `scripts/maintainability.test.ts`
  does the same for files over 800 lines, functions over 120 and duplicated blocks), named exports (defaults only
  for route modules and config files),
  ESM only, tree-shakeable. Server code stays web-standard (no Node or Bun APIs), and makes no random values, timers or `fetch` while its modules load or the handler is made (Workers forbid them in the global scope; `packages/fyrqo/test/server/global-scope.test.ts`). No new runtime
  dependencies in `core`, `dom` or `server`; what `fyrqo` installs has an exact version, the newest (`scripts/newest-deps.ts`). Comments explain why; public functions get a one-line JSDoc.
- **Size is a feature**: client code changes report `bun run size` before/after.
- **Public API changes** need an accepted RFC (`docs/rfcs`).
- **Starters**: change `packages/create-fyrqo`, then `bun scripts/export-templates.ts ../templates`
  (the templates repo's CI fails when it differs).
- Formatting is Biome's (single quotes, no semicolons, 2 spaces, 100 columns). Don't hand-format.

## Where tests go

Reactivity: `packages/fyrqo/test/core`. Compiler output: `packages/fyrqo/test/compiler` (assert on emitted
code). DOM runtime: `packages/fyrqo/test/dom` (happy-dom). Request handling and SSR:
`packages/fyrqo/test/server`. Public types: `packages/fyrqo/test/types` (`expectTypeOf`, type-checked; a new export
needs one, `scripts/public-types.test.ts` checks). Real browser and adapters: `e2e/`. Bug fixes include a test that
failed before.
