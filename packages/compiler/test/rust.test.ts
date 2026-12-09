import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { compileRustApp, emitModule, PortableError, scanModule } from '../src/rust/index.ts'

const emit = (source: string, file = '/app/src/routes/+page.tsx'): string => {
  const scan = scanModule(file, 'src/routes/+page.tsx', source)
  return emitModule(scan, { resolve: () => undefined })
}

const fails = (source: string, message: string | RegExp): PortableError => {
  try {
    emit(source)
  } catch (e) {
    expect(e).toBeInstanceOf(PortableError)
    expect((e as Error).message).toMatch(message)
    return e as PortableError
  }
  throw new Error('expected a PortableError')
}

test('a component becomes an async render function', () => {
  const code = emit('export default function Home() { return <h1 class="t">Hi &amp; bye</h1> }')
  expect(code).toContain('pub async fn c_Home(r: fyrqo::Render, props: fyrqo::Value)')
  expect(code).toContain('__h.push_str("<h1 class=\\"t\\">Hi &amp; bye</h1>");')
})

test('expressions use JS semantics', () => {
  const code = emit(
    'export default function P(props: { n: number; s?: string }) { return <p>{props.n + 1} {props.s ?? "x"}</p> }',
  )
  expect(code).toContain('fyrqo::js::add(&')
  expect(code).toContain('.is_nullish()')
  // Dynamic children: marked inside islands, where the browser hydrates them.
  expect(code).toContain('r.hole(&mut __h,')
})

test('raw text elements hold no hydration markers', () => {
  const code = emit(
    'export default function T(props: { v: string }) { return <div><textarea>{props.v}</textarea></div> }',
  )
  expect(code).toContain('fyrqo::html::esc_into(&mut __h, &v_props')
  expect(code).not.toContain('r.hole(')
})

test('array callbacks become loops', () => {
  const code = emit(
    'export default function L(props: { xs: string[] }) { return <ul>{props.xs.map((x) => <li>{x}</li>)}</ul> }',
  )
  expect(code).toContain('.items().iter().enumerate()')
})

test('loaders read the request context', () => {
  const code = emit(
    "export function loader(ctx) { return { slug: ctx.params.slug, q: ctx.url.searchParams.get('q') } }\nexport default function P() { return <p /> }",
  )
  expect(code).toContain('pub async fn f_loader(ctx: std::sync::Arc<fyrqo::Ctx>)')
  expect(code).toContain('ctx.param("slug")')
  expect(code).toContain('ctx.query(')
})

test('thrown errors become HTTP errors', () => {
  const code = emit(
    "import { error } from 'fyrqo/server'\nexport function loader() { throw error(403, 'No') }\nexport default function P() { return <p /> }",
  )
  expect(code).toContain('return Err(fyrqo::error(fyrqo::js::status(&')
})

test('module lets become per-process state', () => {
  const code = emit(
    'let n = 0\nexport function loader() { n++; return { n } }\nexport default function P() { return <p /> }',
  )
  expect(code).toContain('pub static S_n: fyrqo::js::State')
  expect(code).toContain('S_n.set(')
})

test('npm packages on the server are not portable, with a code frame', () => {
  const e = fails(
    "import dayjs from 'dayjs'\nexport function loader() {\n  return { d: dayjs() }\n}\nexport default function P() { return <p /> }",
    /comes from "dayjs"/,
  )
  expect(e.line).toBe(3)
  expect(e.message).toContain('>    3 |   return { d: dayjs() }')
  expect(e.message).toContain('rust:')
})

test('other unsupported code fails clearly', () => {
  fails(
    'export function loader() { return { r: /a/.test("a") } }\nexport default function P() { return <p /> }',
    /Regular expressions/,
  )
  fails(
    'export function loader() { return { t: new Date().getTime() + 1 } }\nexport default function P() { return <p /> }',
    /new Date\(\)/,
  )
  fails('export class A {}\nexport default function P() { return <p /> }', /Classes/)
  fails(
    'export default function P() { return <p>{window.innerWidth}</p> }',
    /doesn't exist on the server/,
  )
  fails(
    'export function loader() { return { r: Math.random() } }\nexport default function P() { return <p /> }',
    /Math.random/,
  )
})

test('islands render their initial state; handlers are dropped', () => {
  const code = emit(
    "import { signal } from 'fyrqo'\nexport function C(props: { start?: number }) { const n = signal(props.start ?? 0); return <button onClick={() => n.value++}>{n.value}</button> }\nexport default function P() { return <C start={2} /> }",
  )
  expect(code).toContain('r.island("src/routes/+page.tsx", "C"')
  expect(code).not.toContain('onClick')
})

test('an island the compiler cannot translate renders in the browser only', () => {
  const scan = scanModule(
    '/app/src/components/M.tsx',
    'src/components/M.tsx',
    "import { signal } from 'fyrqo'\nexport function M() { const w = signal(window.innerWidth); return <p onClick={() => {}}>{w.value}</p> }",
  )
  const notes: string[] = []
  const code = emitModule(scan, { resolve: () => undefined, clientOnlyIslands: notes })
  expect(code).toContain('"client:only"')
  expect(notes[0]).toContain('src/components/M.tsx#M')
})

