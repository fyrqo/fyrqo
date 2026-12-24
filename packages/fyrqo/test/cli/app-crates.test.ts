/** Which crates an app is made of, and what cargo compiles each of them with. */
import { afterAll, expect, test } from 'bun:test'
import { relative } from 'node:path'
import { appCrates, crateDirs } from '../../src/cli/app-crates.ts'
import { loadConfig, type ResolvedConfig } from '../../src/cli/config.ts'
import { type CrateInfo, crateDeps, findCrates, foundList, rustDts } from '../../src/cli/crates.ts'
import { rustApiFiles } from '../../src/cli/rust-api.ts'
import type { RustTarget } from '../../src/cli/rust-source.ts'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

/** A `Cargo.toml`: the crate's name, and what is after it. */
const crate = (name: string, more = ''): string =>
  `[package]\nname = "${name}"\nversion = "0.0.0"\n\n[dependencies]\nfyrqo = "0"\n${more}`

/** An export for each name, under a feature when it says so: `wipe@admin`. */
const exports = (...names: string[]): string =>
  names
    .map((written) => {
      const [name, feature] = written.split('@')
      const cfg = feature ? `#[cfg(feature = "${feature}")]\n` : ''
      return `${cfg}#[fyrqo::export]\npub fn ${name}() -> u32 { 1 }\n`
    })
    .join('')

/** What the app calls, crate by crate. */
const functions = (crates: readonly CrateInfo[]): Record<string, string[]> =>
  Object.fromEntries(crates.map((c) => [c.ident, c.exports.map((e) => e.name)]))

const found = (files: Record<string, string>, target?: RustTarget) =>
  functions(findCrates(create(files), 'server', target))

test('a crate that the app uses by `path` is part of it, wherever it is', () => {
  const root = create({
    'server/Cargo.toml': crate(
      'app-server',
      'shared = { path = "../shared" }\nplain = { path = "../plain" }\nserde = "1"\n[dev-dependencies]\ntests = { path = "../tests" }\n[build-dependencies]\nbuilds = { path = "../builds" }\n[workspace]\n',
    ),
    'server/src/lib.rs': exports('own'),
    'shared/Cargo.toml': crate('shared', 'renamed = { package = "deep-er", path = "deeper" }\n'),
    'shared/src/lib.rs': exports('helped'),
    'shared/deeper/Cargo.toml': crate('deep-er'),
    'shared/deeper/src/lib.rs': exports('deepest'),
    'plain/Cargo.toml': crate('plain'),
    'plain/src/lib.rs': 'pub fn plain() {}\n',
    'tests/Cargo.toml': crate('tests'),
    'tests/src/lib.rs': exports('in_tests'),
    'builds/Cargo.toml': crate('builds'),
    'builds/src/lib.rs': exports('in_builds'),
  })
  const crates = findCrates(root, 'server')
  expect(functions(crates)).toEqual({
    app_server: ['own'],
    shared: ['helped'],
    deep_er: ['deepest'],
  })
  expect(rustDts(crates)).toContain("declare module 'rust:shared' {")
  // The app's own crate has its default features, the others what the app's crates ask for.
  expect(crateDeps(crates).split('\n')).toEqual([
    `"app-server" = { path = "${root}/server" }`,
    `"shared" = { path = "${root}/shared", default-features = false, features = [] }`,
    `"deep-er" = { path = "${root}/shared/deeper", default-features = false, features = [] }`,
    '',
  ])
  // The macros compare in the crate that has nothing for the app too: something may be hidden there.
  expect(foundList(crateDirs(root, 'server'), crates).split('\n')).toEqual([
    `crate ${root}/server`,
    'export own',
    `crate ${root}/shared`,
    'export helped',
    `crate ${root}/shared/deeper`,
    'export deepest',
    `crate ${root}/plain`,
  ])
})

