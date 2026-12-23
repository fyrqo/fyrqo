/**
 * End-to-end: what a visitor gets of the app's Rust functions, and of an answer that cannot be sent as the app wrote it,
 * on the TypeScript server (Bun, the crate as an addon) and on the Rust server. The same app is built for each, and both
 * get the same requests.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import type { Subprocess } from 'bun'
import { CRATE_VERSION, cargoBin } from '../packages/fyrqo/src/cli/rust.ts'
import { linkFyrqo, projects } from '../packages/fyrqo/test/cli/fixtures/app.ts'
import { type LocalServer, startLocal } from '../scripts/local-server.ts'

const { create, remove } = projects()
const cargo = Bun.which(cargoBin()) !== null

const APP = {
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

[workspace]
`,
  'server/src/lib.rs': `use fyrqo::{Ctx, Response, Result, app::Before};
use std::sync::Arc;

#[fyrqo::before]
pub async fn note(ctx: Arc<Ctx>) -> Result<Before> {
    ctx.set_header("x-note", ctx.header("x-note").unwrap_or("none"));
    Ok(Before::Next(fyrqo::Value::Undefined))
}

#[fyrqo::after]
pub async fn passed(_ctx: Arc<Ctx>, response: Response) -> Result<Response> { Ok(response) }

#[fyrqo::export]
pub fn row(id: u32) -> Result<String, String> {
    if id == 1 { Ok("one".into()) } else { Err(format!("db.internal has no row {id}")) }
}

#[fyrqo::api(GET, "/api/rows/[id]")]
pub fn rows(id: u32) -> Result<String, String> { row(id) }
`,
  'src/heard.ts': `let heard: string[] = []
export function hear(line: string) { heard = [...heard, line] }
export function all() { return heard }
`,
  'src/hooks.ts': `import type { HandleError } from 'fyrqo/server'
import { hear } from './heard.ts'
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
  'src/routes/rows/[id]/+page.tsx': `import type { PageProps } from 'fyrqo'
import type { RequestContext } from 'fyrqo/server'
import { row } from 'rust:app-server'
export const loader = async (ctx: RequestContext) => ({ row: await row(Number(ctx.params.id)) })
export default ({ data }: PageProps<'/rows/[id]'>) => <h1>{data.row}</h1>
`,
}

interface Server extends LocalServer<Subprocess<'ignore', 'pipe', 'pipe'>> {
  /** What it printed so far. */
  printed: string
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
  let printed = ''
  const keep = async (stream: ReadableStream<Uint8Array>): Promise<void> => {
    const text = new TextDecoder()
    for await (const chunk of stream) printed += text.decode(chunk, { stream: true })
  }
  const started = await startLocal(
    command.join(' '),
    (port) => {
      const env = { ...process.env, NODE_ENV: undefined, FYRQO_WORKERS: '1', PORT: String(port) }
      const proc = Bun.spawn(command, { cwd, env, stdout: 'pipe', stderr: 'pipe' })
      void keep(proc.stdout)
      void keep(proc.stderr)
      return proc
    },
    '/api/heard',
  )
  return Object.defineProperty({ ...started, printed }, 'printed', { get: () => printed })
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
    return [response.status, await response.text()]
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
  const generic = '{"status":500,"message":"Something went wrong"}'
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
    expect(logged.map((line) => line.replace(/ \(request .*\)/, ''))).toEqual([
      expect.stringMatching(/ api\/rows\/\[id\]: .*db\.internal has no row 2$/),
      expect.stringMatching(/ api\/called\/\[id\]: .*db\.internal has no row 3$/),
      expect.stringMatching(/ rows\/\[id\]: .*db\.internal has no row 4$/),
    ])
  }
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
})
