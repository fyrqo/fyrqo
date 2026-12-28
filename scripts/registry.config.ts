/**
 * What the code cannot show, for the test registry (`scripts/registry.ts` writes `scripts/registry.json` from the
 * code and this file). Everything else is derived: the files from git, the import graph from the TypeScript parser
 * (oxc), the areas of `fyrqo` from `scripts/areas.ts`, the crates and their dependencies from the `Cargo.toml`s,
 * the examples and fixture apps from their `fyrqo.config.ts`, the commands from `package.json`'s scripts. Each
 * entry here says why it has to be written by hand.
 */

/**
 * Areas besides the derived ones (an area of `fyrqo` per entry of `scripts/areas.ts`, with its `src/` and `test/`
 * folders; `crate <name>` per crate; `example <name>` per folder of `examples/`). An entry with the name of a
 * derived area adds paths to it. A path ending in `/` is a folder, one with `*` a pattern (`*` stays within a
 * folder), anything else one file; the longest match wins. A file that no area and no entry of `NOT_TESTED`
 * matches fails the registry.
 */
export const AREAS: Record<string, { about: string; paths: string[] }> = {
  spec: {
    about:
      'the JSON shapes both runtimes share: the definitions, their generator and the generated types',
    paths: ['packages/fyrqo/spec/'],
  },
  'fyrqo package': {
    about:
      'the `fyrqo` package around its areas: the `fyrqo` command, the manifest, the npm README',
    paths: ['packages/fyrqo/'],
  },
  'create-fyrqo': {
    about: '`bun create fyrqo` and its starter template',
    paths: ['packages/create-fyrqo/'],
  },
  e2e: {
    about: 'the browser, adapter and runtime tests and their fixture apps',
    paths: ['e2e/'],
  },
  recipes: {
    about: 'an isolated app for optional database and identity integrations',
    paths: ['recipes/'],
  },
  scripts: { about: 'code generation, checks, release and parity scripts', paths: ['scripts/'] },
  benchmarks: {
    about:
      'what is measured: the comparison of the runtimes with its app, bare servers and results, and the loads of `bun run bench`',
    paths: ['benchmarks/'],
  },
  docs: {
    about:
      'the user docs (docs/guide, copied by www.fyrqo.com), the RFCs, decisions and repository guides',
    paths: ['docs/', '*.md', 'LICENSE'],
  },
  ci: {
    about: 'the workflows, the dependency updates, the changesets and the git hooks',
    paths: ['.github/workflows/', '.github/dependabot.yml', '.changeset/', 'lefthook.yml'],
  },
  repo: {
    about: 'the workspace: dependencies, compiler, linter and Cargo settings',
    paths: [
      'package.json',
      'bun.lock',
      'bunfig.toml',
      'tsconfig.json',
      'tsconfig.base.json',
      'tsconfig.build.json',
      'tsconfig.workers.json',
      'biome.json',
      '.gitignore',
      'Cargo.toml',
      'Cargo.lock',
      '.cargo/',
      'rustfmt.toml',
    ],
  },
}

/**
 * Files that no unit of the preflight tests, each with why. They are in the registry (an area named
 * `not tested`), and the steps that read every file (`gen-check`, `feature-docs`) still hash them.
 */
export const NOT_TESTED: Record<string, string> = {
  'brand/': 'the logo and its PNGs: `bun run brand:export` copies them, nothing checks them',
  '.github/ISSUE_TEMPLATE/': "GitHub's issue forms",
  '.github/PULL_REQUEST_TEMPLATE.md': "GitHub's pull request form",
  '.github/CODEOWNERS': "GitHub's review routing",
  '.editorconfig': "an editor's settings; Biome formats",
  'lighthouserc.json': "CI's Lighthouse job, which the preflight does not run",
  'osv-scanner.toml': "the dependency scan's exceptions, which CI's scorecard job reads",
}

/**
 * Generated files (AGENTS.md: never edited by hand) and what each is made from. A unit that reaches a generated
 * file reaches its sources too: a change in a spec def runs the Rust tests of the crates whose `spec.rs` it
 * makes, before the file is even written again. `out`: files, or a pattern with `marker`, the text a file of the
 * pattern must hold to be an output (the API reference blocks are in some pages of the guide). `from`: the
 * generator and its inputs (folders end in `/`); what they import is followed.
 *
 * Not here: the test fixtures of the crates that scripts write from the TS implementation
 * (`crates/fyrqo/tests/fixtures/{dates,fmt,image,routes}.json`). Their own tests (`scripts/*-fixtures.test.ts`)
 * fail when one is stale, and an edge from them would make every Rust unit depend on the TS areas they come
 * from (a change in `src/core` would run clippy on every crate).
 */
