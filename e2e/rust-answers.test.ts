/**
 * End-to-end: what a visitor gets of the app's Rust functions, of an answer that cannot be sent as the app wrote it, and
 * of a request that a step of it ends, on the TypeScript server (Bun, the crate as an addon) and on the Rust server. The
 * same app is built for each, and both get the same requests.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { join } from 'node:path'
import type { Subprocess } from 'bun'
import { CRATE_VERSION, cargoBin } from '../packages/fyrqo/src/cli/rust.ts'
import { linkFyrqo, projects } from '../packages/fyrqo/test/cli/fixtures/app.ts'
import { type LocalServer, startLocal } from '../scripts/local-server.ts'
import { HANDLER_FILES, STANDARD_PATHS } from './fixtures/duoryn-handlers.ts'

const { create, remove } = projects()
const cargo = Bun.which(cargoBin()) !== null

/** A step of a request: it sets a header and a cookie, and ends the request as the address says (`?late=redirect`). */
const step = (name: string): string => `
  ctx.setHeader('x-${name}', '1')
  ctx.cookies.set('${name}', '1')
  const ${name} = ctx.url.searchParams.get('${name}')
  if (${name} === 'error') throw error(404, 'gone')
  if (${name} === 'fail') throw new Error('broken')
  if (${name} === 'redirect') throw redirect('/')`
const STEPS = ['first', 'hook', 'route', 'after', 'late']

/** A table as an app keeps one in its code. `unit` is a constant there. */
const STOCK = Array.from({ length: 5000 }, (_, id) => ({
  id,
  sku: `A-${id}`,
  name: `Shelf "${id}" é`,
  price: id / 4,
  tags: ['new', null],
  unit: 'kg',
}))
const TOWNS = { towns: [{ name: 'Zürich', 'post code': 8001 }], updated: '2026-12-24' }
/** An export writes each row of the table for each of these. */
const PARTS = 'abcdefghijklmnopqrst'
/** The ways to give a button a handler that is not written out as a function. */
const HANDLERS = {
  chosen: 'props.readonly ? undefined : () => count.value++',
  allowed: '!props.readonly && (() => count.value++)',
  made: 'later(() => count.value++, 200)',
  bound: 'go.bind(null, 1)',
  given: 'props.onClick ?? (() => {})',
}

