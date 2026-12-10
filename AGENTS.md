# AGENTS.md

Guidance for AI coding assistants working on the Fyrqo framework itself. Humans: read
[CONTRIBUTING.md](CONTRIBUTING.md), which this file summarizes and never overrides. Building an
app *with* Fyrqo instead? See [docs/guide](docs/guide) or https://fyrqo.com/llms.txt.

Fyrqo is a TypeScript web framework: server-rendered HTML, compiled signals, lazy islands, and an
optional Rust runtime that serves the same HTML byte for byte. Tooling runs on Bun ≥ 1.4.

## Layout

| Path | What |
| --- | --- |
| `packages/cli` | The `fyrqo` package: CLI (`dev`, `build`, `preview`, `sync`, `add`), and the public entry points (`fyrqo`, `fyrqo/server`, `fyrqo/store`, `fyrqo/config`, …) |
| `packages/core` | Signals, computed, effects, context, `For`/`Show`/`Suspense` |
| `packages/compiler` | TSX → DOM and SSR output, island detection (`src/islands.ts`), TS → Rust (`src/rust`) |
| `packages/dom` | Browser runtime, island loader, client router |
| `packages/server` | Web-standard request handler and SSR runtime |
| `packages/router` | Route scanning, matching, route module types |
| `packages/config` | Option defaults (`src/defaults.ts`), validation |
| `packages/store`, `data`, `fmt`, `image`, `openapi`, `realtime`, `serve`, `api-docs` | Stores, `ctx.kv`/`ctx.db`, formatting, responsive images (`<Image>`), OpenAPI, realtime, the production server, the API reference page |
| `packages/spec` | JSON shapes shared by both runtimes (`defs/` → generated TS, JSON Schema, Rust) |
| `packages/adapters/*`, `packages/targets/*` | Deployment adapters (bun, node, deno, static, cloudflare, vercel, netlify, aws-lambda, rust) and targets (tauri; extension is planned). PWA and app icons are built into the CLI (`pwa`, `icon`) |
| `packages/create-fyrqo` | `bun create fyrqo`; its `template/` is the starter (also exported to fyrqo/templates) |
| `crates/*` | Rust: `fyrqo` (runtime), `fyrqo-macros` (`#[fyrqo::export]`), `fyrqo-server`, `fyrqo-worker` (Cloudflare), `fyrqo-tauri` |
| `docs/guide` | **The user docs, single source of truth.** fyrqo.com copies them at build time |
| `docs/ARCHITECTURE.md`, `docs/adr`, `docs/rfcs` | Package boundaries, decisions, proposals |
| `examples/` | `basic`, `blog`, `rust-app`: used by e2e and parity tests |
| `e2e/`, `scripts/` | Browser/adapter/runtime tests; codegen, size, release and parity scripts |

## Commands

```sh
bun install
bun run lint          # biome check .   (bun run format to fix)
bun run typecheck     # fyrqo sync for the examples, then tsc -p tsconfig.json --noEmit
bun run test          # unit tests: bun test packages scripts
bun run size          # client runtime size budgets
bun run gen           # regenerate generated files; CI runs bun run gen:check
bun run e2e           # real-browser and adapter tests (Chrome; CHROME_PATH)
cargo test --workspace && bun run e2e:rust   # Rust side and TS ↔ Rust parity
```

Before a PR: `bun run lint && bun run typecheck && bun run test && bun run size` all pass.
Run one package's tests with `bun test packages/<name>`. Builds and Rust compiles are memory-hungry:
run them one at a time.

## Conventions

- **Commits**: Conventional Commits, enforced by lefthook's `commit-msg` hook
  (`scripts/check-commit-msg.ts`): `feat(compiler): …`, `fix(dom): …`, `docs: …`. Scope = package
  name without `@fyrqo/`. The pre-commit hook runs Biome on staged files and the typecheck.
- **Changesets**: `bun run changeset` for any user-facing package change (skip for docs, tests,
  internal refactors). All packages and crates share one version.
- **Defaults live only in `packages/config/src/defaults.ts`.** Never hardcode a default elsewhere;
  `crates/fyrqo/src/defaults.rs` is generated from it (`bun run gen`).
- **Generated files** (never edit by hand): `packages/spec/src/types.ts`, `packages/spec/schema.json`,
  `crates/*/src/spec.rs` (from `packages/spec/defs`), `crates/fyrqo/src/defaults.rs`, and the
  options table in `docs/guide/config.md` (from `packages/cli/src/schema.ts`).
- **Docs**: `docs/guide/*.md` is the docs SSOT. Frontmatter (`title`, `description`, `section`,
  `order`) places a page in the site's nav and in llms.txt. A feature and its docs change together.
- **Both runtimes**: a behaviour change lands in TS, Rust, docs and parity tests in one PR.
- **Code**: strict TS (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`), no `any`
  (use `unknown` and narrow), named exports (defaults only for route modules and config files),
  ESM only, tree-shakeable. Server code stays web-standard (no Node or Bun APIs). No new runtime
  dependencies in `core`, `dom` or `server`. Comments explain why; public functions get a one-line JSDoc.
- **Size is a feature**: client code changes report `bun run size` before/after.
- **Public API changes** need an accepted RFC (`docs/rfcs`).
- **Starters**: change `packages/create-fyrqo`, then `bun scripts/export-templates.ts ../templates`
  (the templates repo's CI fails when it differs).
- Formatting is Biome's (single quotes, no semicolons, 2 spaces, 100 columns). Don't hand-format.

## Where tests go

Reactivity: `packages/core/test`. Compiler output: `packages/compiler/test` (assert on emitted
code). DOM runtime: `packages/dom/test` (happy-dom). Request handling and SSR:
`packages/server/test`. Real browser and adapters: `e2e/`. Bug fixes include a test that failed before.
