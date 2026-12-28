import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { frameworkResolver } from '../../src/cli/build.ts'
import {
  dispatchRs,
  findCrates,
  rustDts,
  rustImportPlugin,
  rustToTs,
  scanCrate,
  workerClientGuard,
} from '../../src/cli/crates.ts'
import { dataRef, renameField, renameVariant, scanDataTypes } from '../../src/cli/data-types.ts'
import { RUST_WORKER_CRATE } from '../../src/config/defaults.ts'

function crate(): string {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-crates-'))
  mkdirSync(join(root, 'server', 'src', 'auth'), { recursive: true })
  writeFileSync(
    join(root, 'server', 'Cargo.toml'),
    '[package]\nname = "my-server"\nversion = "0.0.0"\n\n[dependencies]\n',
  )
  writeFileSync(
    join(root, 'server', 'src', 'lib.rs'),
    'pub mod auth;\n\n#[fyrqo::export]\npub fn ping() -> &\'static str { "pong" }\n',
  )
  writeFileSync(
    join(root, 'server', 'src', 'auth', 'mod.rs'),
    `use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct User {
    pub user_id: u64,
    pub email: Option<String>,
    pub roles: Vec<String>,
    secret: String,
}

// #[fyrqo::export] in a comment is ignored
/// Looks a user up.
#[fyrqo::export]
pub async fn find_user(id: u64, mut tags: Vec<(String, i32)>) -> Result<Option<User>, String> {
    todo!()
}
`,
  )
  return root
}

test('finds exports, their module paths and serde structs', () => {
  const [c] = findCrates(crate(), 'server')
  expect(c?.package).toBe('my-server')
  expect(c?.ident).toBe('my_server')
  expect(c?.exports.map((e) => [e.name, e.wrapper, e.async])).toEqual([
    ['find_user', 'my_server::auth::__fyrqo_export_find_user', true],
    ['ping', 'my_server::__fyrqo_export_ping', false],
  ])
  expect(c?.exports[0]?.params).toEqual([
    { name: 'id', rust: 'u64' },
    { name: 'tags', rust: 'Vec<(String, i32)>' },
  ])
  expect(c?.exports[0]?.ret).toBe('Result<Option<User>, String>')
})

test('Rust types map to TS like serde JSON', () => {
  const known = new Set(['User'])
  expect(rustToTs('&str')).toBe('string')
  expect(rustToTs('u64')).toBe('number')
  expect(rustToTs('Vec<Option<f64>>')).toBe('(number | null)[]')
  expect(rustToTs('HashMap<String, bool>')).toBe('Record<string, boolean>')
  expect(rustToTs('(String, i32)')).toBe('[string, number]')
  expect(rustToTs('Result<User, Error>', known)).toBe('User')
  expect(rustToTs('serde_json::Value')).toBe('unknown')
  expect(rustToTs('SomethingElse')).toBe('unknown')
  // The derive's mapping (dataRef), shared: paths, lifetimes, Cow, () and one-item tuples.
  expect(rustToTs("std::collections::HashMap<String, Cow<'a, str>>")).toBe('Record<string, string>')
  expect(rustToTs('Vec<()>')).toBe('null[]')
  expect(rustToTs('()')).toBe('void')
  expect(rustToTs('(u8,)')).toBe('number')
  expect(rustToTs('anyhow::Result<Vec<User>>', known)).toBe('User[]')
})