const APP = {
  ...HANDLER_FILES,
  'package.json': '{"name":"answers","private":true}',
  'fyrqo.config.ts': `export default {
  portable: true,
  rust: { release: false },
  headers: { '/*': { 'x-town': 'Zürich' } },
}
`,
  'server/Cargo.toml': `[package]
name = "app-server"
version = "0.0.0"
edition = "2024"

[dependencies]
fyrqo = { version = "${CRATE_VERSION}", default-features = false }
shared = { path = "../shared", features = ["greet"] }

[workspace]
`,
  // A crate beside the app's own, which uses it by its path. One of its functions needs a feature that the app asks for.
  'shared/Cargo.toml': `[package]
name = "shared"
version = "0.0.0"
edition = "2021"

[features]
greet = []

[dependencies]
fyrqo = { version = "${CRATE_VERSION}", default-features = false }
`,
  'shared/src/lib.rs': `#[cfg(feature = "greet")]
#[fyrqo::export]
pub fn greet(name: String) -> String { format!("hello {name}") }

#[cfg(target_arch = "wasm32")]
#[fyrqo::export]
pub fn place() -> &'static str { "wasm" }

#[cfg(not(target_arch = "wasm32"))]
#[fyrqo::export]
pub fn place() -> &'static str { "native" }
`,
  'server/src/lib.rs': `use fyrqo::{Ctx, Response, Result, app::Before};
use std::sync::Arc;

#[fyrqo::before]
pub async fn note(ctx: Arc<Ctx>) -> Result<Before> {
    ctx.set_header("x-note", ctx.header("x-note").unwrap_or("none"));
    Ok(Before::Next(fyrqo::Value::Undefined))
}

#[fyrqo::before]
pub async fn two_cookies(ctx: Arc<Ctx>) -> Result<Before> {
    ctx.set_cookie("second", "2", &fyrqo::Value::Undefined);
    ctx.set_cookie("third", "3", &fyrqo::Value::Undefined);
    Ok(Before::Next(fyrqo::Value::Undefined))
}

#[fyrqo::after]
pub async fn passed(_ctx: Arc<Ctx>, response: Response) -> Result<Response> { Ok(response) }

/// Ends the request in each way a hook can, when the address says so: \`?guard=redirect\`.
fn ended(ctx: &Ctx, step: &str) -> Result<()> {
    Err(match ctx.query(step).as_deref() {
        Some("refuse") => fyrqo::error(401, "Sign in"),
        Some("missing") => fyrqo::not_found(),
        Some("redirect") => fyrqo::redirect("/login", 303),
        Some("answer") => fyrqo::Error::Response(fyrqo::text("closed today", 403)),
        Some("late") => fyrqo::Error::Timeout,
        Some("fail") => fyrqo::other("the sign-in service is away"),
        _ => return Ok(()),
    })
}

#[fyrqo::before]
pub async fn guard(ctx: Arc<Ctx>) -> Result<Before> {
    ctx.set_header("x-guard", "1");
    ended(&ctx, "guard")?;
    Ok(Before::Next(fyrqo::Value::Undefined))
}

#[fyrqo::after]
pub async fn seal(ctx: Arc<Ctx>, response: Response) -> Result<Response> {
    ended(&ctx, "seal")?;
    Ok(response)
}

#[fyrqo::api(GET, "/api/panics")]
pub fn panics() -> String { panic!("no shelf 7") }

#[fyrqo::export]
pub fn row(id: u32) -> Result<String, String> {
    if id == 1 { Ok("one".into()) } else { Err(format!("db.internal has no row {id}")) }
}

#[fyrqo::api(GET, "/api/rows/[id]")]
pub fn rows(id: u32) -> Result<String, String> { row(id) }

/// Keeps its thread for so long, as a computation or a file does.
#[fyrqo::export]
pub fn hold(ms: u32) -> u32 {
    std::thread::sleep(std::time::Duration::from_millis(ms.into()));
    ms
}

/// Rests, and gives how long that was.
#[fyrqo::export]
pub async fn rest(ctx: &Ctx, ms: u32) -> f64 {
    let start = ctx.platform.now_ms();
    ctx.platform.sleep(ms.into()).await;
    ctx.platform.now_ms() - start
}

/// Writes \`file\` in the folder \`NOTES\` names, after the answer.
#[fyrqo::export]
pub fn write_later(ctx: &Ctx, file: String, ms: u32) -> bool {
    let Some(folder) = ctx.platform.env("NOTES") else { return false };
    let platform = ctx.platform.clone();
    ctx.platform.wait_until(Box::pin(async move {
        platform.sleep(ms.into()).await;
        let _ = std::fs::write(std::path::Path::new(&folder).join(file), "done");
    }));
    true
}
`,
  'src/heard.ts': `let heard: string[] = []
export function hear(line: string) { heard = [...heard, line] }
export function all() { return heard }
`,
  'src/hooks.ts': `import { type After, error, type Handle, type HandleError, redirect, type RequestContext } from 'fyrqo/server'
import { hear } from './heard.ts'
export const handle: Handle = async ({ ctx, resolve }) => {
  if (!ctx.url.pathname.startsWith('/ends')) return resolve(ctx)${step('first')}
  const response = await resolve(ctx)${step('late')}
  return late === 'locals' ? new Response(String(ctx.locals.who)) : response
}
async function hooked(ctx: RequestContext) {
  if (!ctx.url.pathname.startsWith('/ends')) return${step('hook')}
  return { locals: { who: 'ada' } }
}
export const before = [hooked]
const last: After = async ({ ctx, response }) => {
  if (ctx.url.pathname === '/api/panics') response.headers.set('x-last', '1')
  if (!ctx.url.pathname.startsWith('/ends')) return response${step('after')}
  return response
}
export const after = [last]
export const handleError: HandleError = ({ error, ctx, status, where }) => {
  hear(\`\${where} \${status} \${ctx.url.pathname} \${String(error)}\`)
}
`,
  'src/routes/api/heard/+server.ts': `import { json } from 'fyrqo/server'
import { all } from '../../../heard.ts'
export const GET = () => json(all())
`,
  'src/routes/api/called/[id]/+server.ts': `import { json, type RequestContext } from 'fyrqo/server'
import { row } from 'rust:app-server'
export const GET = async (ctx: RequestContext) => json({ row: await row(Number(ctx.params.id)) })
`,
  'src/routes/api/caught/[id]/+server.ts': `import { json, type RequestContext } from 'fyrqo/server'
import { row } from 'rust:app-server'
export const GET = async (ctx: RequestContext) => {
  try {
    return json({ row: await row(Number(ctx.params.id)) })
  } catch (e) {
    const { name, message, status = 'none' } = e as Error & { status?: number }
    return json({ name, message, status })
  }
}
`,
  'src/routes/api/shared/[name]/+server.ts': `import { json, type RequestContext } from 'fyrqo/server'
import { greet, place } from 'rust:shared'
export const GET = async (ctx: RequestContext) => json([await greet(ctx.params.name), await place()])
`,
  'src/routes/api/rest/+server.ts': `import { json } from 'fyrqo/server'
import { rest } from 'rust:app-server'
export const GET = async () => {
  const ms = await rest(30)
  return json(ms > 25 && ms < 5000)
}
`,
  'src/routes/api/held/[ms]/+server.ts': `import { json, type RequestContext } from 'fyrqo/server'
import { hold } from 'rust:app-server'
export const GET = async (ctx: RequestContext) => json(await hold(Number(ctx.params.ms)))
`,
  'src/routes/api/later/[file]/+server.ts': `import { json, type RequestContext } from 'fyrqo/server'
import { write_later } from 'rust:app-server'
export const GET = async (ctx: RequestContext) =>
  json(await write_later(ctx.params.file, Number(ctx.url.searchParams.get('ms'))))
`,
  // Sends what the request says, in each way an app has, through the hooks of the crate.
  'src/routes/api/sent/+server.ts': `import { json, redirect, type RequestContext } from 'fyrqo/server'
import { note, passed } from 'rust:app-server'
export const before = [note]
export const after = [passed]
export const POST = async (ctx: RequestContext) => {
  const { way, name, value } = (await ctx.request.json()) as Record<string, string>
  if (way === 'redirect') return redirect(value)
  if (way === 'json') return json('ok', { headers: { [name]: value } })
  if (way === 'pairs') return new Response('ok', { headers: [[name, value]] })
  if (way === 'status') return new Response('ok', { status: Number(value) })
  if (way === 'cookie') ctx.cookies.set(name, 'ok', { path: value })
  else ctx.setHeader(name, value)
  return json('ok')
}
`,
  'src/routes/api/guarded/+server.ts': `import { json } from 'fyrqo/server'
import { guard, seal } from 'rust:app-server'
export const before = [guard]
export const after = [seal]
export const GET = () => json('inside')
`,
  'src/routes/api/cookies/+server.ts': `import { json, type RequestContext } from 'fyrqo/server'
import { two_cookies } from 'rust:app-server'
async function first(ctx: RequestContext) { ctx.cookies.set('first', '1', { domain: '' }) }
export const before = [first, two_cookies]
export const GET = async (ctx: RequestContext) => {
  ctx.setHeader('Set-Cookie', 'fourth=4')
  ctx.setHeader('set-cookie', 'fifth=5')
  return json('ok')
}
`,
  'src/routes/ends/+layout.tsx': `import type { RequestContext } from 'fyrqo/server'
export async function loader(ctx: RequestContext) {
  if (ctx.url.searchParams.get('kept')) ctx.setHeader('cache-control', 'public, max-age=60')
  return {}
}
export default ({ children }) => <main>{children}</main>
`,
  'src/routes/ends/page/+page.tsx': `import { error, redirect, type RequestContext } from 'fyrqo/server'
export async function loader(ctx: RequestContext) {${step('route')}
  return {}
}
export default () => <h1>Page</h1>
`,
  'src/routes/ends/streamed/+page.tsx': `import { Await } from 'fyrqo'
import { defer, error, redirect, type RequestContext, sleep } from 'fyrqo/server'
export async function loader(ctx: RequestContext) {${step('route')}
  return { late: defer(sleep(5, 'late')) }
}
export default ({ data }) => <h1><Await value={data.late} fallback={<i>wait</i>}>{(v) => <b>{v}</b>}</Await></h1>
`,
  'src/routes/ends/api/+server.ts': `import { error, json, redirect, type RequestContext } from 'fyrqo/server'
export const rules = { cache: 'public, max-age=5' }
export async function GET(ctx: RequestContext) {${step('route')}
  return json('ok')
}
`,
  'src/stock.ts': `const KG = 'kg'
export const STOCK = ${JSON.stringify(STOCK).replaceAll('"unit":"kg"', '"unit":KG')}
`,
  'src/towns.json': JSON.stringify(TOWNS),
  'src/routes/api/stock/+server.ts': `import { json } from 'fyrqo/server'
import { STOCK } from '../../../stock.ts'
import places, { towns } from '../../../towns.json'
export const GET = () => json({ stock: STOCK, value: STOCK.reduce((sum, row) => sum + row.price, 0), places, towns })
`,
  'src/routes/api/export/+server.ts': `import { STOCK } from '../../../stock.ts'
export const GET = () => {
  let csv = 'id;part;name\\n'
  for (const row of STOCK) for (const part of '${PARTS}') csv += row.id + ';' + part + ';' + row.name + '\\n'
  return new Response(csv, { headers: { 'content-type': 'text/csv' } })
}
`,
  'src/routes/api/grown/+server.ts': `import { json, type RequestContext } from 'fyrqo/server'
async function size(text: string) { return text.length }
export async function GET(ctx: RequestContext) {
  let text = 'a'
  try {
    for (const row of [1, 2, 3]) {
      text += await size(text)
      text += text
      ctx.defer(size(text))
      if (row === 2) throw new Error('enough')
    }
  } catch { text += '!' }
  return json([text, await Promise.all([size(text), size(text)])])
}
`,
  'src/routes/api/query/+server.ts': `import { json, type RequestContext } from 'fyrqo/server'
const page = (params: URLSearchParams): number => Number(params.get('page') ?? 1)
export function GET(ctx: RequestContext<'/api/query'>) {
  const { searchParams, pathname } = new URL(ctx.request.url)
  const next = new URLSearchParams(searchParams)
  next.set('page', String(page(ctx.url.searchParams) + 1))
  next.delete('drop')
  const named: string[] = []
  searchParams.forEach((value, name) => { named.push(name + '=' + value) })
  for (const [name] of ctx.url.searchParams) named.push(name)
  return json({ pathname, next: \`?\${next}\`, named, all: Object.fromEntries(searchParams), tags: searchParams.getAll('tag'), size: searchParams.size, has: ctx.url.searchParams.has('tag') })
}
`,
  'src/routes/api/address/+server.ts': `import { json, type RequestContext } from 'fyrqo/server'
export const GET = (ctx: RequestContext) => json([ctx.url.href.slice(ctx.url.origin.length), ctx.url.search])
`,
  'src/components/Buttons.tsx': `import { signal } from 'fyrqo'
const later = (fn: () => void, _ms: number) => fn
const go = (n: number) => n
function Button(props) { return <button type="button" onClick={props.onClick}>{props.label}</button> }
export default function Buttons(props) {
  const count = signal(props.start)
  return <div><p>Count {count.value}</p>${Object.entries(HANDLERS)
    .map(([label, handler]) => `<Button label="${label}" onClick={${handler}} />`)
    .join('')}</div>
}
`,
  'src/routes/logged/+page.tsx': `import type { RequestContext } from 'fyrqo/server'
import Buttons from '../../components/Buttons.tsx'
export async function loader(ctx: RequestContext) {
  const name = ctx.url.searchParams.get('name')
  console.log('logged:', name, 1.5, true, null)
  console.info('logged: %s has %d', name, 3, 'more')
  console.debug('logged:', JSON.stringify({ name, list: [1, 'a'] }))
  console.warn('logged: warn', name)
  console.error('logged: error', name)
  return { name }
}
export default ({ data }) => <main title={'\\u2068' + data.name + '\\u2069'}><Buttons start={3} /></main>
`,
  // Names that differ in letters which Rust does not have, or in what the compiler puts behind a name.
  'src/stores/named.ts': `import { signal } from 'fyrqo'
import { defineStore } from 'fyrqo/store'
export const $s = defineStore('dollar', () => { const $a = signal(1); const _da = signal(2); return { $a, _da, get a$() { return $a.value }, get a_d() { return _da.value } } })
export const _ds = defineStore('plain', () => { const y__setup = () => 3; return { y__setup } })
export const _ds__l_y = defineStore('part', () => { const n = signal(4); return { n } })
`,
  'src/components/Named.tsx': `import { signal } from 'fyrqo'
export function Named(props) { const $n = signal(props.$n); const _dn = signal(props._dn); return <button type="button" onClick={() => $n.value++}>{$n.value}-{_dn.value}</button> }
export function Named__body(props) { const n = signal(props.n); return <button type="button" onClick={() => n.value++}>body {n.value}</button> }
`,
  'src/routes/named/+page.tsx': `import { useStore } from 'fyrqo/store'
import { Named, Named__body } from '../../components/Named.tsx'
import { $s, _ds, _ds__l_y } from '../../stores/named.ts'
let turn = 5
let turn_init = [6].map((n) => n)
const Row$ = (props) => <li>{props.of}</li>
const Row_d = (props) => <li>row {props.of}</li>
export const loader = () => ({ $n: 1, _dn: 2, turns: [turn, ...turn_init] })
export default ({ data }) => {
  const $d = useStore($s)
  const _dd = useStore(_ds)
  const part = useStore(_ds__l_y)
  return <main>
    <p>{$d.$a.value} {$d._da.value} {$d.a$} {$d.a_d} {_dd.y__setup()} {part.n.value}</p>
    <Named $n={data.$n} _dn={data._dn} /><Named__body n={7} />
    <ul>{data.turns.map(($t, _dt) => [<Row$ of={$t} />, <Row_d of={_dt} />])}</ul>
  </main>
}
`,
  // Promises that a page shows, alone and in lists. The later ones are ready first.
  'src/load.ts': `import { sleep } from 'fyrqo/server'
export async function load(id: number) { await sleep(30 - 5 * id); return 'n' + id }
`,
  'src/routes/listed/late/+page.tsx': `import { Await } from 'fyrqo'
import { load } from '../../../load.ts'
export default () => <p><Await value={load(2)} fallback={<i>{load(6)}</i>}>{(v) => [v, load(3)]}</Await></p>
`,
  'src/routes/listed/+page.tsx': `import { For, Show } from 'fyrqo'
import { load } from '../../load.ts'
const Rows = (props) => props.ids.map((id) => load(id))
export const loader = () => ({ ids: [1, 2, 3], lists: [[1], [2, 3]], user: 4, nobody: null })
export default ({ data }) => <main>
  <p>{load(1)}</p>
  <ul>{data.ids.map((id) => load(id))}</ul>
  <ul>{data.ids.filter((id) => id > 1).map((id) => { const n = id * 2; return n > 4 ? load(n) : null })}</ul>
  <ul>{data.user && data.ids?.map((id) => data.user && load(id))}</ul>
  <ul>{data.lists.map((ids) => ids.map((id) => [id, load(id)]))}</ul>
  <ul>{[load(1), ...data.ids.flatMap((id) => [load(id)])]}</ul>
  <For each={data.ids}>{(id) => load(id)}</For>
  <Show when={data.user}>{(user) => load(user)}</Show>
  <Show when={data.nobody} fallback={load(5)}>{(user) => load(user)}</Show>
  <Rows ids={data.ids} />
</main>
`,
  // Parts that show rows, or fail, once they have what they wait for, each with another part after it.
  'src/routes/listed/rows/+page.tsx': `import { Await, ErrorBoundary, For } from 'fyrqo'
import { load } from '../../../load.ts'
const Row = (props) => <li>{props.text}</li>
async function Own(props) { const text = await load(props.id); return <li>own {text}</li> }
async function Side() { const text = await load(5); return <b>{text}</b> }
async function Fails() { const text = await load(4); throw new Error(text) }
const both = async () => [await load(1), await load(2)]
export default () => <main>
  <ul><Await value={both()}>{(all) => <For each={all}>{(text) => <Row text={text} />}</For>}</Await></ul>
  <Side />
  <ul><Await value={both()}>{(all) => all.map((text, i) => <Own id={i} />)}</Await></ul>
  <Side />
  <ErrorBoundary fallback={<i>gone</i>}><Fails /></ErrorBoundary>
  <ErrorBoundary fallback={(e) => <i>{e.message}</i>}><p>shown</p><Fails /></ErrorBoundary>
  <Side />
</main>
`,
  // An async component that shows what waits itself, in an async layout.
  'src/routes/listed/nested/+layout.tsx': `import { load } from '../../../load.ts'
export default async function Around(props) { const by = await load(1); return <main title={by}>{props.children}</main> }
`,
  'src/routes/listed/nested/+page.tsx': `import { Await, ErrorBoundary, For, Suspense } from 'fyrqo'
import { load } from '../../../load.ts'
async function Own(props) { const text = await load(props.id); return <li>{text}</li> }
async function Deep(props) { const text = await load(props.id); return <ul title={text}><Own id={props.id + 1} /></ul> }
async function Fails() { const text = await load(4); throw new Error(text) }
export default async function Nested() {
  const head = <Own id={5} />
  const title = await load(1)
  return <article>
    <h1>{title}</h1>{head}<p>{load(2)}</p>
    <Await value={load(3)}>{(text) => <b>{text}</b>}</Await>
    <For each={[1, 2]}>{(id) => <Own id={id} />}</For>
    <Deep id={3} />
    <ErrorBoundary fallback={(e) => <i>{e.message}</i>}><Fails /></ErrorBoundary>
    <Suspense fallback={<i>wait</i>}><Own id={-9} /></Suspense>
    <select value="n2"><option>{load(1)}</option><option>{load(2)}</option></select>
  </article>
}
`,
  // Files whose paths differ only in characters that no Rust name has.
  'src/routes/+page.tsx': 'export default () => <h1>root</h1>\n',
  'src/routes/日本/+page.tsx': 'export default () => <h1>日本</h1>\n',
  'src/routes/中国/+page.tsx': 'export default () => <h1>中国</h1>\n',
  'src/routes/rows/[id]/+page.tsx': `import type { PageProps } from 'fyrqo'
import type { RequestContext } from 'fyrqo/server'
import { row } from 'rust:app-server'
export const loader = async (ctx: RequestContext) => ({ row: await row(Number(ctx.params.id)) })
export default ({ data }: PageProps<'/rows/[id]'>) => <h1>{data.row}</h1>
`,
}

