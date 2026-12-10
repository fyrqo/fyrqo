import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dispatchRs, findCrates, rustDts, rustToTs, workerClientGuard } from '../src/crates.ts'
import { scanDataTypes } from '../src/data-types.ts'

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
  const { lockedVersion, workerCrate } = await import('../src/rust.ts')
  const files = workerCrate(
    '/repo/crates',
    [
      {
        package: 'my-server',
        dir: '/app/server',
        worker: { scheduled: [], queues: [], objects: [] },
      } as never,
    ],
    { manifest: '/d/manifest.json', options: '/d/options.json', channels: '/d/channels.json' },
  )
  expect(files['Cargo.toml']).toContain('crate-type = ["cdylib"]')
  expect(files['Cargo.toml']).toContain('fyrqo-worker = { path = "/repo/crates/fyrqo-worker" }')
  expect(files['Cargo.toml']).toContain('"my-server" = { path = "/app/server" }')
  // The workers-rs version and features come from the defaults, not the generator.
  expect(files['Cargo.toml']).toContain(
    'worker = { version = "0.9", features = ["http", "d1", "queue"] }',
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
  const { CRATE_VERSION, fyrqoDep } = await import('../src/rust.ts')
  const cargo = readFileSync(join(import.meta.dir, '..', '..', '..', 'Cargo.toml'), 'utf8')
  const workspace = /\[workspace\.package\][^[]*?version = "([^"]+)"/.exec(cargo)?.[1]
  expect(workspace).toBe(CRATE_VERSION)
  expect(fyrqoDep('fyrqo', undefined)).toBe(`"=${CRATE_VERSION}"`)
})

test('local fyrqo crates are patched in for the app crates that ask crates.io', async () => {
  const { patchSection } = await import('../src/crates.ts')
  const { cargoToml } = await import('../src/rust.ts')
  expect(patchSection('"=0.1.0"', 1)).toBe('')
  expect(patchSection('{ path = "/c/fyrqo" }', 0)).toBe('')
  const toml = cargoToml('app', '/c', [
    { package: 'my-server', dir: '/a/server', exports: [] } as never,
  ])
  expect(toml).toContain('[patch.crates-io]\nfyrqo = { path = "/c/fyrqo" }')
})

test('workerClientGuard: an island importing src/worker.ts fails the client build', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fyrqo-worker-guard-'))
  mkdirSync(join(dir, 'src', 'islands'), { recursive: true })
  writeFileSync(join(dir, 'src', 'worker.ts'), 'export const SECRET = 1\n')
  writeFileSync(
    join(dir, 'src', 'islands', 'a.ts'),
    "import { SECRET } from '../worker'\nconsole.log(SECRET)\n",
  )
  writeFileSync(
    join(dir, 'src', 'islands', 'b.ts'),
    "import { x } from './workers'\nconsole.log(x)\n",
  )
  writeFileSync(join(dir, 'src', 'islands', 'workers.ts'), 'export const x = 1\n')
  const build = (file: string) =>
    Bun.build({
      entrypoints: [join(dir, 'src', 'islands', file)],
      plugins: [workerClientGuard(join(dir, 'src', 'worker.ts'))],
      throw: false,
    })
  const bad = await build('a.ts')
  expect(bad.success).toBe(false)
  expect(String(bad.logs[0]?.message ?? bad.logs[0])).toContain('runs in the Cloudflare Worker')
  expect((await build('b.ts')).success).toBe(true)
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

test('#[derive(fyrqo::Data)] types read from source equal the derive (shared fixture)', () => {
  const fixtures = join(import.meta.dir, '../../../crates/fyrqo/tests/fixtures')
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
