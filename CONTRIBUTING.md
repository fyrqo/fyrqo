# Contributing to Fyrqo

Thanks for helping. Fyrqo's promise is **small, fast, correct**, and every change is reviewed against it.

## Setup

```sh
git clone https://github.com/fyrqo/fyrqo && cd fyrqo
bun install          # Bun ≥ 1.4.5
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
| `scripts/registry.json`, the test registry | every file of the work tree, by `scripts/registry.ts` and the few declarations of `scripts/registry.config.ts` (see below) |

## Before you open a PR

- [ ] `bun run preflight` ends with `PREFLIGHT OK` (what CI's main job runs: generated files, lint, typecheck, the runtime sources type-checked against the Workers types (`typecheck:workers`), tests with coverage, sizes; `--oldest` adds the unit tests on the oldest Bun that `engines` promises, `--rust` and `--e2e` those jobs, `--codeql` the code scanning, when the CodeQL CLI is installed). The pre-push hook runs it. What passed and has not changed since is not run again (see below)
- [ ] New behaviour has tests. Bug fixes include a test that failed before the fix
- [ ] Public API changes have an accepted [RFC](docs/rfcs/README.md)
- [ ] A changeset: `bun run changeset` (skip for docs, tests or internal refactors)
- [ ] What people notice in their app when they update has a `Changes (<area>):` paragraph in its changeset (see below)
- [ ] A feature (a minor or major changeset) changes `docs/guide` in the same PR. CI checks it (`scripts/feature-docs.ts`); when no docs change is needed, the changeset says why: `<!-- docs: none, <reason> -->`
- [ ] No new runtime dependency in `core`, `dom` or `server`. Any dependency elsewhere is justified in the PR, asked for with an exact version and kept at the newest one (`scripts/newest-deps.ts`)

### Changes an app notices

Whoever updates Fyrqo should find out what their app does differently afterwards. So a changeset tells each such change
in a paragraph that starts with `Changes`, for the people whose apps change:

```md
Changes (Requests): a page with `revalidate` behind a guard is cached by your server alone. Its answers say
`Cache-Control: private, no-cache`. Before, they let CDNs keep a copy too.

**What to do:** purge the CDN in front of your app once, when you deploy this version.
```

The word in brackets is the part of an app it belongs to: `Pages`, `State`, `Requests`, `API`, `Data`, `Languages`,
`Build`, `Servers`, `Hosts`, `Apps` or `Rust` (`AREAS` in `scripts/release-changes.ts`). At the release these paragraphs
become the page [Upgrading](docs/guide/upgrading.md), by area, so each has to make sense without the rest of its changeset.

`What to do` is for what an app has to do: in the same paragraph or in one of the next, with the list below it. Leave
it out when there is nothing to do. A changeset can have several of these paragraphs.

CI looks for changes that nobody told. `bun scripts/compare-release.ts` takes the examples and the starters of the
last release and builds each of them twice, with `fyrqo` from npm and with your tree. It compares what `fyrqo sync`,
`tsc`, the app's tests and `fyrqo build` say. Then it sends both servers the same requests, and compares the status,
the headers and the HTML of every answer, and the files for browsers. A difference is no mistake by itself, but one
that no changeset tells fails the check, which prints both sides:

```
✗ cache-control: examples/rust-app /api/lines (GET, GET with no Accept, GET of JSON and 9 more)
  0.22.0     public, max-age=0, s-maxage=60, stale-while-revalidate=31536000
  this tree  private, no-cache