interface Server extends LocalServer<Subprocess<'ignore', 'pipe', 'pipe'>> {
  /** The app's folder, which its functions write to. */
  cwd: string
  /** What it printed so far, and where. */
  printed: string
  wrote: { stdout: string; stderr: string }
}
/** The TypeScript server, then the Rust server. */
let servers: Server[] = []

/** Builds the app with `build`, and starts it with `command`. */
async function serve(build: string[], ...command: string[]): Promise<Server> {
  const cwd = linkFyrqo(create(APP))
  const cli = [process.execPath, 'node_modules/fyrqo/bin/fyrqo.ts', 'build', ...build]
  const built = Bun.spawn(cli, { cwd, stdout: 'pipe', stderr: 'pipe' })
  const said = await Promise.all([built.stdout, built.stderr].map((s) => new Response(s).text()))
  expect(await built.exited, said.join('')).toBe(0)
  const wrote = { stdout: '', stderr: '' }
  const keep = async (
    to: keyof typeof wrote,
    stream: ReadableStream<Uint8Array>,
  ): Promise<void> => {
    const text = new TextDecoder()
    for await (const chunk of stream) wrote[to] += text.decode(chunk, { stream: true })
  }
  const started = await startLocal(
    command.join(' '),
    (port) => {
      // One thread for the crate's functions, as on a machine with one processor: the server's own on Rust, and one of
      // the addon beside JavaScript's.
      const threads = { FYRQO_WORKERS: '1', TOKIO_WORKER_THREADS: '1' }
      const own = { NODE_ENV: undefined, ...threads, NOTES: cwd, PORT: String(port) }
      const env = { ...process.env, ...own }
      const proc = Bun.spawn(command, { cwd, env, stdout: 'pipe', stderr: 'pipe' })
      void keep('stdout', proc.stdout)
      void keep('stderr', proc.stderr)
      return proc
    },
    '/api/heard',
  )
  return {
    ...started,
    cwd,
    wrote,
    get printed() {
      return wrote.stdout + wrote.stderr
    },
  }
}