test('a feature is on when any crate of the app asks for it', () => {
  const store = {
    'server/crates/store/Cargo.toml': crate(
      'store',
      '[features]\ndefault = ["read"]\nread = []\nadmin = ["wipe"]\nwipe = []\nother = []\n',
    ),
    'server/crates/store/src/lib.rs': exports('get@read', 'clear@wipe', 'rest@other'),
  }
  const app = (uses: string, more = '') =>
    found({
      ...store,
      'server/Cargo.toml': crate(
        'app-server',
        `${uses}\n${more}\n[workspace]\nmembers = ["crates/*"]\n[workspace.dependencies]\nstore = { path = "crates/store", features = ["admin"] }\n`,
      ),
      'server/src/lib.rs': '',
    }).store
  const path = 'path = "crates/store"'
  expect(app('')).toEqual(['get'])
  expect(app(`store = { ${path}, features = ["admin"] }`)).toEqual(['get', 'clear'])
  expect(app('store.workspace = true')).toEqual(['get', 'clear'])
  expect(app('store = { workspace = true, features = ["other"] }')).toHaveLength(3)
  expect(app(`kept = { package = "store", ${path}, features = ["admin"] }`)).toHaveLength(2)
  // Through a feature of the crate that uses it.
  const passes = (feature: string) =>
    `[features]\ndefault = ["all"]\nall = ["${feature}"]\noff = ["store/other"]`
  expect(app(`store = { ${path} }`, passes('store/admin'))).toEqual(['get', 'clear'])
  expect(app(`store = { ${path}, optional = true }`, passes('store/admin'))).toHaveLength(2)
  expect(app(`store = { ${path}, optional = true }`, passes('store?/admin'))).toEqual(['get'])
  // For one target only.
  const wasm = `[target.'cfg(target_arch = "wasm32")'.dependencies]\nstore = { ${path}, features = ["admin"] }`
  expect(app(wasm)).toEqual(['get', 'clear'])
})

test('a crate used by `path` has the features that the app uses it with, and no others', () => {
  const app = (uses: string, more = '', target?: RustTarget) => {
    const root = create({
      'server/Cargo.toml': crate('app-server', `${uses}\n${more}`),
      'server/src/lib.rs': '',
      'text/Cargo.toml': `[package]\nname = "text"\n[dependencies]\nfyrqo = { version = "0", optional = true }\nserde = { version = "1", optional = true }\n[features]\ndefault = ["upper"]\nupper = []\nlower = ["dep:serde"]\n`,
      'text/src/lib.rs': `#[cfg_attr(feature = "fyrqo", fyrqo::export)]\npub fn trim() {}\n${exports('up@upper', 'low@lower')}`,
    })
    const [, text] = findCrates(root, 'server', target)
    return text && [text.exports.map((e) => e.name).join(' '), text.features?.join(' ')]
  }
  const path = 'path = "../text"'
  expect(app(`text = { ${path} }`)).toEqual(['up', 'default upper'])
  expect(app(`text = { ${path}, features = ["fyrqo"] }`)).toEqual([
    'trim up',
    'default fyrqo upper',
  ])
  expect(app(`text = { ${path}, default-features = false, features = ["lower"] }`)).toEqual([
    'low',
    'lower',
  ])
  expect(app(`text = { ${path}, default-features = false }`)).toBeUndefined()
  expect(app(`text = { ${path}, optional = true }`)).toBeUndefined()
  expect(
    app(`text = { ${path}, optional = true }`, '[features]\ndefault = ["text"]\n'),
  ).toHaveLength(2)
  const named = '[features]\ndefault = ["words"]\nwords = ["dep:text", "text?/lower"]\n'
  expect(app(`text = { ${path}, optional = true }`, named)?.[0]).toBe('up low')
  // One that WebAssembly goes without.
  const native = `[target.'cfg(not(target_arch = "wasm32"))'.dependencies]\ntext = { ${path} }\n`
  expect(app('', native, 'wasm')).toBeUndefined()
  expect(app('', native, 'host')).toHaveLength(2)
  expect(app('', native)).toHaveLength(2)
  const triple = `[target.wasm32-unknown-unknown.dependencies]\ntext = { ${path} }\n`
  expect(app('', triple, 'wasm')).toHaveLength(2)
  expect(app('', triple, 'host')).toBeUndefined()
})