```

The pieces of `code` in a paragraph say which differences it tells. Each of them has to be in the difference, as whole
words: in the app, the address, the request or one of the two sides. `…` in one stands for anything on that line. And
the paragraph calls what differs by its name:

| What differs | The paragraph has |
| --- | --- |
| a header | its name, `Cache-Control: private…` |
| a page or another answer | a text of either side. A single word such as `null` is in many answers, so it needs the address beside it. So does a whole page |
| a script in a page | `<script…>` |
| what browsers load | `client code`. `at most 0.2 KB more` tells of less, too |
| a command that fails now | the command and a piece of its message: `fyrqo build` stops with `Expected a host` |
| a server that does not start any more | the same, of `fyrqo preview` |

The comparison sees only what the examples and the starters use, so write the paragraph for everything else too.

| Command | Does |
| --- | --- |
| `bun scripts/compare-release.ts [app…]` | compares every app, or those you name (`examples/basic`), on Bun. `bun run preflight --e2e` runs it too |
| `… --host rust` | the same on another host: `node`, `deno`, `rust` or `cloudflare`. CI does this before a release |
| `… --upgrading` | prints what the page "Upgrading" will say of the next release |

## What the preflight runs again

`bun run preflight` runs CI's checks as units: the unit tests one area of `fyrqo` (or one script's test) at a time and
then the coverage check over all of their reports, fmt, clippy and the tests one crate at a time (`--rust`), the parity
run one example at a time, the e2e tests one file at a time, the hosts one at a time that adapters build for (`host:…`,
they need Node and Deno) and the comparison with the last release (`--e2e`). Each unit is hashed by the files it reaches
in [scripts/registry.json](scripts/registry.json) (what it imports, the files and apps it reads and builds, what
generated files are made from, the crates and what they depend on) and by what outside the repository can change its
result (`bun.lock`, `Cargo.lock`, Bun, Node, the Rust toolchain and its targets, the OS, Chrome and the fonts for e2e,
Deno and Wrangler for their hosts, the last release on npm for the comparison with it, CodeQL and main's alerts, the
base commit for the feature-docs check, the preflight's own scripts). A unit whose hash is that of a recorded pass
prints `cached <unit> (passed <date>)`, and the last line counts both: `PREFLIGHT OK (3 run, 80 cached)`. Each unit
keeps its last eight passes, so reverting a change or going back to another branch is cached too. Only a whole pass is
kept: a failure, a skipped test or a test file with `.only` runs again next time. A unit test's coverage report is kept
with its pass and holds only while every file it covers is unchanged, so the coverage check never counts stale numbers;
it runs over the merged reports, and the whole `bun run test:coverage` decides when they are within half a point of the
bar. `e2e/package.test.ts` is never cached: it installs from npm without a lockfile.

| Flag | Does |
| --- | --- |
| `--affected` | runs nothing: lists each unit that would run and why, as the path from what changed to it (`cargo-test:fyrqo-server: packages/fyrqo/spec/defs/index.ts → packages/fyrqo/spec/defs/ → generated:spec → crates/fyrqo/src/spec.rs → crates/fyrqo/ → crate:fyrqo → crate:fyrqo-server`) |
| `--no-cache` | runs everything and writes every result again |
| `--status` | prints the results (`.preflight/status.json`, git-ignored), the tree each was taken at, and whether they hold for the tree as it is now |
| `--bench` | also runs both benchmark suites against the base, with CI's thresholds (measured, never cached) |

Every unit the preflight runs is added to `.preflight/history.jsonl` (git-ignored) with its duration and the peak
memory of its whole process tree. After a run it prints `slower <unit>: 41s, usually 12s` for a unit over 1.5 times
the median of its last passes on this machine, and `flaky <unit>: 1 of 3 runs failed on the same inputs` for one whose
result changed while its inputs did not. Both are warnings: look into them before they become a failure in CI.

CI runs the same units and keeps their passes on the branch `preflight-results` (`scripts/preflight-results.ts`): each job reads the branch before the preflight and hands its new passes over after it, so a unit any run passed with the same inputs (a pull request's, or main's) is not run again, and main after a merge runs only what the pull request did not already pass. The jobs that install, build and test have a token that only reads. One small job, `record`, puts the passes on the branch: it installs nothing, and its script is the one of the base branch. A pass names the hash of everything the unit reached, so it holds only for those inputs. The branch is one commit (each push replaces it) and keeps a unit's newest passes of the last 60 days. A pull request from a fork or from Dependabot reads it and writes nothing. CI never reads a local `.preflight`. A unit whose test was skipped for want of a tool on the runner (`INCOMPLETE`) does not fail CI, as before, and is never kept as a pass.

A pull request is compared with its base, and a job runs only when the change touches its areas (`scripts/affected.ts`). A push to main is compared with the newest commit of main whose own CI run was green, so what a failed run left unchecked is checked by the next one. Every commit of main has its own run, and none is cancelled.

The registry is generated by `bun run gen` (`gen:check` fails when it is stale) from the code: the areas of
`scripts/areas.ts`, oxc's import graph (through `#<area>` and the `fyrqo/*` exports), the paths scripts and tests build
(`join(import.meta.dir, '..', 'examples', 'basic')`), `include_str!` in Rust, the crates' `Cargo.toml`s and the
`package.json` scripts. `scripts/registry.config.ts` holds the rest, each entry with why: the areas outside
`packages/fyrqo`, the generated files and their sources, what building an app compiles with, the files no unit tests.
A new file belongs to an area there, or `bun run gen` fails. New files count before `git add` (what git would
commit), so keep notes of your own out of the work tree or list them in `.git/info/exclude`. `bun scripts/registry.ts --usage` lists which real app
(the examples, the starter, and the site and templates checkouts beside this one) imports which export of `fyrqo`,
the exports none uses, and the Prismora elements and stylesheets they use.