beforeAll(async () => {
  if (cargo)
    servers = await Promise.all([
      serve([], process.execPath, 'dist/index.js'),
      serve(['--runtime', 'rust'], 'dist/server/app'),
    ])
}, 900_000)
afterAll(async () => {
  for (const { proc } of servers) {
    proc.kill()
    await proc.exited
  }
  remove()
})

/** Asks both servers. They have to agree, and that answer comes back. */
async function both<T>(what: string, ask: (origin: string) => Promise<T>): Promise<T> {
  const [typescript, rust] = await Promise.all(servers.map(({ origin }) => ask(origin)))
  if (!typescript) throw new Error('no server runs')
  expect(rust, what).toEqual(typescript)
  return typescript
}

const ask = (path: string, accept = 'application/json'): Promise<[number, string]> =>
  both(path, async (origin) => {
    const response = await fetch(`${origin}${path}`, { headers: { accept } })
    return [response.status, (await response.text()).replaceAll(origin, '')]
  })

/** The status of what `/api/sent` answers, and a header of it. */
const sent = (way: string, name: string, value: string, note?: string) =>
  both(`${way} ${name}: ${value}`, async (origin): Promise<[number, string | null]> => {
    const response = await fetch(`${origin}/api/sent`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/json', ...(note ? { 'x-note': note } : {}) },
      body: JSON.stringify({ way, name, value }),
    })
    expect(response.headers.get('x-town')).toBe('Zürich')
    const shown = { redirect: 'location', cookie: 'set-cookie', status: 'x-none' }[way] ?? name
    return [response.status, note ? response.headers.get('x-note') : response.headers.get(shown)]
  })