test('compiles an app: routes, layouts, endpoints, hooks, prerender list', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-rs-'))
  const files: Record<string, string> = {
    'src/routes/+layout.tsx':
      'export default function L(props) { return <main>{props.children}</main> }',
    'src/routes/+page.tsx':
      'export const prerender = true\nexport default function H() { return <h1>Home</h1> }',
    'src/routes/blog/[slug]/+page.tsx':
      'export function loader(ctx) { return { slug: ctx.params.slug } }\nexport default function B(props) { return <p>{props.data.slug}</p> }',
    'src/routes/api/+server.ts':
      "import { json } from 'fyrqo/server'\nexport function GET() { return json({ ok: true }) }",
    'src/hooks.ts': 'export const handle = async ({ ctx, resolve }) => resolve(ctx)',
  }
  for (const [f, s] of Object.entries(files)) {
    mkdirSync(dirname(join(root, f)), { recursive: true })
    writeFileSync(join(root, f), s)
  }
  const app = await compileRustApp({ root, srcDir: join(root, 'src') })
  expect(app.code).toContain('fyrqo::Route::new("/blog/[slug]")')
  expect(app.code).toContain('e.handlers.insert("GET".to_string()')
  expect(app.code).toContain('b.hooks(fyrqo::app::hook_fn(')
  expect(app.code).toContain('pub const PRERENDER: &[&str] = &["/"];')
  expect(app.files.length).toBe(5)
})

const emitEndpoint = (source: string, rustExports?: Map<string, string>): string => {
  const scan = scanModule('/app/src/routes/api/+server.ts', 'src/routes/api/+server.ts', source)
  return emitModule(scan, { resolve: () => undefined, ...(rustExports ? { rustExports } : {}) })
}

test('ctx.kv / ctx.db calls and try/catch', () => {
  const code = emitEndpoint(`
    import { json } from 'fyrqo/server'
    export async function GET(ctx) {
      await ctx.kv.set('k', 1, { ttl: 5 })
      const rows = await ctx.db.query('SELECT 1')
      let n = 0
      try {
        n = await ctx.kv.get('k')
      } catch (e) {
        throw e
      } finally {
        await ctx.kv.delete('k')
      }
      return json({ rows, n })
    }`)
  expect(code).toContain('ctx.kv_set(&')
  expect(code).toContain('ctx.db_query(&')
  expect(code).toContain('ctx.kv_get(&')
  expect(code).toContain('ctx.kv_delete(&')
  expect(code).toMatch(/Err\(__err\d+\) =>/)
  expect(code).toMatch(/return Err\(__err\d+\);/)
})

test('rust: imports call the #[fyrqo::export] wrapper', () => {
  const exportsMap = new Map([['tools.slug', 'tools::text::__fyrqo_export_slug']])
  const code = emitEndpoint(
    `import { json } from 'fyrqo/server'
     import { slug } from 'rust:tools'
     export async function GET() { return json({ s: await slug('A B') }) }`,
    exportsMap,
  )
  expect(code).toContain('fyrqo::bridge::call_export(tools::text::__fyrqo_export_slug, &[')
  expect(() =>
    emitEndpoint(`import { nope } from 'rust:tools'\nexport async function GET() {}`, exportsMap),
  ).toThrow(/no `#\[fyrqo::export\]` function `nope`/)
})

test('runtime({ ts, rust }) uses the Rust function in the Rust build', () => {
  const exportsMap = new Map([['tools.hash', 'tools::__fyrqo_export_hash']])
  const code = emitEndpoint(
    `import { json, runtime } from 'fyrqo/server'
     import bcrypt from 'bcrypt'
     const hash = runtime({ ts: (s: string) => bcrypt.hash(s, 10), rust: 'tools::hash' })
     export async function GET() { return json({ h: await hash('pw') }) }`,
    exportsMap,
  )
  expect(code).toContain('fyrqo::bridge::call_export(tools::__fyrqo_export_hash, &[')
  expect(code).not.toContain('bcrypt')
  expect(() =>
    emitEndpoint(
      `import { runtime } from 'fyrqo/server'\nconst h = runtime({ ts: () => 1, rust: 'tools::missing' })`,
      exportsMap,
    ),
  ).toThrow(/not a `#\[fyrqo::export\]` function/)
})

test('compiles realtime channels: handlers get `conn`, the contract is skipped', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-rs-'))
  const files: Record<string, string> = {
    'src/routes/+page.tsx': 'export default function H() { return <h1>Home</h1> }',
    'src/channels/chat.ts': [
      "import { channel, s } from 'fyrqo/realtime'",
      'export const contract = channel({ client: { send: s.object({ room: s.string() }) } })',
      "export function join(conn) { conn.join('lobby'); conn.set({ id: conn.id }) }",
      "export function send(conn, msg) { conn.to(msg.room).emit('message', { from: conn.id }) }",
      "export function who(conn) { return conn.url.searchParams.get('name') }",
    ].join('\n'),
  }
  for (const [f, s] of Object.entries(files)) {
    mkdirSync(dirname(join(root, f)), { recursive: true })
    writeFileSync(join(root, f), s)
  }
  const app = await compileRustApp({ root, srcDir: join(root, 'src') })
  expect(app.code).toContain('fyrqo::realtime::Channel::new("chat")')
  expect(app.code).toContain('.handler("send", fyrqo::realtime::handler_fn(')
  expect(app.code).not.toContain('.handler("contract"')
  expect(app.code).toContain('conn: fyrqo::realtime::Conn, data: fyrqo::Value')
  expect(app.code).toContain('conn.to(&')
  expect(app.code).toContain('conn.query(&')
})

test('module kinds are the same for Windows paths', async () => {
  const { moduleKind } = await import('../src/rust/module.ts')
  for (const [posix, kind] of [
    ['/a/src/hooks.ts', 'hooks'],
    ['/a/src/channels/chat.ts', 'channel'],
    ['/a/src/routes/blog/+page.tsx', 'page'],
    ['/a/src/lib/util.ts', 'module'],
  ] as const) {
    expect(moduleKind(posix)).toBe(kind)
    expect(moduleKind(`D:${posix.replaceAll('/', '\\')}`)).toBe(kind)
  }
})