test('a workspace gives its members their dependencies, from wherever it is', () => {
  const root = create({
    'server/Cargo.toml': crate('app-server', 'text = { path = "../libs/text" }\n[workspace]\n'),
    'server/src/lib.rs': '',
    'libs/Cargo.toml':
      '[workspace]\nmembers = ["text"]\n[workspace.dependencies]\nwords = { path = "words", default-features = false }\nmarks = { path = "marks", default-features = false }\n',
    'libs/text/Cargo.toml': crate(
      'text',
      'words.workspace = true\nmarks = { workspace = true, default-features = true }\n',
    ),
    'libs/text/src/lib.rs': '',
    'libs/words/Cargo.toml': crate('words', '[features]\ndefault = ["long"]\nlong = []\n'),
    'libs/words/src/lib.rs': exports('short', 'longer@long'),
    'libs/marks/Cargo.toml': crate('marks', '[features]\ndefault = ["long"]\nlong = []\n'),
    'libs/marks/src/lib.rs': exports('dash@long'),
  })
  expect(functions(findCrates(root, 'server'))).toEqual({
    app_server: [],
    words: ['short'],
    marks: ['dash'],
  })
  const beside = create({
    'server/Cargo.toml': `${crate('app-server')}[workspace]\nmembers = ["../text"]\n[workspace.dependencies]\nwords = { path = "../words" }\n`,
    'server/src/lib.rs': '',
    'text/Cargo.toml':
      '[package]\nname = "text"\nworkspace = "../server"\n[dependencies]\nwords.workspace = true\n',
    'text/src/lib.rs': '',
    'words/Cargo.toml': crate('words'),
    'words/src/lib.rs': exports('short'),
  })
  expect(functions(findCrates(beside, 'server'))).toEqual({
    app_server: [],
    text: [],
    words: ['short'],
  })
})

test('a folder that a workspace excludes is no member of it, unless its members name it', () => {
  const at = (dir: string): Record<string, string> => ({
    [`server/crates/${dir}/Cargo.toml`]: crate(dir.replaceAll('/', '-')),
    [`server/crates/${dir}/src/lib.rs`]: exports(dir.replaceAll('/', '_')),
  })
  const app = (workspace: string, uses = ''): string[] =>
    Object.keys(
      found({
        'server/Cargo.toml': crate('app-server', `${uses}\n[workspace]\n${workspace}\n`),
        'server/src/lib.rs': exports('own'),
        ...at('shop'),
        ...at('tools'),
        ...at('tools-more'),
        ...at('old/shop'),
      }),
    ).sort()
  const all = ['app_server', 'shop', 'tools', 'tools_more']
  expect(app('members = ["crates/*"]')).toEqual(all)
  expect(app('members = ["crates/*"]\nexclude = ["crates/tools", "crates/old"]')).toEqual(
    all.filter((name) => name !== 'tools'),
  )
  expect(app('members = ["crates/**"]\nexclude = ["crates/old"]')).toEqual(all)
  expect(app('members = ["crates/*", "crates/tools"]\nexclude = ["crates/tools"]')).toEqual(all)
  // One that the app uses is a crate of the build all the same.
  const uses = 'tools = { path = "crates/tools" }'
  expect(app('members = ["crates/shop"]\nexclude = ["crates/tools"]', uses)).toEqual([
    'app_server',
    'shop',
    'tools',
  ])
})

test('a crate of macros has nothing for the app, whatever its macros write', () => {
  const writes = 'quote! { #[fyrqo::export] pub fn #name() -> u32 { 1 } }'
  const files = {
    'server/Cargo.toml': crate(
      'app-server',
      'made = { path = "../made" }\n[workspace]\nmembers = ["crates/*"]\n',
    ),
    'server/src/lib.rs': exports('own'),
    'made/Cargo.toml':
      '[package]\nname = "made"\n[lib]\nproc-macro = true\n[dependencies]\nparts = { path = "../parts" }\n',
    'made/src/lib.rs': `pub fn made() { ${writes} }\n#[fyrqo::export]\npub struct No;\n`,
    'parts/Cargo.toml': crate('parts'),
    'parts/src/lib.rs': exports('for_the_compiler'),
    'server/crates/quoted/Cargo.toml': crate('quoted'),
    'server/crates/quoted/src/lib.rs': `${exports('real')}pub fn write() { quote::${writes} }\n`,
  }
  expect(found(files)).toEqual({ app_server: ['own'], quoted: ['real'] })
})

test('a library has the name its manifest gives it', () => {
  const root = create({
    'server/Cargo.toml': `${crate('app-server')}[lib]\nname = "app_lib"\n`,
    'server/src/lib.rs': exports('own'),
  })
  const [app] = findCrates(root, 'server')
  expect([app?.package, app?.ident]).toEqual(['app-server', 'app_lib'])
  expect(app?.exports[0]?.wrapper).toBe('app_lib::__fyrqo_export_own')
})