test.skipIf(!cargo)('the text of an `Err` goes to the log and to handleError', async () => {
  const generic =
    '{"type":"about:blank","title":"Internal Server Error","status":500,"detail":"Something went wrong","message":"Something went wrong"}'
  expect(await ask('/api/rows/1')).toEqual([200, '"one"'])
  expect(await ask('/api/rows/2')).toEqual([500, generic])
  expect(await ask('/api/called/3')).toEqual([500, generic])
  const [status, page] = await ask('/rows/4', 'text/html')
  expect([status, page.includes('Something went wrong')]).toEqual([500, true])
  expect(page).not.toContain('db.internal')
  for (const { origin, printed } of servers) {
    // They are told after the answer.
    let heard: string[] = []
    for (let i = 0; i < 50 && heard.length < 3; i++) {
      heard = await (await fetch(`${origin}/api/heard`)).json()
      await Bun.sleep(20)
    }
    expect(heard).toEqual([
      'request 500 /api/rows/2 Error: db.internal has no row 2',
      'request 500 /api/called/3 Error: db.internal has no row 3',
      'request 500 /rows/4 Error: db.internal has no row 4',
    ])
    const logged = printed.split('\n').filter((line) => line.startsWith('[fyrqo] route '))
    // `GenericFailure`: the `code` Node-API gives an error that has none.
    const said = logged.map((line) => line.replace(/ \((?:request [\w-]+|GenericFailure)\)/g, ''))
    expect(said).toEqual([
      expect.stringMatching(/ api\/rows\/\[id\]: .*db\.internal has no row 2$/),
      expect.stringMatching(/ api\/called\/\[id\]: .*db\.internal has no row 3$/),
      expect.stringMatching(/ rows\/\[id\]: .*db\.internal has no row 4$/),
    ])
  }
})