## Code discipline

- **TypeScript strict**, plus `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`. No `any`; use `unknown` and narrow.
- **Named exports only** (except route modules and config files, where defaults are the convention).
- **ESM only**, tree-shakeable. A module that does something when it is imported is in the list of `sideEffects` in
  `packages/fyrqo/package.json`.
- **Package boundaries** are documented in [ARCHITECTURE.md](docs/ARCHITECTURE.md). Server code must stay web-standard (no Node or Bun APIs).
- **Size is a feature.** Client code changes must show `bun run size` before/after in the PR description.
- **Speed and memory are too** ([RFC 0017](docs/rfcs/0017-performance-contract.md)). `bun run bench:compare` runs the reactivity benchmark (`benchmarks/reactivity.ts`) against `main`'s runtime and yours in turn, and fails a case more than 15% slower; `--suite server` does the same for examples/basic's TS and Rust servers (10% on throughput and peak memory). CI runs both on every PR against its base and puts the tables in the job summaries. A growing module-level collection needs an entry in `scripts/bounds.ts`, and a feature that makes and disposes things gets a leak test (`packages/fyrqo/test/*/leaks.test.ts`, at most 16 bytes kept per run).
- **Small files and functions, nothing duplicated** ([RFC 0029](docs/rfcs/0029-profiling-and-maintainability.md)). `scripts/maintainability.test.ts` counts files over 800 lines, functions over 120 lines and blocks of 12 or more lines that appear twice, in the TS sources, the scripts and the crates. Like the type escapes (`scripts/types.test.ts`), a count that rises fails and one that falls must be lowered there. `bun scripts/maintainability.ts` lists each, largest first: split one when you change it.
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
| Public types | `packages/fyrqo/test/types` (type-checked, never run) |
| Real browser, adapters | `e2e/` |
| What a sample of the guide decides | `packages/fyrqo/test/cli/guide-*.test.ts`, `e2e/guide-hosts.test.ts` (they read it from the page) |

A test stays on this machine: `scripts/stay-local.ts` is loaded before every test (`bunfig.toml`) and fails one that
connects to another host. Replace `fetch`, or start a server on `127.0.0.1`.

### Samples of the guide

Every sample of `docs/guide` is checked. `bun scripts/guide-samples.ts jobs` builds and type-checks those of one page in
the app of its reader (`packages/fyrqo/test/cli/fixtures/guide-app`), and looks up the commands and flags it names. When
the page promises both runtimes, its code also goes through the compiler to Rust, and `bun scripts/guide-rust.ts`
(`--rust` in the preflight) compiles all of that with one `cargo check`. A sample with a path in its title is that file,
whole. Another one is an excerpt: its names come from the page, from `fyrqo` or from that app. A sample that cannot hold
yet says why in the line above it, `<!-- not checked: reason -->` or `<!-- TypeScript runtime only: reason -->`, and the
number of those may only go down.

### Type tests

Every export of every entry point of `fyrqo` (the `exports` of `packages/fyrqo/package.json`: `fyrqo`, `fyrqo/server`,
`fyrqo/store`, the adapters…) has a type test ([RFC 0020](docs/rfcs/0020-principles-enforced.md)). A new export needs
one, or `scripts/public-types.test.ts` fails and names it. The tests are the `*.test-d.ts` and `*.test-d.tsx` files of
`packages/fyrqo/test/types`, one or more per entry point. They are never run: `bun run typecheck` checks them, so a type
that changes fails CI there.

To add one, import the export from its public entry point (`import { route } from 'fyrqo/openapi'`, never from `src/`)
and name it in what `expectTypeOf(…)` (from `bun:test`) is given, its argument or its type argument. Assert what an app
relies on: the parameter and return types, what a generic infers, and a `// @ts-expect-error` line for misuse that must
not compile:

```ts
expectTypeOf(signal(0)).toEqualTypeOf<Signal<number>>()
expectTypeOf(redirect).parameter(1).toEqualTypeOf<301 | 302 | 303 | 307 | 308 | undefined>()
// @ts-expect-error 200 is no redirect
redirect('/', 200)
```

A type that two entry points share is tested once for what it does, and in the other for being the same type
(`expectTypeOf<server.CacheHeader>().toEqualTypeOf<router.CacheHeader>()`).

## Releasing (maintainers)

