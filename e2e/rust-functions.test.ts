/**
 * End-to-end: Rust functions on a host that runs them as WebAssembly, the TypeScript runtime on Cloudflare. Two apps
 * whose crates have the same name are built at the same time, and each Worker is called as Cloudflare calls it. The
 * crate of the second one is the guide's own example.
 */
import { afterAll, afterEach, beforeAll, expect, spyOn, test } from 'bun:test'
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { cloudflareAdapter } from '../packages/fyrqo/src/adapters/cloudflare/index.ts'
import { runCloudflareModules } from '../packages/fyrqo/src/cli/host-modules.ts'
import { CRATE_VERSION, cargoBin } from '../packages/fyrqo/src/cli/rust.ts'
import { linkFyrqo, projects } from '../packages/fyrqo/test/cli/fixtures/app.ts'

const repo = join(import.meta.dir, '..')
const { create, remove } = projects()
afterAll(remove)

/** What the builds need. CI installs wasm-bindgen for the hosts' job. Without it a build stops, as the guide says. */
const tools =
  Bun.which(cargoBin()) !== null &&
  (Bun.which('wasm-bindgen') !== null || existsSync(join(homedir(), '.cargo/bin/wasm-bindgen')))
const guide = readFileSync(join(repo, 'docs/guide/rust-backend.md'), 'utf8')
const example =
  /```rust title="server\/src\/lib\.rs"\n(#\[cfg\(.*\)\]\nfyrqo_worker::bindings![\s\S]*?)```/.exec(
    guide,
  )?.[1] ?? ''

const crate = (dependencies: string): string => `[package]
name = "app-server"
version = "0.0.0"
edition = "2024"

[dependencies]
fyrqo = { version = "${CRATE_VERSION}", default-features = false }
${dependencies}

[workspace]
`
const APP = {
  'package.json': '{"name":"edge","private":true}',
  'fyrqo.config.ts': `import { cloudflareAdapter } from 'fyrqo/adapters/cloudflare'
export default { adapter: cloudflareAdapter() }
`,
  'src/routes/+page.tsx': 'export default () => <h1>Edge</h1>\n',
}
const CLOCK = {
  ...APP,
  // What asks for an operating system is left out of a build for these hosts, as its error says.
  'server/Cargo.toml': crate(`chrono = "0.4"
js-sys = "0.3"

[target.'cfg(not(target_arch = "wasm32"))'.dependencies]
native = { path = "../native" }`),
  'native/Cargo.toml': crate('').replace('app-server', 'native').replace('[workspace]', ''),
  'native/src/lib.rs': `#[cfg(target_arch = "wasm32")]
compile_error!("not for WebAssembly");
#[fyrqo::export]
pub fn threads() -> usize { std::thread::available_parallelism().map_or(1, usize::from) }
`,
  'src/routes/api/echo/+server.ts': `import { json } from 'fyrqo/server'
import { echo } from 'rust:app-server'
const sent = (value: unknown) => echo(value).catch(String)
export const GET = async () =>
  json([await sent({ a: [-0, 1.5], b: undefined }), await sent({ tags: new Set() }), await sent([Number.NaN])])
`,
  'server/src/lib.rs': `#[fyrqo::api(GET, "/api/items/[id]")]
pub fn item(id: usize) -> u32 { [10, 20, 30][id] }

#[fyrqo::api(GET, "/api/now")]
pub fn now(ctx: &fyrqo::Ctx) -> Vec<f64> { vec![chrono::Utc::now().timestamp_millis() as f64, ctx.platform.now_ms()] }

#[fyrqo::api(GET, "/api/encoded")]
pub fn encoded(text: &str) -> String { js_sys::encode_uri_component(text).into() }

#[fyrqo::api(GET, "/api/waits")]
pub async fn waits(ctx: &fyrqo::Ctx) -> bool { ctx.platform.sleep(1).await; true }

#[fyrqo::api(GET, "/api/sold/[id]", status = 201)]
pub fn sold(ctx: &fyrqo::Ctx, id: u32) -> fyrqo::Result<String> {
    if id > 2 { return Err(fyrqo::error(404, "No such item")) }
    Ok(format!("{} {}", ctx.method, ctx.url.pathname))
}

#[cfg(not(target_arch = "wasm32"))]
#[fyrqo::api(GET, "/api/place")]
pub fn place() -> usize { native::threads() }

#[cfg(target_arch = "wasm32")]
#[fyrqo::api(GET, "/api/place")]
pub fn place() -> &'static str { "the edge" }

#[fyrqo::export]
pub fn echo(value: fyrqo::serde_json::Value) -> fyrqo::serde_json::Value { value }
`,
}
const VISITS = {
  ...APP,
  'wrangler.jsonc': '{ "name": "visits", "kv_namespaces": [{ "binding": "KV", "id": "0" }] }',
  'server/Cargo.toml': crate(
    `[target.'cfg(target_arch = "wasm32")'.dependencies]\nfyrqo-worker = "${CRATE_VERSION}"`,
  ),
  'server/src/lib.rs': example,
  'src/routes/api/visits/+server.ts': `import { json } from 'fyrqo/server'
import { visits } from 'rust:app-server'
export const GET = async () => json(await visits('/'))
`,
}