export const GENERATED: Record<string, { out: string[]; marker?: string; from: string[] }> = {
  spec: {
    out: [
      'packages/fyrqo/src/spec/types.ts',
      'packages/fyrqo/spec/schema.json',
      'crates/fyrqo/src/spec.rs',
      'crates/fyrqo-server/src/spec.rs',
    ],
    from: ['packages/fyrqo/spec/gen.ts', 'packages/fyrqo/spec/defs/'],
  },
  'Rust and Duoryn defaults': {
    out: [
      'crates/fyrqo/src/defaults.rs',
      'packages/fyrqo/src/compiler/duoryn/server/pass.duo',
      'packages/fyrqo/src/compiler/duoryn/server/server.duo',
    ],
    from: ['scripts/gen-defaults.ts'],
  },
  'config docs': { out: ['docs/guide/config.md'], from: ['scripts/gen-config-docs.ts'] },
  'performance page': {
    out: ['docs/guide/performance.md'],
    from: ['scripts/gen-performance.ts', 'benchmarks/runtimes.json'],
  },
  'API reference': {
    out: ['docs/guide/*.md'],
    marker: '<!-- api:start ',
    from: ['scripts/gen-api-docs.ts', 'packages/fyrqo/src/cli/'],
  },
  'starter routing': {
    out: ['packages/create-fyrqo/src/selection.ts'],
    from: ['scripts/gen-imports.ts', 'packages/fyrqo/src/config/selection.ts'],
  },
  'starter choices': {
    out: ['packages/create-fyrqo/src/versions.ts'],
    from: [
      'scripts/gen-imports.ts',
      'packages/fyrqo/package.json',
      'packages/fyrqo/src/cli/create-options.ts',
      'packages/fyrqo/src/config/defaults.ts',
    ],
  },
  'imports map': { out: ['packages/fyrqo/package.json'], from: ['scripts/gen-imports.ts'] },
  'npm README': { out: ['packages/fyrqo/README.md'], from: ['scripts/gen-readme.ts', 'README.md'] },
}

/**
 * What building an app (a folder with a `fyrqo.config.ts`) compiles with, besides the app's own files and what
 * they import: the `fyrqo` command and the client runtime, whose modules the compiler names in the code it emits
 * rather than importing them. An app with a Rust crate (a `Cargo.toml` in it) builds the crates of this
 * repository too (`localCrates` in `src/cli/rust.ts` puts them in place of the crates.io versions).
 */
export const APP_BUILD: string[] = [
  'packages/fyrqo/bin/fyrqo.ts',
  'packages/fyrqo/src/cli/build.ts',
  'packages/fyrqo/src/core/',
  'packages/fyrqo/src/dom/',
]

/**
 * The settings every `bun` command reads besides the code: the workspace, Bun's test settings (coverage), and the
 * tsconfig Bun takes its JSX import source and path aliases from. Roots of every unit that runs code with Bun.
 */
export const RUNTIME_CONFIG: string[] = [
  'package.json',
  'bunfig.toml',
  'tsconfig.json',
  'tsconfig.base.json',
]

/**
 * A test or script whose text matches this runs Cargo on the crates of this repository (a Rust build, the
 * Node-API addon, Wasm, a Rust Worker, or the CLI with `--runtime`), which its imports cannot show: `localCrates` finds the crates by walking
 * up from the working folder. It depends on every crate and `Cargo.lock`.
 */