test.skipIf(!cargo)(
  'a crate that the app uses by `path` has functions for the app too',
  async () => {
    expect(await ask('/api/shared/ada')).toEqual([200, '["hello ada","native"]'])
  },
)

test.skipIf(!cargo)('names that Rust would take for one are apart', async () => {
  const main = await both('/named', async (origin) => {
    const html = await (await fetch(`${origin}/named`)).text()
    return /<main>.*<\/main>/.exec(html)?.[0]
  })
  const text = main?.replace(/<!--.*?-->|<[^>]*>/g, ' ').replace(/\s+/g, ' ')
  expect(text).toBe(' 1 2 1 2 3 4 1 - 2 body 7 5 row 0 6 row 1 ')
})

test.skipIf(!cargo)('a `catch` sees the text, and no status', async () => {
  const caught = { name: 'Error', message: 'db.internal has no row 5', status: 'none' }
  expect(await ask('/api/caught/5')).toEqual([200, JSON.stringify(caught)])
})

test.skipIf(!cargo)('a header goes out as the app wrote it, or the request fails', async () => {
  const file = 'attachment; filename="日本.html"'
  for (const way of ['ctx', 'json', 'pairs']) {
    expect(await sent(way, 'x-title', 'Café')).toEqual([200, 'Café'])
    expect(await sent(way, 'x-title', ' padded \n')).toEqual([200, 'padded'])
    expect(await sent(way, 'content-disposition', file)).toEqual([500, null])
    expect(await sent(way, 'x-title', 'a\nb')).toEqual([500, null])
  }
  expect(await sent('cookie', 'a', '/é')).toEqual([200, expect.stringMatching(/^a=ok; Path=\/é;/)])
  expect(await sent('cookie', 'a', '/日本')).toEqual([500, null])
  expect(await sent('redirect', '', '/日本?q=é')).toEqual([303, '/%E6%97%A5%E6%9C%AC?q=%C3%A9'])
  expect(await sent('redirect', '', '/a\nb')).toEqual([500, null])
  // What a visitor sent, read and sent back by a hook of the crate. Its bytes are UTF-8.
  const utf8 = Buffer.from('Köln').toString('latin1')
  expect(await sent('ctx', 'x-title', 'a', utf8)).toEqual([200, 'Köln'])
})

test.skipIf(!cargo)('a status that is none fails the request', async () => {
  for (const status of [201, 404, 599])
    expect(await sent('status', '', `${status}`)).toEqual([status, null])
  for (const status of ['0', '99', '600', '1000', 'x'])
    expect(await sent('status', '', status)).toEqual([500, null])
  // One without a body goes without it.
  for (const status of [204, 205, 304]) {
    const body = JSON.stringify({ way: 'status', value: status })
    const answer = await whole('/api/sent', 'application/json', { method: 'POST', body })
    expect([answer.status, answer.text]).toEqual([status, ''])
  }
})

/** What both servers answer, whole: the body, and each header but those that a host adds itself. */
const whole = (path: string, accept: string, init: RequestInit = {}) =>
  both(`${init.method ?? 'GET'} ${path} (${accept})`, async (origin) => {
    const headers = { accept, origin }
    const response = await fetch(`${origin}${path}`, { redirect: 'manual', ...init, headers })
    const text = await response.text()
    for (const name of ['connection', 'content-length', 'date', 'keep-alive', 'transfer-encoding'])
      response.headers.delete(name)
    // Bun writes the charset of its own texts in small letters, and one after the type of `Response.json()`.
    const sent = [...response.headers].map(
      ([name, value]) =>
        `${name}: ${value.toLowerCase().replace(/^(application\/json);charset=utf-8$/, '$1')}`,
    )
    return { status: response.status, headers: sent, text }
  })

test.skipIf(!cargo)('`Response.json()` is as the standard has it', async () => {
  for (const path of STANDARD_PATHS) await whole(path, 'application/json')
  const { status, headers, text } = await whole('/api/standard?q=made', 'application/json')
  expect([status, text]).toEqual([201, '{"q":"made"}'])
  expect(headers).toContain('content-type: application/json')
  expect(headers).toContain('x-made: made')
})