type Ask = (path: string) => Promise<[status: number, body: unknown]>
let clock: Ask
let visits: Ask

/** Builds an app as its author does, and gives what asks its Worker. */
async function worker(files: Record<string, string>): Promise<Ask> {
  const root = linkFyrqo(create(files))
  // The versions of this repository, so that the wasm-bindgen CI installs is the one the crates ask for.
  mkdirSync(join(root, '.fyrqo/wasm'), { recursive: true })
  copyFileSync(join(repo, 'Cargo.lock'), join(root, '.fyrqo/wasm/Cargo.lock'))
  for (const command of ['sync', 'build']) {
    const fyrqo = Bun.spawn([process.execPath, 'node_modules/fyrqo/bin/fyrqo.ts', command], {
      cwd: root,
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const said = await Promise.all([fyrqo.stdout, fyrqo.stderr].map((s) => new Response(s).text()))
    expect(await fyrqo.exited, said.join('')).toBe(0)
  }
  const { default: built } = await import(join(root, 'dist/cloudflare/worker/index.js'))
  const env = { ASSETS: { fetch: async () => new Response(null, { status: 404 }) } }
  const context = { waitUntil() {}, passThroughOnException() {} }
  return async (path) => {
    const request = new Request(new URL(path, 'https://app.example'))
    const response: Response = await built.fetch(request, env, context)
    return [response.status, await response.json()]
  }
}

const log = spyOn(console, 'error').mockImplementation(() => {})
const logged = (): string => log.mock.calls.flat().map(String).join('\n')
afterEach(() => log.mockClear())
afterAll(() => log.mockRestore())

beforeAll(async () => {
  if (!tools) return
  // Bun has none of Cloudflare's own modules. `fyrqo preview` gives the Worker empty ones, as here.
  runCloudflareModules({ adapter: cloudflareAdapter() })
  ;[clock, visits] = await Promise.all([worker(CLOCK), worker(VISITS)])
}, 900_000)

const wrong = {
  type: 'about:blank',
  title: 'Internal Server Error',
  status: 500,
  detail: 'Something went wrong',
  message: 'Something went wrong',
}

test.skipIf(!tools)('a panic answers its own request, and the next one goes on', async () => {
  expect(await clock('/api/items/1')).toEqual([200, 20])
  expect(await clock('/api/items/7')).toEqual([500, wrong])
  expect(logged()).toMatch(
    /app_server\.item panicked at .*lib\.rs:2:\d+:\\nindex out of bounds: the len is 3 but the index is 7/,
  )
  expect(await clock('/api/items/2')).toEqual([200, 30])
  const three = await Promise.all(['0', '9', '1'].map((id) => clock(`/api/items/${id}`)))
  expect(three).toEqual([
    [200, 10],
    [500, wrong],
    [200, 20],
  ])
})

test.skipIf(!tools)('an argument that JSON has no form for is an error', async () => {
  const refused = (why: string) =>
    `TypeError: echo: argument 1 ${why} and cannot go to Rust: pass plain data`
  expect(await clock('/api/echo')).toEqual([
    200,
    [
      { a: [0, 1.5] },
      refused('has `tags`, which is of the class Set,'),
      refused('has `0`, which is NaN,'),
    ],
  ])
})

test.skipIf(!tools)('a crate gets what it needs of JavaScript, also after a panic', async () => {
  const text = 'über/日本?'
  const encoded = `/api/encoded?text=${encodeURIComponent(text)}`
  const times = async (): Promise<number[]> => {
    const [, now] = await clock('/api/now')
    return Array.isArray(now) ? now.map((ms) => Math.abs(ms - Date.now())) : []
  }
  for (const id of [1, 9]) {
    await clock(`/api/items/${id}`)
    expect(await clock(encoded)).toEqual([200, encodeURIComponent(text)])
    const [chrono = Number.NaN, context = Number.NaN] = await times()
    expect(chrono).toBeLessThan(10_000)
    expect(context).toBeLessThan(10_000)
  }
})

test.skipIf(!tools)(
  'the build has the functions for WebAssembly, and not those for a system',
  async () => {
    expect(await clock('/api/place')).toEqual([200, 'the edge'])
  },
)

test.skipIf(!tools)('an endpoint has its request, a status and an answer of its own', async () => {
  expect(await clock('/api/sold/1')).toEqual([201, 'GET /api/sold/1'])
  expect(await clock('/api/sold/3')).toEqual([
    404,
    expect.objectContaining({ detail: 'No such item' }),
  ])
})

test.skipIf(!tools)('a function that waits for a timer fails, and says why', async () => {
  expect(await clock('/api/waits')).toEqual([500, wrong])
  expect(logged()).toContain('app_server.waits waits for a timer, a request or a store')
  expect(await clock('/api/items/0')).toEqual([200, 10])
})

test.skipIf(!tools)("the guide's example with a Worker's bindings answers", async () => {
  expect(example).toContain('pub async fn visits(')
  expect(await visits('/api/visits')).toEqual([200, 0])
})