test('a build has the functions of its target, and one written for each target counts once', () => {
  const files = {
    'server/Cargo.toml': crate('app-server'),
    'server/src/lib.rs': `#[cfg(target_arch = "wasm32")]
#[fyrqo::export]
pub fn place(edge: bool) {}
#[cfg(not(target_arch = "wasm32"))]
#[fyrqo::export]
pub fn place(native: bool) {}
#[cfg(any(unix, windows))]
#[fyrqo::export]
pub fn threads() {}
#[cfg(all(target_family = "wasm", target_os = "unknown"))]
#[fyrqo::export]
pub fn bindings() {}
#[cfg(not(target_arch = "wasm32"))]
pub mod files;
#[cfg(has_fast)]
#[fyrqo::export]
pub fn fast() {}
#[cfg(not(has_fast))]
#[fyrqo::export]
pub fn fast() {}
`,
    'server/src/files.rs': exports('read'),
  }
  const root = create(files)
  const at = (target?: RustTarget) => {
    const [app] = findCrates(root, 'server', target)
    return app?.exports.map((e) => [e.name, ...e.params.map((p) => p.name)].join(' '))
  }
  expect(at('host')).toEqual(['read', 'place native', 'threads', 'fast'])
  expect(at('wasm')).toEqual(['place edge', 'bindings', 'fast'])
  expect(at()).toEqual(['read', 'place edge', 'threads', 'bindings', 'fast'])
})

test('Fyrqo’s own crates are not the app’s, and crates that use each other end', () => {
  const root = create({
    'server/Cargo.toml':
      '[package]\nname = "app-server"\n[dependencies]\nfyrqo = { path = "../fyrqo" }\na = { path = "../a", default-features = false }\nnone = { path = "../none" }\n',
    'server/src/lib.rs': '',
    'fyrqo/Cargo.toml': '[package]\nname = "fyrqo"\n',
    'fyrqo/src/lib.rs': exports('not_the_apps'),
    'a/Cargo.toml':
      '[package]\nname = "a"\n[dependencies]\nb = { path = "../b", default-features = false }\n',
    'a/src/lib.rs': '',
    'b/Cargo.toml':
      '[package]\nname = "b"\n[dependencies]\na = { path = "../a", default-features = false }\n',
    'b/src/lib.rs': exports('last'),
  })
  const dirs = appCrates(root, './server/').map(({ dir }) => relative(root, dir))
  expect(dirs).toEqual(['server', 'a', 'b'])
  expect(functions(findCrates(root, 'server'))).toEqual({ app_server: [], b: ['last'] })
})

test('the build says which endpoints it does not serve', async () => {
  const endpoint = (path: string) =>
    `#[fyrqo::api(GET, "${path}")]\npub fn list() -> u32 { 1 }\n${exports('count')}`
  const root = create({
    'Cargo.toml': '[workspace]\nmembers = ["server", "tools"]\n',
    'server/Cargo.toml': crate(
      'app-server',
      'below = { path = "below" }\nshared = { path = "../shared" }\n',
    ),
    'server/src/lib.rs': '',
    'server/below/Cargo.toml': crate('below'),
    'server/below/src/lib.rs': endpoint('/below'),
    'shared/Cargo.toml': crate('shared'),
    'shared/src/lib.rs': endpoint('/shared'),
    'tools/Cargo.toml': crate('tools'),
    'tools/src/lib.rs': endpoint('/tools'),
  })
  const app = await loadConfig(root)
  const said = (config: ResolvedConfig) => {
    const told: string[] = []
    const served = [...rustApiFiles(config, undefined, (m) => told.push(m)).keys()]
    return { served, told }
  }
  const message = (name: string) =>
    `GET /${name} (\`list\` in ${name}/src/lib.rs) is not served: an endpoint belongs in the crate server, or in a member of its workspace below that folder. Write one there that calls this function`
  expect(said(app)).toEqual({ served: ['below'], told: [message('tools'), message('shared')] })
  // What a service does not use can be another service's.
  const isolation = 'warn' as const
  const service = { name: 'web', dir: root, hosts: [], isolation, ownAdapter: false }
  expect(said({ ...app, service }).told).toEqual([message('shared')])
})