test.skipIf(!cargo)('query parameters are the same, whatever a visitor writes', async () => {
  const QUERIES = [
    '',
    '?',
    '?tag',
    '?a=1&tag=b&a=2&drop=x&page=3',
    '?=1&&a=%zz&%C3%A9=x+y%26',
    '?page=x&page=4&tag=%F0%9F%A5%B3&tag=&%E4=1',
    '?a=b=c&a?b=1&2=x&1=y&__proto__=1&tag=~*()!%27',
  ]
  for (const query of QUERIES)
    expect((await whole(`/api/query${query}`, 'application/json')).status, query).toBe(200)
  const { text } = await whole('/api/query?a=1&tag=b&a=2&drop=x', 'application/json')
  expect(JSON.parse(text)).toEqual({
    pathname: '/api/query',
    next: '?a=1&tag=b&a=2&page=2',
    named: ['a=1', 'tag=b', 'a=2', 'drop=x', 'a', 'tag', 'a', 'drop'],
    all: { a: '2', tag: 'b', drop: 'x' },
    tags: ['b'],
    size: 4,
    has: true,
  })
})

test.skipIf(!cargo)('each cookie goes out, also those a hook of the crate sets', async () => {
  const { headers } = await whole('/api/cookies', 'application/json')
  const own = (name: string) => `set-cookie: ${name}; path=/; secure; httponly; samesite=lax`
  expect(headers.filter((line) => line.startsWith('set-cookie'))).toEqual([
    ...['first=1', 'second=2', 'third=3'].map(own),
    'set-cookie: fourth=4',
    'set-cookie: fifth=5',
  ])
})

test.skipIf(!cargo)('a request that a step of it ends gets the same answer', async () => {
  const paths = ['page', 'streamed', 'api', 'nowhere'].map((name) => `/ends/${name}`)
  for (const path of paths)
    for (const accept of ['text/html', 'application/json']) {
      for (const name of STEPS)
        for (const how of ['error', 'fail', 'redirect'])
          await whole(`${path}?${name}=${how}`, accept)
      await whole(path, accept, { method: 'POST' })
      await whole(path, accept, { method: 'HEAD' })
    }
  const failed = await whole('/ends/page?kept=1&route=fail', 'text/html')
  expect([failed.status, ...failed.headers]).toContain('cache-control: no-store')
  // `handle` goes on after `resolve`: the answer it gives has what each step before it set, and nothing of the page.
  const cookie = (name: string) => `set-cookie: ${name}=1; path=/; secure; httponly; samesite=lax`
  for (const path of paths.slice(0, 3)) {
    const { status, headers } = await whole(`${path}?late=redirect`, 'text/html')
    const own = headers.filter((line) => !line.startsWith('x-town')).sort()
    const steps = STEPS.flatMap((name) => [cookie(name), `x-${name}: 1`])
    expect([status, own], path).toEqual([303, ['location: /', ...steps].sort()])
    expect((await whole(`${path}?late=locals`, 'text/html')).text, path).toBe('ada')
  }
})

test.skipIf(!cargo)('a hook of the crate ends a request as one of the app does', async () => {
  const answers = { refuse: 401, missing: 404, redirect: 303, answer: 403, late: 504, fail: 500 }
  for (const step of ['guard', 'seal'])
    for (const [how, status] of Object.entries(answers))
      for (const accept of ['text/html', 'application/json']) {
        const { headers, text, ...answer } = await whole(`/api/guarded?${step}=${how}`, accept)
        expect([step, how, answer.status]).toEqual([step, how, status])
        expect(headers).toContain('x-guard: 1')
        expect(text).not.toContain('inside')
        expect(text).not.toContain('is away')
        if (how === 'redirect') expect(headers).toContain('location: /login')
        if (how === 'refuse') expect(text).toContain('Sign in')
      }
  expect((await whole('/api/guarded', 'application/json')).text).toBe('"inside"')
})

test.skipIf(!cargo)('a function that panics fails as one that gives an error', async () => {
  for (const accept of ['text/html', 'application/json']) {
    const { status, headers, text } = await whole('/api/panics', accept)
    expect([status, text.includes('Something went wrong')]).toEqual([500, true])
    expect(headers).toContain('x-last: 1')
    expect(text).not.toContain('no shelf 7')
  }
  for (const { origin, printed } of servers) {
    let heard: string[] = []
    for (let i = 0; i < 50 && heard.length < 2; i++) {
      const all: string[] = await (await fetch(`${origin}/api/heard`)).json()
      heard = all.filter((line) => line.startsWith('request 500 /api/panics '))
      await Bun.sleep(20)
    }
    expect(heard).toEqual(Array(2).fill(expect.stringContaining('no shelf 7')))
    expect(printed).toMatch(/\[fyrqo\] route \S*api\/panics \(request [\w-]+\).*no shelf 7/)
  }
})

test.skipIf(!cargo)(
  'what the app writes with `console` is in the log of either server',
  async () => {
    const [status, page] = await ask('/logged?name=Dana', 'text/html')
    expect([status, page.includes('title="\u2068Dana\u2069"')]).toEqual([200, true])
    // The island is there before the browser has started it, whatever its handlers are made of.
    for (const text of ['3', ...Object.keys(HANDLERS)])
      expect(page).toContain(`<!--[-->${text}<!--]-->`)
    for (const { wrote } of servers) {
      for (let i = 0; i < 50 && !wrote.stderr.includes('logged: error'); i++) await Bun.sleep(20)
      const lines = (text: string): string[] =>
        text.split('\n').filter((line) => line.startsWith('logged:'))
      expect(lines(wrote.stdout)).toEqual([
        'logged: Dana 1.5 true null',
        'logged: Dana has 3 more',
        'logged: {"name":"Dana","list":[1,"a"]}',
      ])
      expect(lines(wrote.stderr)).toEqual(['logged: warn Dana', 'logged: error Dana'])
    }
  },
)