test('an export whose parameter takes a closure (`->`) keeps its other parameters', () => {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-crates-arrow-'))
  mkdirSync(join(root, 'src'), { recursive: true })
  writeFileSync(join(root, 'Cargo.toml'), '[package]\nname = "arrows"\nversion = "0.1.0"\n')
  writeFileSync(
    join(root, 'src/lib.rs'),
    '#[fyrqo::export]\npub fn apply(n: Box<dyn Fn(u8) -> u8>, f: Vec<(u8, u8)>, label: String) -> u8 { 0 }\n',
  )
  try {
    const c = scanCrate(root)
    expect(c?.exports[0]?.params.map((p) => p.name)).toEqual(['n', 'f', 'label'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('#[fyrqo::plugin] functions: the makers the generated app calls (RFC 0031)', () => {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-crates-plugin-'))
  mkdirSync(join(root, 'src'), { recursive: true })
  writeFileSync(join(root, 'Cargo.toml'), '[package]\nname = "my-plugins"\nversion = "0.1.0"\n')
  writeFileSync(
    join(root, 'src/lib.rs'),
    '#[fyrqo::plugin]\npub fn tenant(o: Options) -> Tenant { Tenant }\n#[fyrqo::plugin]\n#[allow(dead_code)]\npub fn audit() -> Audit { Audit }\nfn helper() {}\n',
  )
  try {
    const c = scanCrate(root)
    expect(c?.plugins).toEqual([
      { maker: 'my_plugins::__fyrqo_export_tenant' },
      { maker: 'my_plugins::__fyrqo_export_audit' },
    ])
    expect(c?.exports).toEqual([])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a Rust function may have a name that JavaScript keeps for itself', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-crates-words-'))
  mkdirSync(join(root, 'server', 'src'), { recursive: true })
  writeFileSync(join(root, 'server', 'Cargo.toml'), '[package]\nname = "words"\n')
  const lib =
    '#[fyrqo::export]\npub fn delete(new: u32) -> u32 { new }\n#[fyrqo::export]\npub fn call() {}\n'
  writeFileSync(join(root, 'server', 'src', 'lib.rs'), lib)
  const addon = join(root, 'addon.cjs')
  writeFileSync(addon, 'exports.call = async (name, args) => JSON.stringify([name, args])\n')
  const entry = join(root, 'entry.ts')
  writeFileSync(
    entry,
    `import { call, delete as remove } from 'rust:words'\nexport const all = async () => [await remove(7), await call()]\n`,
  )
  try {
    const crates = findCrates(root, 'server')
    const dts = rustDts(crates)
    expect(new Bun.Transpiler({ loader: 'ts' }).transformSync(dts)).toBe('')
    expect(dts).toContain('export { delete_ as delete }')
    expect(dts).toContain('  function delete_(new_: number): Promise<number>')
    const plugins = [
      frameworkResolver(root),
      rustImportPlugin(crates, { kind: 'addon', file: addon }),
    ]
    const outdir = join(root, 'out')
    const built = await Bun.build({ entrypoints: [entry], target: 'bun', outdir, plugins })
    const { all } = await import(built.outputs[0]?.path ?? '')
    expect(await all()).toEqual([
      ['words.delete', '[7]'],
      ['words.call', '[]'],
    ])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the generated declarations and dispatch', () => {
  const crates = findCrates(crate(), 'server')
  const dts = rustDts(crates)
  expect(dts).toContain("declare module 'rust:my_server'")
  expect(dts).toContain('userId: number')
  expect(dts).toContain('email?: string | null')
  expect(dts).not.toContain('secret')
  expect(dts).toContain(
    'export function find_user(id: number, tags: [string, number][]): Promise<User | null>',
  )
  expect(dts).toContain('export function ping(): Promise<string>')
  expect(dispatchRs(crates)).toContain(
    '"my_server.find_user" => my_server::auth::__fyrqo_export_find_user(args).await,',
  )
})

test('the Cloudflare Worker crate embeds the build data and links the app crates', async () => {
  const { lockedVersion } = await import('../../src/cli/rust.ts')
  const { workerCrate } = await import('../../src/cli/rust-worker.ts')
  const files = workerCrate(
    '/repo/crates',
    [
      {
        package: 'my-server',
        dir: '/app/server',
        worker: { scheduled: [], queues: [], objects: [] },
        codecs: [],
      } as never,
    ],
    { manifest: '/d/manifest.json', options: '/d/options.json', channels: '/d/channels.json' },
  )
  expect(files['Cargo.toml']).toContain('crate-type = ["cdylib"]')
  expect(files['Cargo.toml']).toContain('fyrqo-worker = { path = "/repo/crates/fyrqo-worker" }')
  expect(files['Cargo.toml']).toContain('"my-server" = { path = "/app/server" }')
  // The workers-rs version and features come from the defaults, not the generator.
  expect(files['Cargo.toml']).toContain(
    `worker = { version = "${RUST_WORKER_CRATE}", features = ["http", "d1", "queue"] }`,
  )
  expect(files['src/lib.rs']).toContain('include_str!("/d/manifest.json")')
  expect(files['src/lib.rs']).toContain('operations: None')
  expect(files['src/lib.rs']).toContain('channels: Some(include_str!("/d/channels.json"))')
  expect(files['src/lib.rs']).toContain('#[worker::event(fetch)]')
  const lock = '[[package]]\nname = "wasm-bindgen"\nversion = "0.2.130"\nsource = "x"\n'
  expect(lockedVersion(lock, 'wasm-bindgen')).toBe('0.2.130')
  expect(lockedVersion(lock, 'serde')).toBeUndefined()
})

test('the CLI pins the crates at its own version, and both are released in lockstep', async () => {
  const { readFileSync } = await import('node:fs')
  const { join } = await import('node:path')
  const { CRATE_VERSION, fyrqoDep } = await import('../../src/cli/rust.ts')
  const cargo = readFileSync(join(import.meta.dir, '..', '..', '..', '..', 'Cargo.toml'), 'utf8')
  const workspace = /\[workspace\.package\][^[]*?version = "([^"]+)"/.exec(cargo)?.[1]
  expect(workspace).toBe(CRATE_VERSION)
  expect(fyrqoDep('fyrqo', undefined)).toBe(`"=${CRATE_VERSION}"`)
})

test('local fyrqo crates are patched in for the app crates that ask crates.io', async () => {
  const { patchSection } = await import('../../src/cli/crates.ts')
  const { cargoToml } = await import('../../src/cli/rust.ts')
  expect(patchSection('"=0.1.0"', 1)).toBe('')
  expect(patchSection('{ path = "/c/fyrqo" }', 0)).toBe('')
  const toml = cargoToml('app', '/c', [
    { package: 'my-server', dir: '/a/server', exports: [] } as never,
  ])
  expect(toml).toContain(
    '[patch.crates-io]\nfyrqo = { path = "/c/fyrqo" }\nfyrqo-worker = { path = "/c/fyrqo-worker" }\n',
  )
})

test('a release build optimizes the app and its crates as one program', async () => {
  const { cargoToml } = await import('../../src/cli/rust.ts')
  expect(cargoToml('app', undefined)).toContain(
    '\n[profile.release]\nlto = true\ncodegen-units = 1\n\n[workspace]\n',
  )
})

test('the heap and CPU profilers, TLS and the HTTP client are in the Rust binary only when the app asks for them', async () => {
  const { CRATE_VERSION, cargoToml, serverFeatures } = await import('../../src/cli/rust.ts')
  for (const profile of [
    undefined,
    false,
    true,
    { dev: true },
    { path: '/p' },
    { heap: false },
    { cpu: false },
  ])
    expect(serverFeatures({ profile })).toEqual([])
  expect(serverFeatures({ profile: { heap: true } })).toEqual(['memory-profile'])
  expect(serverFeatures({ profile: { cpu: true } })).toEqual(['cpu-profile'])
  expect(serverFeatures({ profile: { heap: true, cpu: true } })).toEqual([
    'memory-profile',
    'cpu-profile',
  ])
  // HTTPS and HTTP/3 only in a binary whose config serves them.
  expect(serverFeatures({ tls: { cert: 'c.pem', key: 'k.pem' } })).toEqual(['tls'])
  // `tls: true`: a self-signed certificate, made by the binary (RFC 0031).
  expect(serverFeatures({ tls: true })).toEqual(['tls'])
  expect(serverFeatures({ tls: false })).toEqual([])
  expect(serverFeatures({ profile: { heap: true }, tls: { cert: 'c', key: 'k' } })).toEqual([
    'memory-profile',
    'tls',
  ])
  // The HTTP client only in a binary whose compiled code calls `fetch`.
  expect(serverFeatures({}, 'let x = fyrqo::fetch::fetch(&u, &i, &s).await?;')).toEqual(['fetch'])
  expect(serverFeatures({}, 'fyrqo::fetch::fetch_public(&u, &i, &s).await?;')).toEqual(['fetch'])
  expect(serverFeatures({}, 'fyrqo::fetch::fetch_for(&ctx, &u, &i).await?')).toEqual(['fetch'])
  expect(serverFeatures({}, 'fyrqo::fetch::text(&r)')).toEqual([])
  expect(serverFeatures({}, 'fyrqo::App::builder().beside("beside.js")')).toEqual(['beside'])
  const server = (toml: string) => toml.split('\n').find((l) => l.startsWith('fyrqo-server ='))
  expect(server(cargoToml('app', '/c'))).toBe('fyrqo-server = { path = "/c/fyrqo-server" }')
  expect(server(cargoToml('app', '/c', [], ['memory-profile']))).toBe(
    'fyrqo-server = { path = "/c/fyrqo-server", features = ["memory-profile"] }',
  )
  expect(server(cargoToml('app', undefined, [], ['memory-profile']))).toBe(
    `fyrqo-server = { version = "=${CRATE_VERSION}", features = ["memory-profile"] }`,
  )
})

test('workerClientGuard: an island importing a file the host runs only on the server fails the client build', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fyrqo-worker-guard-'))
  mkdirSync(join(dir, 'src', 'islands'), { recursive: true })
  mkdirSync(join(dir, 'src', 'cf'), { recursive: true })
  writeFileSync(join(dir, 'src', 'worker.ts'), 'export const SECRET = 1\n')
  writeFileSync(join(dir, 'src', 'cf', 'entry.ts'), 'export const SECRET = 2\n')
  const island = (file: string, code: string): void =>
    writeFileSync(join(dir, 'src', 'islands', file), code)
  island('a.ts', "import { SECRET } from '../worker'\nconsole.log(SECRET)\n")
  island('b.ts', "import { x } from './workers'\nconsole.log(x)\n")
  island('c.ts', "import { SECRET } from '../cf/entry.ts'\nconsole.log(SECRET)\n")
  island('workers.ts', 'export const x = 1\n')
  const build = (file: string, ...guarded: string[]) =>
    Bun.build({
      entrypoints: [join(dir, 'src', 'islands', file)],
      plugins: [
        workerClientGuard(
          guarded.map((f) => join(dir, 'src', f)),
          dir,
        ),
      ],
      throw: false,
    })
  const message = (result: Awaited<ReturnType<typeof build>>): string =>
    String(result.logs[0]?.message ?? result.logs[0])
  const bad = await build('a.ts', 'worker.ts')
  expect(bad.success).toBe(false)
  expect(message(bad)).toContain('src/worker.ts runs only on the server')
  // A file whose name only starts the same is another file.
  expect((await build('b.ts', 'worker.ts')).success).toBe(true)
  // The adapter names the file (`cloudflare({ worker: 'cf/entry.ts' })`): that one is guarded, and no other.
  const moved = await build('c.ts', 'cf/entry.ts')
  expect(moved.success).toBe(false)
  expect(message(moved)).toContain('src/cf/entry.ts runs only on the server')
  expect((await build('a.ts', 'cf/entry.ts')).success).toBe(true)
  // An adapter with no such file: nothing is guarded.
  expect((await build('a.ts')).success).toBe(true)
  rmSync(dir, { recursive: true, force: true })
})

test('a leading `ctx: &fyrqo::Ctx` is not part of the TypeScript signature', () => {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-crates-ctx-'))
  mkdirSync(join(root, 'src'))
  writeFileSync(join(root, 'Cargo.toml'), '[package]\nname = "edge"\nversion = "0.0.0"\n')
  writeFileSync(
    join(root, 'src', 'lib.rs'),
    `#[fyrqo::export]
pub async fn count(ctx: &fyrqo::Ctx, key: String) -> Result<u32, String> { Ok(0) }
#[fyrqo::export]
pub fn plain(ctx: &Ctx) -> bool { true }
`,
  )
  const [info] = findCrates(root, '.')
  expect(info?.exports.map((e) => [e.name, e.params.map((p) => p.name)])).toEqual([
    ['count', ['key']],
    ['plain', []],
  ])
  expect(rustDts(info ? [info] : [])).toContain(
    'export function count(key: string): Promise<number>',
  )
  rmSync(root, { recursive: true, force: true })
})

test('Data items: attributes with nested brackets and strings, read in linear time', () => {
  const code = `#[derive(Debug, Data)]
#[serde(rename_all = "camelCase")] #[cfg_attr(test, derive(Clone))]
pub struct A { the_x: [u8; 2] }

#[derive(Data)]
#[doc = "a ] and a [ in a string"]
#[serde(rename = "b\\"q")]
struct B(u8);
`
  expect(Object.fromEntries(scanDataTypes(code).map((d) => [d.name, d.ts]))).toEqual({
    A: '{ theX: number[] }',
    B: 'number',
  })
  // Was exponential in the run of `[[]]#[` (minutes at 30).
  const start = performance.now()
  expect(scanDataTypes(`#[${'[[]]#['.repeat(30)}!struct D {}`)).toEqual([])
  expect(performance.now() - start).toBeLessThan(250)
})

test('#[derive(fyrqo::Data)] types read from source equal the derive (shared fixture)', () => {
  const fixtures = join(import.meta.dir, '../../../../crates/fyrqo/tests/fixtures')
  const code = readFileSync(join(fixtures, 'data.rs'), 'utf8').replace(/(^|[^:])\/\/[^\n]*/g, '$1')
  const expected = JSON.parse(readFileSync(join(fixtures, 'data.json'), 'utf8')) as Record<
    string,
    { ts: string }
  >
  const got = Object.fromEntries(scanDataTypes(code).map((d) => [d.name, d.ts]))
  expect(got).toEqual(Object.fromEntries(Object.entries(expected).map(([k, v]) => [k, v.ts])))
})

test('rust.d.ts declares Data types exactly and other crates’ names as unknown', () => {
  const root = crate()
  writeFileSync(
    join(root, 'server', 'src', 'post.rs'),
    `#[derive(serde::Serialize, fyrqo::Data)]
#[serde(rename_all = "camelCase")]
pub struct Post { pub slug: String, pub word_count: u32, pub author: other::Author }

#[fyrqo::export]
pub fn post() -> Post { todo!() }
`,
  )
  const dts = rustDts(findCrates(root, 'server'))
  expect(dts).toContain(
    '  export type Post = { slug: string; wordCount: number; author: Author }\n',
  )
  expect(dts).toContain('  type Author = unknown\n')
  expect(dts).not.toContain('export interface Post')
  expect(dts).toContain('export function post(): Promise<Post>')
})

test('serde rename rules, transparent, generics and visibility in the Data fast path', () => {
  for (const [rule, variant, field] of [
    ['lowercase', 'httpget', 'http_get'],
    ['UPPERCASE', 'HTTPGET', 'HTTP_GET'],
    ['camelCase', 'httpGet', 'httpGet'],
    ['snake_case', 'http_get', 'http_get'],
    ['SCREAMING_SNAKE_CASE', 'HTTP_GET', 'HTTP_GET'],
    ['kebab-case', 'http-get', 'http-get'],
    ['SCREAMING-KEBAB-CASE', 'HTTP-GET', 'HTTP-GET'],
    ['PascalCase', 'HttpGet', 'HttpGet'],
  ] as const) {
    expect(renameVariant('HttpGet', rule)).toBe(rule === 'lowercase' ? 'httpget' : variant)
    expect(renameField('http_get', rule)).toBe(rule === 'lowercase' ? 'http_get' : field)
  }
  const code = `
#[derive(Serialize, Data)]
#[serde(transparent)]
pub struct Wrapper { #[serde(skip)] cache: u8, inner: Vec<u8> }

#[derive(fyrqo::Data)]
pub struct Generic<T> { pub t: T }

#[derive(Serialize)]
pub struct NotData { pub a: u8 }

#[derive(Data)]
#[serde(default)]
pub(crate) struct Settings { pub(crate) r#type: String, #[serde(rename(serialize = "on", deserialize = "x"))] enabled: bool }

#[derive(Data)]
#[serde(tag = "t", rename_all_fields = "camelCase")]
enum Shape { Circle { radius_px: f64 }, #[serde(skip)] Hidden, #[serde(rename = "sq")] Square { side: Cow<'static, str> } }

#[derive(Data)]
pub enum Empty {}

#[derive(Data)]
#[serde(untagged)]
pub enum Loose { A { x: () }, B(std::collections::BTreeMap<String, Box<Wrapper>>, [u8; 2]) }

#[derive(Data)]
pub struct Unit;

#[derive(Data)]
pub struct Nothing {}
`
  const got = Object.fromEntries(scanDataTypes(code).map((d) => [d.name, d.ts]))
  expect(got).toEqual({
    Wrapper: 'number[]',
    Settings: '{ type?: string; on?: boolean }',
    Shape: '{ t: "Circle"; radiusPx: number } | { t: "sq"; side: string }',
    Empty: 'never',
    Loose: '{ x: null } | [Record<string, Wrapper>, number[]]',
    Unit: 'null',
    Nothing: 'Record<string, never>',
  })
  const refs = new Set<string>()
  expect(dataRef('chrono::DateTime<Utc>', refs)).toBe('unknown')
  expect(dataRef("&'a mut std::sync::Arc<Other>", refs)).toBe('Other')
  expect(dataRef('fyrqo::serde_json::Value', refs)).toBe('unknown')
  expect(dataRef('(u8)', refs)).toBe('number')
  expect([...refs]).toEqual(['Other'])
})

test('#[fyrqo::before] and #[fyrqo::after] functions are hooks: found, declared and dispatched', () => {
  const root = crate()
  writeFileSync(
    join(root, 'server', 'src', 'hooks.rs'),
    `use std::sync::Arc;

#[fyrqo::before]
pub async fn tenant(ctx: Arc<fyrqo::Ctx>) -> fyrqo::Result<fyrqo::app::Before> { todo!() }

#[fyrqo::after]
/// Stamps the response.
pub async fn stamp(ctx: Arc<fyrqo::Ctx>, response: fyrqo::Response) -> fyrqo::Result<fyrqo::Response> { todo!() }
`,
  )
  const crates = findCrates(root, 'server')
  const hooks = crates[0]?.exports.filter((e) => e.hook)
  expect(hooks?.map((e) => [e.name, e.hook, e.wrapper])).toEqual([
    ['tenant', 'before', 'my_server::hooks::__fyrqo_export_tenant'],
    ['stamp', 'after', 'my_server::hooks::__fyrqo_export_stamp'],
  ])
  const dts = rustDts(crates)
  expect(dts).toContain("export const tenant: import('fyrqo/server').Before")
  expect(dts).toContain("export const stamp: import('fyrqo/server').After")
  expect(dispatchRs(crates)).toContain(
    '"my_server.tenant" => my_server::hooks::__fyrqo_export_tenant(args).await,',
  )
})

test('#[fyrqo::codec("type")] types are body codecs, found with their type and path (RFC 0031 §6)', () => {
  const root = crate()
  writeFileSync(
    join(root, 'server', 'src', 'codecs.rs'),
    `/// One JSON value per line.
#[fyrqo::codec("application/x-ndjson")]
#[derive(Default)]
pub struct Ndjson;

// #[fyrqo::codec("text/csv")] in a comment is ignored
pub struct NotOne;
`,
  )
  const crates = findCrates(root, 'server')
  expect(crates[0]?.codecs).toEqual([
    { type: 'application/x-ndjson', path: 'my_server::codecs::Ndjson' },
  ])
})

test("a crate's hooks called from the TS runtime: the context goes as JSON, locals or an answer come back", async () => {
  const root = crate()
  writeFileSync(
    join(root, 'server', 'src', 'hooks.rs'),
    '#[fyrqo::before]\npub async fn tenant(ctx: Arc<Ctx>) -> Result<Before> { todo!() }\n#[fyrqo::after]\npub async fn stamp(ctx: Arc<Ctx>, r: Response) -> Result<Response> { todo!() }\n',
  )
  const calls: unknown[] = []
  const answers: Record<string, unknown> = {
    'my_server.tenant': { locals: { tenant: 'acme' }, headers: [['x-tenant', 'acme']] },
    'my_server.stamp': { status: 201, headers: [['x-stamped', 'rust']], body: null },
  }
  const mod = await bridged(findCrates(root, 'server'), (name, args) => {
    calls.push([name, args])
    return answers[name]
  })
  const { tenant, stamp } = mod
  if (!tenant || !stamp) throw new Error('the hooks are not exported')
  const set: [string, string][] = []
  const ctx = {
    request: new Request('http://site.test/es/posts/a', { headers: { 'x-a': '1' } }),
    path: '/posts/a',
    params: { slug: 'a' },
    locals: { user: 'ada' },
    route: { id: '/posts/[slug]' },
    locale: 'en',
    requestId: 'r1',
    setHeader: (k: string, v: string) => set.push([k, v]),
  }
  expect(await tenant(ctx)).toEqual({ locals: { tenant: 'acme' } })
  expect(set).toEqual([['x-tenant', 'acme']])
  expect(calls[0]).toEqual([
    'my_server.tenant',
    [
      {
        method: 'GET',
        url: 'http://site.test/es/posts/a',
        path: '/posts/a',
        headers: [['x-a', '1']],
        params: { slug: 'a' },
        locals: { user: 'ada' },
        route: '/posts/[slug]',
        locale: 'en',
        requestId: 'r1',
      },
    ],
  ])
  // An answer from the hook is the response.
  answers['my_server.tenant'] = { response: { status: 400, headers: [], body: 'Which tenant?' } }
  const refused = await tenant(ctx)
  if (!(refused instanceof Response)) throw new Error('no answer')
  expect([refused.status, await refused.text()]).toEqual([400, 'Which tenant?'])
  // An `after` hook that gives no body back keeps the original's, with its status and headers.
  const stamped = await stamp({ ctx, response: new Response('body', { status: 200 }) })
  if (!(stamped instanceof Response)) throw new Error('no response')
  expect([stamped.status, stamped.headers.get('x-stamped'), await stamped.text()]).toEqual([
    201,
    'rust',
    'body',
  ])
  // The `Err` of a hook is thrown, once the headers it has set are there: an HTTP error as `error()` gives one, an
  // answer with nothing of the original's body, or what failed.
  const moved = { status: 303, headers: [['location', '/login']], body: null }
  const refusals: [given: object, wanted: object][] = [
    [
      { status: 401, message: 'Sign in' },
      { status: 401, message: 'Sign in' },
    ],
    [{ response: moved }, { status: 303, body: null }],
    [{ message: 'the directory is away' }, { message: 'the directory is away' }],
  ]
  for (const [given, wanted] of refusals) {
    set.length = 0
    answers['my_server.tenant'] = { thrown: given, headers: [['x-tenant', 'none']] }
    answers['my_server.stamp'] = { thrown: given }
    for (const call of [() => tenant(ctx), () => stamp({ ctx, response: new Response('body') })]) {
      const caught = await call().catch((e: unknown) => ({ caught: e }))
      expect(caught).toEqual({ caught: expect.objectContaining(wanted) })
    }
    expect(set).toEqual([['x-tenant', 'none']])
  }
})

/** The `rust:my_server` module the TS build makes, its addon a stand-in whose `call` is answered by `answer`. */
async function bridged(
  crates: ReturnType<typeof findCrates>,
  answer: (name: string, args: unknown[]) => unknown,
): Promise<Record<string, (input: unknown) => Promise<unknown>>> {
  const dir = mkdtempSync(join(tmpdir(), 'fyrqo-bridge-'))
  writeFileSync(join(dir, 'entry.ts'), "export * from 'rust:my_server'\n")
  // The addon's interface: `call(name, argsJson)` resolves to the result's JSON.
  writeFileSync(
    join(dir, 'addon.cjs'),
    'exports.call = async (name, args) => JSON.stringify(globalThis.__answer(name, JSON.parse(args)))\n',
  )
  Reflect.set(globalThis, '__answer', answer)
  const out = await Bun.build({
    entrypoints: [join(dir, 'entry.ts')],
    plugins: [
      frameworkResolver(dir),
      rustImportPlugin(crates, { kind: 'addon', file: join(dir, 'addon.cjs') }),
    ],
    target: 'bun',
  })
  const file = join(dir, 'out.mjs')
  writeFileSync(file, (await out.outputs[0]?.text()) ?? '')
  const mod: Record<string, (input: unknown) => Promise<unknown>> = await import(file)
  return mod
}