Two npm packages are published, `fyrqo` and `create-fyrqo`, each versioned on its own ([RFC 0010](docs/rfcs/0010-one-package.md)). The Rust crates follow `fyrqo`'s version (the CLI pins them exactly), and `create-fyrqo` writes `^<fyrqo's version>` into new apps: `bun run version` moves both (`packages/create-fyrqo/src/versions.ts`). A change under `crates/` needs a changeset for `fyrqo`.

`scripts/publish.ts` builds the `.d.ts` declarations, packs the two public packages with `bun pm pack` (which pins `workspace:*`) into `.publish/tarballs/`, and writes the dependency order to `.publish/order.json`. `e2e/package.test.ts` installs the packed packages into a fresh app, so a broken package fails CI before it reaches npm.

| Command | Does |
| --- | --- |
| `bun run release:dry` | build and pack only; nothing is sent |
| `bun run release:npm` | from your machine: opens the npm login in the browser if you aren't logged in, then publishes what npm does not have. It uses `npm` from the PATH, or `bunx npm@latest` when there is none |

### A release

1. The [Release workflow](.github/workflows/release.yml) keeps the pull request `chore: version packages` up to date while changesets wait on `main`. Its text says what each new version brings. The branch is made anew from `main` each time, so other changes belong in `main`, not on it.
2. Press "Approve workflows to run" on it. GitHub holds back the checks of a pull request that a workflow has opened, and `main` takes it only with them. The Release workflow has started CI on the branch meanwhile, and the approved checks take over what it passed, so they need a few minutes. Look at that first run too: it alone compares the apps of the last release on Node, Deno, the Rust runtime and Cloudflare.
3. Merge it. There is no other step: once CI has passed on that commit, the workflow publishes the two packages to npm and the crates to crates.io, and makes the GitHub releases.

| Job | Does |
| --- | --- |
| `plan` | finds what is missing: waiting changesets, versions that are not on npm or crates.io, GitHub releases or files of them. Most runs end here |
| `verified` | waits for CI on this very commit. Anything but a green run stops the release |
| `version`, `version-pr` | while changesets wait. The first works out the version change (`bun run version`) with a token that only reads; the second refuses anything a version change does not consist of, and puts it on the pull request |
| `assemble` | packs the npm archives and the crates, with their SBOMs, release texts and checksums |
| `starters`, `crates-check` | make new apps from exactly these archives, and compile the crates from exactly these files |
| `publish` | publishes to npm |
| `crates` | publishes to crates.io, once `fyrqo` at their version is on npm |
| `announce` | makes the tags, the attestations and the GitHub releases with their files |

npm and crates.io take the packages from this workflow without a stored token (trusted publishing). The jobs that may write or publish install nothing and run no code of a dependency: they take the files the other jobs made, and only those whose checksum `assemble` reported.

- **A run failed:** run its failed jobs again (Actions → the run → Re-run failed jobs). Each job does only what is missing, and nothing is published twice. Finish a release that has begun with the run it began in: a newer commit packs other files, and its run stops when npm or crates.io already has the version with different ones. When nothing of the version is out yet, a later push to `main` that brings no changeset releases it too.
- **To try it:** Actions → Release → Run workflow, on any branch, with `dry-run` ticked (it is by default). The run goes through everything, has no right to write, and publishes nothing. Do this after a change to the workflow or its scripts.

Every workflow uses the Bun that `packageManager` in `package.json` names. Raise it in a pull request of its own when a new stable version is out.

### SBOMs, attestations and reproducible builds

`scripts/sbom.ts` writes the CycloneDX SBOM of each npm package and crate. It names the Bun or the Cargo that packed the files, which a rebuild needs for the same bytes. The files of the crates belong to the release `fyrqo@<version>`. CI's `reproducible` job builds the tarballs (`bun scripts/reproducible.ts`) and the crates (`--crates`) twice and compares the bytes; see [Supply chain](docs/guide/security.md#supply-chain).

### First release (by hand, once)

1. `bun run release:npm`. Log in on the page it opens. If the account stages publishes, approve each version at npmjs.com → Staged Packages (or `npm stage approve`).
2. For each package on npmjs.com → Settings → Trusted publishing → GitHub Actions: repository `fyrqo/fyrqo`, workflow `release.yml`, environment `npm`, and tick "Allow npm publish" (without it the workflow can only stage). Then set "Require two-factor authentication and disallow tokens".
3. GitHub → repository Settings → Environments → create `npm` and `crates`, each with `main` as its only deployment branch, so that no other branch can publish.
4. The crates: `cargo login` with a crates.io token (scopes publish-new and publish-update, crates `fyrqo*`), then `cargo publish --workspace` from the release commit, then `cargo logout` and revoke the token. For each crate on crates.io → Settings → Trusted Publishing → GitHub: repository `fyrqo/fyrqo`, workflow `release.yml`, environment `crates`.