test.skipIf(!cargo)(
  'a table of the code, a `.json` file and a long export are the same',
  async () => {
    const [, stock] = await ask('/api/stock')
    const value = STOCK.reduce((sum, row) => sum + row.price, 0)
    expect(JSON.parse(stock)).toEqual({ stock: STOCK, value, places: TOWNS, towns: TOWNS.towns })
    // 100,000 lines: too many for a text that is copied for each one.
    const [status, csv] = await ask('/api/export', 'text/csv')
    expect([status, csv.split('\n').length]).toEqual([200, STOCK.length * PARTS.length + 2])
    expect(csv).toEndWith('4999;t;Shelf "4999" é\n')
    // In a `try`, added to itself, and given to work after the answer.
    expect(await ask('/api/grown')).toEqual([200, '["a1a14a1a14!",[11,11]]'])
  },
  30_000,
)

test.skipIf(!cargo)('a page waits for each promise that it shows', async () => {
  const [status, page] = await ask('/listed', 'text/html')
  const lists = [...page.matchAll(/<ul>(.*?)<\/ul>/g)].map(([, list = '']) => list.match(/n?\d/g))
  expect([status, lists]).toEqual([
    200,
    [
      ['n1', 'n2', 'n3'],
      ['n6'],
      ['n1', 'n2', 'n3'],
      ['1', 'n1', '2', 'n2', '3', 'n3'],
      ['n1', 'n1', 'n2', 'n3'],
    ],
  ])
  expect(page).toContain('<p>n1</p>')
  expect(page).toContain('</ul>n1n2n3n4n5n1n2n3</main>')
  const [, late] = await ask('/listed/late', 'text/html')
  // The fallback waits too. What it waits for is not what the content waits for in the same place.
  expect(late).toContain('<i>n6</i>')
  expect(late).toContain('<template data-fq="1">n2n3</template>')
  const [, rows] = await ask('/listed/rows', 'text/html')
  const [first, second] = ['<li>n1</li><li>n2</li>', '<li>own n0</li><li>own n1</li>']
  expect(rows).toContain(
    `<main><ul>${first}</ul><b>n5</b><ul>${second}</ul><b>n5</b><i>gone</i><i>n4</i><b>n5</b></main>`,
  )
  const [, nested] = await ask('/listed/nested', 'text/html')
  expect(nested).toContain(
    '<main title="n1"><article><h1>n1</h1><li>n5</li><p>n2</p><b>n3</b><li>n1</li><li>n2</li>',
  )
  expect(nested).toContain('<ul title="n3"><li>n4</li></ul><i>n4</i>')
  expect(nested).toContain('<li>n-9</li>')
  expect(nested).toContain('<option>n1</option><option selected>n2</option>')
})

test.skipIf(!cargo)('a component sees that it was given a function for the browser', async () => {
  for (const [path, buttons] of [
    ['/amounts', 1],
    ['/amounts?some=5', 2],
    // In an island, whose properties go to the browser without them.
    ['/given', 1],
    ['/given?a=1', 2],
  ] as const) {
    const [status, page] = await ask(path, 'text/html')
    expect([path, status, page.split('Max</button>').length - 1]).toEqual([path, 200, buttons])
  }
})

test.skipIf(!cargo)('a function that keeps its thread holds up no other request', async () => {
  for (const { origin } of servers) {
    const get = async (path: string): Promise<string> => (await fetch(`${origin}${path}`)).text()
    const done: string[] = []
    const held = get('/api/held/1500').then((answer) => done.push(answer))
    await Bun.sleep(200)
    done.push(await get('/api/called/1'))
    await held
    expect(done).toEqual(['{"row":"one"}', '1500'])
  }
})

test.skipIf(!cargo)('an address keeps its question mark', async () => {
  expect(await ask('/api/address?')).toEqual([200, '["/api/address?",""]'])
  expect(await ask('/api/address?a=1')).toEqual([200, '["/api/address?a=1","?a=1"]'])
  expect(await ask('/api/address')).toEqual([200, '["/api/address",""]'])
})

test.skipIf(!cargo)('files whose names are none in Rust are pages of their own', async () => {
  for (const [path, title] of [
    ['/', 'root'],
    ['/日本', '日本'],
    ['/中国', '中国'],
  ])
    expect((await ask(`${path}`, 'text/html'))[1]).toContain(`<h1>${title}</h1>`)
})

test.skipIf(!cargo)(
  'a function waits for a timer, and leaves work for after the answer',
  async () => {
    expect(await ask('/api/rest')).toEqual([200, 'true'])
    const written = (file: string): Promise<boolean[]> =>
      Promise.all(servers.map(({ cwd }) => Bun.file(join(cwd, file)).exists()))
    expect(await ask('/api/later/soon?ms=1')).toEqual([200, 'true'])
    for (let i = 0; i < 50 && (await written('soon')).includes(false); i++) await Bun.sleep(20)
    expect(await written('soon')).toEqual([true, true])
    // A server that is told to stop finishes such work first.
    expect(await ask('/api/later/at-the-end?ms=300')).toEqual([200, 'true'])
    expect(await written('at-the-end')).toEqual([false, false])
    for (const { proc } of servers) proc.kill()
    await Promise.all(servers.map(({ proc }) => proc.exited))
    expect(await written('at-the-end')).toEqual([true, true])
  },
)