export const RUNS_CARGO =
  /\b(?:buildRust|buildAddon|buildWasm|buildWorker|cargoBin)\(|'--runtime',|\[\s*'cargo',/

/**
 * A test or script whose text matches this runs a tool of the Rust toolchain (`rustfmt` formats the generated
 * Rust a test compares), so its result depends on the toolchain's version (`rust` of `EXTERNAL`).
 */
export const RUST_TOOLS = /\b(?:rustfmt|rustc|cargo)\b/

/** The extensions of what TypeScript reads: a type check depends on these files (and the tsconfigs) alone. */
export const TYPED = ['ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs', 'json', 'jsonc']

/** The extensions CodeQL reads: JavaScript and TypeScript, Rust, the workflows (actions), and the pages. */
export const SCANNED = [...TYPED, 'rs', 'toml', 'yml', 'yaml', 'html']

/** The extensions Biome checks (others under its `files.includes` are passed over). */
export const LINTED = [...TYPED, 'css', 'graphql', 'gql']

/**
 * The hosts `e2e/runtimes/run.ts` runs an example on that need no more than their own runtime, one unit each. The Rust
 * ones are CI's alone: a Rust Worker needs `wasm-bindgen` in the version of Cargo.lock.
 */
export const HOSTS: Record<string, string> = {
  node: 'examples/basic',
  deno: 'examples/basic',
  'aws-lambda': 'examples/basic',
  netlify: 'examples/basic',
  vercel: 'examples/basic',
  cloudflare: 'examples/basic',
  'cloudflare-app': 'examples/cloudflare',
}

/**
 * Inputs from outside the repository, each part of the hash of the units it can change. The values are read
 * when the preflight runs (`scripts/preflight-cache.ts`). `rust`: the units that reach a `Cargo.toml` or a file that runs a Rust tool (`RUST_TOOLS`); `e2e`: the
 * browser and adapter tests; `oldest`: the unit tests on the oldest Bun; a list: those units.
 */
export const EXTERNAL: Record<
  string,
  { units: 'all' | 'oldest' | 'rust' | 'e2e' | string[]; why: string }
> = {
  lockfile: {
    units: 'all',
    why: 'bun.lock: every installed package, Playwright and Biome included',
  },
  bun: { units: 'all', why: 'the runtime of every step and test' },
  oldest: { units: 'oldest', why: 'the oldest Bun that `engines` promises, by its version' },
  node: { units: 'all', why: 'the adapter tests run Node; CodeQL extracts with it' },
  os: { units: 'all', why: 'the system and its libraries' },
  scripts: {
    units: 'all',
    why: 'the preflight and the registry themselves: a change in how a unit runs or what it reads runs it again',
  },
  rust: {
    units: 'rust',
    why: 'rustc, Cargo, rustfmt and the installed targets (wasm32): the crates, the addon, the Rust builds of apps',
  },
  chrome: { units: 'e2e', why: 'the browser the e2e tests drive (CHROME_PATH) and its version' },
  firefox: {
    units: ['e2e:extension'],
    why: 'the browser that loads the extension besides Chrome (FIREFOX_PATH) and its version',
  },
  fonts: {
    units: 'e2e',
    why: 'the faces fontconfig gives the generic families: layout checks measure text',
  },
  wrangler: {
    units: ['e2e:cloudflare'],
    why: 'the Wrangler and workers-types that e2e/cloudflare.test.ts installs once into .fyrqo/cloudflare-e2e',
  },
  deno: { units: ['host:deno'], why: 'the runtime that the Deno adapter is checked on' },
  hosts: {
    units: ['host:cloudflare', 'host:cloudflare-app', 'host:vercel'],
    why: 'the Wrangler and the Edge Runtime that e2e/runtimes/run.ts installs once into .fyrqo/runtimes',
  },
  release: {
    units: ['last-release'],
    why: 'the versions of fyrqo and create-fyrqo that npm has last: their apps are compared with this tree',
  },
  base: {
    units: ['feature-docs'],
    why: 'the commit the branch left main at: the changesets are compared with it',
  },
  codeql: {
    units: ['codeql'],
    why: 'the CodeQL CLI and its queries, and the alerts main already has (asked of GitHub): only new ones fail',
  },
}

/**
 * Unit tests that read every file of the work tree, each with why: their unit depends on all of them (a new
 * file, a changed one), not on what their imports reach.
 */
export const READS_EVERYTHING: Record<string, string> = {
  'test:scripts/registry':
    'it makes the registry from every file and compares it with scripts/registry.json',
  'test:scripts/preflight-cache': 'it hashes the work tree and the units of the registry',
  'test:scripts/code-scanning':
    'it parses every TS source under packages, scripts, e2e and examples (folders it names in a list, which imports do not reach)',
}

/**
 * Units that are never cached, each with why: they run every time. The network is the reason: a result that
 * depends on what a server answers today says nothing about tomorrow.
 */
export const NEVER_CACHED: Record<string, string> = {
  'e2e:package':
    'it installs the packed packages into a fresh app with `bun install` and no lockfile: their dependencies are whatever npm serves that day',
}

/**
 * The apps outside this repository that use `fyrqo`, for `bun scripts/registry.ts --usage`: checkouts beside this
 * one (the first of `repo` that is there), each folder with a `package.json` (or the checkout itself) one app.
 * Read only when present, and never written to `scripts/registry.json` (CI has no such checkout, and the
 * registry has to be the same everywhere).
 */
export const CONSUMERS: Record<string, { repo: string[]; why: string }> = {
  'fyrqo-site': { repo: ['fyrqo-site'], why: 'www.fyrqo.com' },
  templates: {
    repo: ['templates', 'fyrqo-templates'],
    why: 'the starters of fyrqo/templates (exported from create-fyrqo)',
  },
}
