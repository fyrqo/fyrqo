import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  compileRustApp,
  emitModule,
  PortableError,
  rustStr,
  scanModule,
} from '../../src/compiler/rust/index.ts'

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

test('a custom element gets its data from the HTML', () => {
  const code = emit(
    'export default function P(props: { rows: number[]; t: string }) { return <x-table rows={props.rows}><b title={props.t} /></x-table> }',
  )
  expect(code).toContain('r.attr_into(&mut __h, "rows", v_props.lend_of("rows", ')
  expect(code).toContain('fyrqo::html::attr_into(&mut __h, "title", ')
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
  expect(code).toContain('fyrqo::html::text_into(&mut __h, v_props')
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
  expect(code).toContain('return Err(fyrqo::js::error(&')
})

test('module lets become per-process state', () => {
  const code = emit(
    'let n = 0\nexport function loader() { n++; return { n } }\nexport default function P() { return <p /> }',
  )
  expect(code).toContain('pub static S_n: fyrqo::js::State')
  expect(code).toContain('S_n.update(')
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
    'export function loader() { return { r: /(?=a)/.test("a") } }\nexport default function P() { return <p /> }',
    /regular expression has a look ahead/,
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
  // Its own code gets the props with the children marked for the browser.
  expect(code).toContain('let p = r.island_props("src/routes/+page.tsx", &props)')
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
      "export const guard = (ctx) => ctx.session.has('user')\nexport const docs = { group: 'Site', status: 'beta' }\nexport default function L(props) { return <main>{props.children}</main> }",
    'src/routes/+page.tsx':
      'export const prerender = true\nexport default function H() { return <h1>Home</h1> }',
    'src/routes/blog/[slug]/+page.tsx':
      'export function loader(ctx) { return { slug: ctx.params.slug } }\nexport default function B(props) { return <p>{props.data.slug}</p> }',
    'src/routes/api/+server.ts':
      "import { json, redirect } from 'fyrqo/server'\nexport const rateLimit = { limit: 5, window: 60, key: 'session' }\nexport const idempotent = {}\nexport const docs = { order: 1, description: 'Health' }\nexport function guard(ctx) { if (!ctx.cookies.get('k')) throw redirect('/') }\nexport function GET() { return json({ ok: true }) }",
    'src/hooks.ts':
      'export const handle = async ({ ctx, resolve }) => resolve(ctx)\nexport function handleError(input) { return input.status }\nexport async function audit(entry) { return entry.event }\nexport function init({ env }) { return env.DB }',
  }
  for (const [f, s] of Object.entries(files)) {
    mkdirSync(dirname(join(root, f)), { recursive: true })
    writeFileSync(join(root, f), s)
  }
  const app = await compileRustApp({ root, srcDir: join(root, 'src') })
  // `docs` is for the API reference page, which the build renders: the Rust app has no use for it.
  expect(app.code).not.toContain('Health')
  expect(app.code).not.toMatch(/\bdocs\b/)
  expect(app.code).toContain('fyrqo::Route::new("/blog/[slug]")')
  expect(app.code).toContain('e.handlers.insert("GET".to_string()')
  expect(app.code).toContain('b.hooks(fyrqo::app::hook_fn(')
  expect(app.code).toContain(
    'b = b.on_error_ctx(fyrqo::jobs::job_fn(|c, v| async move { Ok(m_src_hooks::f_handleError(c, v).await?) }));',
  )
  expect(app.code).toContain(
    'b = b.audit(fyrqo::app::error_fn(|v| async move { Ok(m_src_hooks::f_audit(v).await?) }));',
  )
  expect(app.code).toContain(
    'b = b.init(fyrqo::app::error_fn(|v| async move { Ok(m_src_hooks::f_init(v)?) }));',
  )
  // Guards: the layout's, the endpoint's; pages without one get `None`.
  expect(app.code).toMatch(/guard: Some\(fyrqo::app::load_fn\(/)
  expect(app.code).toMatch(/e\.guard = Some\(fyrqo::app::load_fn\(/)
  expect(app.code).toContain('p.guard = None;')
  expect(app.code).toContain('e.idempotent = Some(fyrqo::defaults::IDEMPOTENCY_TTL);')
  // `rateLimit` is a route rule: the build resolves the route's rules for each method (RFC 0019 §7).
  const rules = app.code.match(
    /r\.id = "api"\.to_string\(\); r\.rules = fyrqo::app::rule_set\((".*?[^\\]")\);/,
  )
  expect(JSON.parse(JSON.parse(rules?.[1] ?? '""'))).toEqual({
    methods: {
      GET: {
        off: [],
        from: { rateLimit: 'api' },
        rateLimit: { name: 'api', rule: { limit: 5, window: 60, key: 'session' } },
      },
    },
  })
  expect(app.code).not.toContain('e.rate_limit')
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
  expect(code).toMatch(/Err\(fyrqo::answers::Exit::Thrown\(__err\d+\)\) =>/)
  expect(code).toMatch(/return Err\(__err\d+\.into\(\)\);/)
})

test('named stores, batches and the dialect compile; a transaction says what is portable', () => {
  const code = emitEndpoint(`
    import { json } from 'fyrqo/server'
    export async function POST(ctx) {
      await ctx.kvs.cache.set('k', 1, { ttl: 5 })
      const hit = await ctx.kvs.cache.get('k')
      await ctx.kvs.cache.delete('k')
      const rows = await ctx.dbs.analytics.query('SELECT ?', [1])
      await ctx.dbs.analytics.run('DELETE FROM t')
      const done = await ctx.db.batch([{ sql: 'INSERT INTO t VALUES (?)', params: [1] }])
      await ctx.dbs.analytics.batch([{ sql: 'DELETE FROM t' }])
      const dialects = [ctx.db.dialect, ctx.dbs.analytics.dialect]
      return json({ hit, rows, done, dialects })
    }`)
  expect(code).toContain('ctx.kvs("cache")?.set(&')
  expect(code).toContain('ctx.kvs("cache")?.get(&')
  expect(code).toContain('ctx.kvs("cache")?.delete(&')
  expect(code).toContain('ctx.dbs("analytics")?.query(&')
  expect(code).toContain('ctx.dbs("analytics")?.run(&')
  expect(code).toContain('&fyrqo::Value::array(Vec::new())).await?')
  expect(code).toContain('ctx.db_batch(&')
  expect(code).toContain('ctx.dbs("analytics")?.batch(&')
  expect(code).toContain('ctx.db_dialect()?')
  expect(code).toContain('ctx.dbs("analytics")?.dialect()')
  const transaction = (call: string) => () =>
    emitEndpoint(`export async function POST(ctx) { await ${call}(async (tx) => tx.run('x')) }`)
  for (const call of ['ctx.db.transaction', 'ctx.dbs.analytics.transaction'])
    expect(transaction(call)).toThrow('runs on the TS runtime only for now: use `ctx.db.batch(')
  expect(() =>
    emitEndpoint(`export async function GET(ctx) { await ctx.kvs.cache.list() }`),
  ).toThrow('`ctx.kvs.<name>.list()` is not part of the portable storage API.')
})

test('drivers in src/hooks.ts are a build error for the Rust runtime that says what to do', () => {
  expect(() =>
    scanModule(
      '/app/src/hooks.ts',
      'src/hooks.ts',
      `export const drivers = { db: () => ({ query: async () => [], run: async () => ({}) }) }`,
    ),
  ).toThrow(
    '`drivers` in src/hooks.ts are TS-runtime drivers. On the Rust runtime a driver is a Rust type',
  )
  // A queue for jobs is no option of `data`.
  expect(() =>
    scanModule('/app/src/hooks.ts', 'src/hooks.ts', 'export const drivers = { queue: {} }'),
  ).toThrow("set `jobs.driver` to 'database'")
  // Elsewhere the name means nothing special.
  expect(() =>
    scanModule('/app/src/lib/x.ts', 'src/lib/x.ts', 'export const drivers = []'),
  ).not.toThrow()
})

test("the app's own CDN purge (cdn in src/hooks.ts) is left out of the Rust build, with a warning", async () => {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-rs-'))
  const files: Record<string, string> = {
    'src/routes/+page.tsx': 'export default function H() { return <h1>Home</h1> }',
    'src/hooks.ts': [
      "export const cdn = { tagHeader: 'Surrogate-Key', purge: async (tags) => { await fetch('https://cdn.test', { method: 'POST', body: JSON.stringify(tags) }) } }",
      'export async function handle({ ctx, resolve }) { return resolve(ctx) }',
    ].join('\n'),
  }
  for (const [f, s] of Object.entries(files)) {
    mkdirSync(dirname(join(root, f)), { recursive: true })
    writeFileSync(join(root, f), s)
  }
  const app = await compileRustApp({ root, srcDir: join(root, 'src') })
  expect(app.tsOnly).toEqual([
    '`cdn` in src/hooks.ts: the custom CDN purge runs only on the TypeScript runtime',
  ])
  expect(app.code).not.toContain('Surrogate-Key')
})

test('whose a session is: regenerate and destroy with options, and endSessions', () => {
  const code = emitEndpoint(`
    import { endSessions, json } from 'fyrqo/server'
    export async function POST(ctx) {
      const { id } = await ctx.request.json()
      await ctx.session.regenerate({ owner: id, others: 'end' })
      await endSessions(ctx, id)
      ctx.session.destroy({ everywhere: true })
      return json({ ok: true })
    }`)
  expect(code).toMatch(/ctx\.session_regenerate_with\(&.*"owner".*"others".*\)\.await\?/)
  expect(code).toMatch(/ctx\.end_sessions_of\(&.*id.*\)\.await\?/)
  expect(code).toMatch(/ctx\.session_destroy_with\(&.*"everywhere".*\)\?/)
  const refused = (line: string) => () =>
    emitEndpoint(`
      import { endSessions, json } from 'fyrqo/server'
      export async function POST(ctx) {
        ${line}
        return json({ ok: true })
      }`)
  expect(refused("ctx.session.regenerate({ owner: 'a' })")).toThrow('must be awaited')
  expect(refused("endSessions(ctx, 'a')")).toThrow('must be awaited')
  expect(refused("await endSessions({ kv: ctx.kv }, 'a')")).toThrow('takes the context')
})

test('ctx.cookies and ctx.session compile to the Rust context', () => {
  const code = emitEndpoint(`
    import { json } from 'fyrqo/server'
    export async function POST(ctx) {
      const theme = ctx.cookies.get('theme')
      ctx.cookies.set('theme', 'dark', { maxAge: 60 })
      ctx.cookies.delete('old')
      await ctx.session.regenerate()
      ctx.session.set('userId', 'u1')
      ctx.session.delete('cart')
      const user = ctx.session.get('userId')
      const known = ctx.session.has('userId')
      const age = ctx.session.authAge()
      const id = ctx.session.id
      const rid = ctx.requestId
      const fresh = ctx.session.isNew
      if (!user) ctx.session.destroy()
      ctx.audit('profile.read', { id })
      return json({ theme, user, known, age, id, fresh, rid })
    }`)
  for (const call of [
    'ctx.cookie(&',
    'ctx.try_set_cookie(&',
    'ctx.try_delete_cookie(&',
    'ctx.session_regenerate()',
    'ctx.session_set(&',
    'ctx.session_delete(&',
    'ctx.session_get(&',
    'ctx.session_has(&',
    'ctx.session_auth_age()',
    'ctx.session_id()',
    'ctx.session_is_new()',
    'ctx.session_destroy()',
    'ctx.request_id()',
    'ctx.audit(&',
  ])
    expect(code).toContain(call)
  expect(() =>
    emitEndpoint(`
      import { json } from 'fyrqo/server'
      export function GET(ctx) { return json(ctx.cookies.getAll()) }`),
  ).toThrow('ctx.cookies.getAll()')
})

test('rust: imports call the #[fyrqo::export] wrapper', () => {
  const exportsMap = new Map([['tools.slug', 'tools::text::__fyrqo_export_slug']])
  const code = emitEndpoint(
    `import { json } from 'fyrqo/server'
     import { slug } from 'rust:tools'
     export async function GET() { return json({ s: await slug('A B') }) }`,
    exportsMap,
  )
  expect(code).toContain('fyrqo::bridge::call_export("slug", tools::text::__fyrqo_export_slug, &[')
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
  expect(code).toContain('fyrqo::bridge::call_export("hash", tools::__fyrqo_export_hash, &[')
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
  // A channel that the route lists leave out is not compiled.
  const routes = { exclude: ['/_fyrqo/ch/chat'] }
  const without = await compileRustApp({ root, srcDir: join(root, 'src'), routes })
  expect(without.code).not.toContain('fyrqo::realtime::Channel')
})

test('module kinds are the same for Windows paths', async () => {
  const { moduleKind } = await import('../../src/compiler/rust/module.ts')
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

const BINDINGS = {
  KV: 'kv',
  DB: 'd1',
  FILES: 'r2',
  JOBS: 'queue',
  AI: 'ai',
  ROOMS: 'durable_object',
  API_URL: 'var',
  TOKEN: 'secret',
}

const emitBound = (body: string): string => {
  const scan = scanModule(
    '/app/src/routes/api/+server.ts',
    'src/routes/api/+server.ts',
    `import { json } from 'fyrqo/server'
export async function GET(ctx) {
${body}
}`,
  )
  return emitModule(scan, { resolve: () => undefined, bindings: BINDINGS })
}

const failsBound = (body: string, message: string): void => {
  let error: unknown
  try {
    emitBound(body)
  } catch (e) {
    error = e
  }
  expect(error).toBeInstanceOf(PortableError)
  expect((error as Error).message).toContain(message)
}

test('platform.env bindings map to the Rust bindings (RFC 0003 §7)', () => {
  const code = emitBound(`
  const url = ctx.platform.env.API_URL
  const token = ctx.platform.env.TOKEN
  const a = await ctx.platform.env.KV.get('a')
  const b = await ctx.platform.env.KV.get('b', 'json')
  await ctx.platform.env.KV.put('a', 'x', { expirationTtl: 120 })
  await ctx.platform.env.KV.delete('a')
  const rows = await ctx.platform.env.DB.prepare('SELECT ?').bind(1).all()
  const one = await ctx.platform.env.DB.prepare('SELECT 1').first()
  await ctx.platform.env.DB.prepare('DELETE FROM t WHERE id = ?').bind(ctx.params.id).run()
  const text = await (await ctx.platform.env.FILES.get('a.txt'))?.text()
  const doc = await (await ctx.platform.env.FILES.get('a.json')).json()
  await ctx.platform.env.FILES.put('a.txt', 'hi', { httpMetadata: { contentType: 'text/plain' } })
  const head = await ctx.platform.env.FILES.head('a.txt')
  await ctx.platform.env.FILES.delete('a.txt')
  await ctx.platform.env.JOBS.send({ id: 1 })
  await ctx.platform.env.JOBS.sendBatch([{ body: 1 }, { body: 2 }])
  return json({ url, token, a, b, rows, one, text, doc, head })`)
  expect(code).toContain('ctx.platform.env_var("API_URL")')
  expect(code).toContain('ctx.platform.env_var("TOKEN")')
  expect(code).toContain('ctx.binding_kv("KV")?.get(&')
  expect(code).toContain('Some(t) => fyrqo::js::json_parse(&t)?')
  expect(code).toMatch(/binding_kv\("KV"\)\?\.put\(.*"expirationTtl"/)
  expect(code).toContain('ctx.binding_kv("KV")?.delete(&')
  expect(code).toMatch(
    /binding_d1\("DB"\)\?\.all\(&.*\.to_js_string\(\), &vec!\[fyrqo::Value::Number\(1/,
  )
  expect(code).toContain('ctx.binding_d1("DB")?.first(&')
  expect(code).toContain('ctx.binding_d1("DB")?.run(&')
  expect(code).toContain('ctx.binding_r2("FILES")?.get_text(&')
  // `?.text()` on a missing object is undefined; `.json()` throws, as in JS.
  expect(code).toContain('None => fyrqo::Value::Undefined')
  expect(code).toContain(`Cannot read properties of null (reading 'json')`)
  expect(code).toMatch(/binding_r2\("FILES"\)\?\.put\(.*"contentType"/)
  expect(code).toContain('ctx.binding_r2("FILES")?.head(&')
  expect(code).toContain('ctx.binding_r2("FILES")?.delete(&')
  expect(code).toContain('ctx.binding_queue("JOBS")?.send(&')
  expect(code).toContain('ctx.binding_queue("JOBS")?.send_batch(&')
})

test('ctx.files maps to the Rust file store', () => {
  const code = emitBound(`
  await ctx.files.put('a.txt', 'hi', { type: 'text/plain' })
  const text = await (await ctx.files.get('a.txt'))?.text()
  const keys = await ctx.files.list('a')
  await ctx.files.delete('a.txt')
  return json({ text, keys })`)
  expect(code).toContain('ctx.files_put(&')
  expect(code).toContain('ctx.files_text(&')
  expect(code).toContain('ctx.files_list(&')
  expect(code).toContain('ctx.files_delete(&')
})

test('bindings that are not portable are errors that say what to do', () => {
  failsBound(
    `return json(await ctx.platform.env.AI.run('@cf/x', {}))`,
    '`platform.env.AI` (Workers AI) is not portable: call it from a `rust:` function with `Bindings`, or keep this route on the TS runtime.',
  )
  failsBound(
    `const stub = ctx.platform.env.ROOMS.get('x')\n  return json(1)`,
    '`platform.env.ROOMS` (a Durable Object namespace) is not portable',
  )
  failsBound(
    `return json(await ctx.platform.env.KV.list())`,
    '`platform.env.KV.list()` (Workers KV) is not portable',
  )
  failsBound(
    `const kv = ctx.platform.env.KV\n  return json(1)`,
    'is only portable in an awaited call',
  )
  failsBound(
    `return json(await ctx.platform.env.NOPE.get('a'))`,
    '`platform.env.NOPE` is not a binding `fyrqo sync` found',
  )
  failsBound(`return json(await ctx.files.get('a'))`, 'Read a file with')
})

test('href from fyrqo/router is portable, as from @fyrqo/router before 0.7', () => {
  for (const from of ['fyrqo/router', '@fyrqo/router']) {
    const code = emit(`import { href } from '${from}'
export default function P(props) {
  return <a href={href('/blog/[slug]', { slug: props.data.q })}>x</a>
}`)
    expect(code).toContain('fyrqo::router::href(&')
  }
})

test('typed routes: `search` schema, `ctx.search` and `href()`', async () => {
  const source = `import { href } from 'fyrqo'
import { s } from 'fyrqo/openapi'
export const search = s.object({ q: s.string().optional(), page: s.integer().default(1) })
export function loader(ctx) { return { q: ctx.search.q } }
export default function P(props) {
  return <a href={href('/blog/[slug]', { slug: props.data.q }, { search: { page: 2 } })}>{props.search.page}</a>
}`
  const code = emit(source)
  expect(code).toContain('.search().get("q")')
  expect(code).toContain('fyrqo::router::href(&')
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-rust-search-'))
  mkdirSync(join(root, 'src/routes/find'), { recursive: true })
  writeFileSync(join(root, 'src/routes/find/+page.tsx'), source)
  const app = await compileRustApp({ root, srcDir: join(root, 'src') })
  expect(app.code).toContain('p.search = true;')
})

test('portable globals, array callbacks and destructuring all translate', () => {
  const code = emit(`import { number, plural, sleep } from 'fyrqo'
export async function loader(ctx) {
  const { a = 1, b: { c }, ...rest } = ctx.locals
  const [first, , ...others] = [1, 2, 3]
  const n = Number(ctx.url.searchParams.get('n')) + parseInt('4') + parseFloat('1.5')
  const s = String(n) + Boolean(rest)
  const xs = [1, 2, 3]
  const found = xs.find((x) => x > 1)
  const idx = xs.findIndex((x) => x > 1)
  const any = xs.some((x) => x > 2) && xs.every((x) => x > 0)
  const sum = xs.reduce((acc, x) => acc + x, 0)
  const flat = xs.flatMap((x) => [x, x])
  const keys = Object.keys(rest).concat(Object.values(rest))
  const pairs = Object.entries(rest)
  const isInt = Number.isInteger(n) && Array.isArray(xs)
  let bits = (n & 6) ^ ~(n >>> 1)
  bits |= Number.isSafeInteger(n) || Number.isNaN(n) || Number.isFinite(n) ? 1 : 0
  const json = JSON.parse(JSON.stringify({ a, c }))
  const enc = encodeURIComponent('a b')
  const p = Number.parseFloat('2') + Number.parseInt('3')
  console.log(first)
  return { n, s, found, idx, any, sum, flat, keys, pairs, isInt, bits, json, enc, p, others }
}
export default function P(props) { return <p>{props.data.n}</p> }`)
  for (const s of [
    'fyrqo::js::number(&',
    'fyrqo::js::string(&',
    'fyrqo::js::boolean(&',
    'fyrqo::js::parse_int(&',
    'fyrqo::js::parse_float(&',
    'fyrqo::js::is_integer(&',
    'fyrqo::js::holds_safe_integer(&',
    'fyrqo::js::is_nan(&',
    'fyrqo::js::is_finite(&',
    'fyrqo::js::bitwise::and(&',
    'fyrqo::js::bitwise::right_unsigned(&',
    'v_bits = fyrqo::js::bitwise::or(&v_bits, ',
    'fyrqo::js::is_array(&',
    'fyrqo::js::object_entries(&',
    '.to_json()',
    'fyrqo::js::json_parse(&',
    'encode_uri_component(',
    'break',
  ])
    expect(code).toContain(s)
})

test('non-portable calls name the way out', () => {
  fails('export function loader() { return Math.random() }', /Math.random/)
  fails('export function loader() { return performance.mark("x") }', /performance.mark/)
  fails(
    'export function loader() { return setTimeout(1) }',
    /`setTimeout` is not portable: wait with `await sleep\(ms\)` from `fyrqo\/server`/,
  )
  fails('export function loader() { return btoa(1) }', /not available in portable code/)
  fails(
    "import { error } from 'fyrqo/server'\nexport function loader() { const e = error(404); return 1 }",
    /must be thrown/,
  )
  fails(
    "import { json } from 'fyrqo/server'\nexport function loader() { const r = json(1); return 1 }",
    /return value of an endpoint/,
  )
  fails(
    "import { revalidatePath } from 'fyrqo/server'\nexport async function loader() { revalidatePath('/') }",
    /must be awaited/,
  )
  fails('export function loader() { return [1].reduce((a, b) => a + b) }', /initial value/)
  fails(
    "import { signal } from 'fyrqo'\nexport function loader() { return signal(1) }",
    /only belongs in islands/,
  )
})

test('fyrqo/image: an image import is the build’s ImageSource, <Image> the Rust builtin', () => {
  const source = `import { Image } from 'fyrqo/image'
import hero from './hero.jpg'
export default function P() { return <main><Image src={hero} alt="Hero" sizes="50vw" /></main> }`
  const scan = scanModule('/app/src/routes/+page.tsx', 'src/routes/+page.tsx', source)
  const image = {
    src: '/_fyrqo/img/hero.1.640.jpg',
    width: 640,
    height: 320,
    format: 'jpeg',
    files: {},
  }
  const seen: string[] = []
  const code = emitModule(scan, {
    resolve: () => undefined,
    file: (_scan, spec) => {
      seen.push(spec)
      return image
    },
  })
  expect(seen).toEqual(['./hero.jpg'])
  expect(code).toContain(
    `pub fn file_hero() -> fyrqo::Result<&'static fyrqo::Value> { Ok(FILE_hero.data(|| fyrqo::js::from_json(${JSON.stringify(JSON.stringify(image))}))) }`,
  )
  expect(code).toMatch(
    /fyrqo::image::render\(&r, &fyrqo::Value::record\(\{ static NAMES: \[fyrqo::js::Key; \d\] = \[fyrqo::js::Key::fixed\("src"\), .*?&NAMES \}, \[super::m_/,
  )
  expect(code).toContain('::file_hero()?.clone(), ')
  expect(code).toMatch(/fyrqo::js::Key::fixed\("sizes"\).*fyrqo::Value::str\("50vw"\)/)
  // Without the build (portability checks), an image import is `undefined`.
  expect(emit(source)).toContain(
    "pub fn file_hero() -> fyrqo::Result<&'static fyrqo::Value> { Ok(FILE_hero.data(|| fyrqo::Value::Undefined)) }",
  )
})

test('fyrqo/image: only <Image> is portable', () => {
  fails(
    `import { renderImage } from 'fyrqo/image'
export default function P() { return <p>{renderImage({ src: '/a.jpg', alt: '' })}</p> }`,
    /renderImage/,
  )
})

test('a keyed <For> passes accessors: each row renders once, with its item and position', () => {
  const code = emit(`import { For } from 'fyrqo'
export default function P(props: { todos: { id: string; title: string }[] }) {
  return <ul><For each={props.todos} key={(t) => t.id}>{(todo, i) => <li>{todo().title} {i()}</li>}</For></ul>
}`)
  expect(code).toContain('let v_todo: fyrqo::Value = __item')
  expect(code).toContain('let v_i: fyrqo::Value = fyrqo::Value::from(__i')
  expect(code).toContain('v_todo.clone()')
  fails(
    `import { For } from 'fyrqo'
export default function P(props: { todos: { id: string }[] }) {
  return <ul><For each={props.todos} key={(t) => t.id}>{(todo) => <li>{todo.id}</li>}</For></ul>
}`,
    /`todo` is an accessor in a keyed `<For>`: call it, `todo\(\)`/,
  )
  fails(
    `import { For } from 'fyrqo'
export default function P(props: { todos: { id: string }[] }) {
  return <ul><For each={props.todos} key={(t) => t.id}>{({ id }) => <li>{id}</li>}</For></ul>
}`,
    /passes accessors: name them/,
  )
})

test('a `message()` that nothing extracted stops the build, with the way to extract it', () => {
  const source = `import { message } from 'fyrqo/i18n'
export const title = () => message('About us')
export default function P() { return <h1>{title().key}</h1> }`
  expect(() => emit(source)).toThrow(
    '`message()` is found in .tsx files and in those `i18n.scripts` names. Add this file there.',
  )
})

test('a `message()` of a value is looked up among the texts of `i18n.content`', () => {
  const code = emit(`import { message, resolveMessage } from 'fyrqo/i18n'
export default function P(props: { title: string }) { return <h1>{resolveMessage(message(props.title, 'menu'))}</h1> }`)
  expect(code).toMatch(/resolve_message\(Some\(&r\), &fyrqo::i18n::deferred\(&.*title.*"menu"/)
})

test('compiled messages become fyrqo::i18n lookups, tags render inline', () => {
  const code = emit(`import { l, m, plural, select, t, locale, locales } from '@fyrqo/i18n'
import { For } from 'fyrqo'
export default function P(props: { n: number; g: string }) {
  return (
    <div title={t(3, "Hi {who}", { who: props.g })} lang={locale()}>
      {m(1, "Read <0>more</0> or <1/>", { n: props.n }, [(c) => <a href={l("/about")}>{c}</a>, () => <code>x</code>])}
      {plural(props.n, { one: '# item', other: '# items' }, 2)}
      {select(props.g, { f: 'She', other: 'They' })}
      <For each={locales}>{(x) => <span>{x.name}</span>}</For>
    </div>
  )
}`)
  expect(code).toContain('fyrqo::i18n::t(r.i18n(), 3u32, "Hi {who}", &')
  expect(code).toContain('fyrqo::i18n::message(r.i18n(), 1u32, "Read <0>more</0> or <1/>")')
  expect(code).toContain('fyrqo::i18n::Token::Tag(')
  expect(code).toContain('fyrqo::i18n::l(r.i18n(), &fyrqo::Value::str("/about")')
  expect(code).toContain('fyrqo::i18n::plural(r.i18n(), &')
  expect(code).toContain(', Some(2u32), None, &fyrqo::Value::Undefined)')
  expect(code).toContain('fyrqo::i18n::select(&')
  expect(code).toContain('fyrqo::i18n::locale(&r)')
  expect(code).toContain('fyrqo::i18n::locales(r.i18n())')
})

test('messages need a render context: loaders use ctx.locale', () => {
  const code = emit(`export function loader(ctx) { return { lang: ctx.locale } }
export default function P() { return <p /> }`)
  expect(code).toContain('ctx.member("locale")')
  expect(() =>
    emit(`import { t } from '@fyrqo/i18n'
export function loader() { return { x: t(1, "Hi") } }
export default function P() { return <p /> }`),
  ).toThrow(/use it in components/)
})

test('a preference reads the reader value while rendering', () => {
  const code = emit(`import { preference } from 'fyrqo/store'
export const size = preference('textSize', { values: ['normal', 'large'], default: 'normal' })
export default function P() { return <p data-big={size.value === 'large'}>x</p> }`)
  expect(code).toContain('r.preference("textSize")')
  expect(code).not.toContain('k_size')
  fails(
    `import { preference } from 'fyrqo/store'
const name = 'x'
export const size = preference(name, { values: ['a'], default: 'a' })
export default function P() { return <p>{size.value}</p> }`,
    /string literal/,
  )
})

test('try: the catch handler runs before the finalizer, and a finalizer return wins', () => {
  const code = emitEndpoint(`
    import { json } from 'fyrqo/server'
    export async function GET() {
      let log = ''
      try {
        throw new Error('boom')
      } catch {
        log += 'caught'
      } finally {
        log += 'cleaned'
      }
      return json({ log })
    }`)
  // ECMAScript order: try, then catch on a throw, then finally with the pending completion.
  expect(code.indexOf('"caught"')).toBeGreaterThan(-1)
  expect(code.indexOf('"caught"')).toBeLessThan(code.indexOf('"cleaned"'))
  // A rethrow from the handler still runs the finalizer before propagating.
  const rethrow = emitEndpoint(`
    import { json } from 'fyrqo/server'
    export async function GET() {
      try {
        throw new Error('a')
      } catch (e) {
        throw e
      } finally {
        console.log('cleaned')
      }
    }`)
  const handler = rethrow.search(/return Err\(fyrqo::answers::thrown\(&v_e/)
  expect(handler).toBeGreaterThan(-1)
  expect(handler).toBeLessThan(rethrow.search(/match __try\d+ \{ Ok\(Some/))
  // A `return` in the finalizer applies after the pending completion was settled, so it wins.
  const fin = emitEndpoint(`
    import { json } from 'fyrqo/server'
    export async function GET() {
      try {
        return json({ from: 'try' })
      } finally {
        return json({ from: 'finally' })
      }
    }`)
  expect(fin.indexOf('"finally"')).toBeLessThan(fin.search(/match __try\d+ \{ Ok\(Some/))
})

test('switch: cases are selected before fall-through, a middle default only when none match', () => {
  const code = emit(`export function loader(ctx) {
  const v = ctx.url.searchParams.get('v')
  let out = ''
  switch (v) {
    case 'a':
      out += 'a;'
    case 'b':
      out += 'b;'
      break
    default:
      out += 'default;'
    case 'c':
      if (out === '') {
        out += 'c;'
        break
      }
      out += 'after;'
  }
  return { out }
}
export default function P() { return <p /> }`)
  // Every case test is tried before the default; then the bodies run from the selected case on.
  const select = code.search(/let __case\d+: usize =/)
  expect(select).toBeGreaterThan(-1)
  for (const t of ['"a"', '"b"', '"c"']) expect(code.indexOf(t)).toBeGreaterThan(select)
  expect(code.indexOf('"c"')).toBeLessThan(code.indexOf('"a;"'))
  expect(code).toMatch(/if __case\d+ <= 3 \{/)
  // A `break` nested in an `if` leaves the switch.
  expect(code.match(/break '__switch\d+;/g)?.length).toBe(2)
})

test('optional arguments of built-ins reach the runtime; others are compile errors', () => {
  const code = emit(`export function loader() {
  const s = 'red,green,blue'
  return {
    a: parseInt('101', 2),
    b: Number.parseInt('ff', 16),
    c: s.split(',', 2),
    d: s.includes('red', 1),
    e: s.startsWith('green', 4),
    f: s.endsWith('red', 3),
    g: s.indexOf('e', 2),
    h: [1].concat([2], 3),
  }
}
export default function P() { return <p /> }`)
  expect(code).toMatch(/parse_int_radix\(&fyrqo::Value::str\("101"\), &fyrqo::Value::Number\(2/)
  expect(code).toMatch(/parse_int_radix\(&fyrqo::Value::str\("ff"\), &fyrqo::Value::Number\(16/)
  expect(code).toMatch(
    /fyrqo::js::split\(&v_s, &fyrqo::Value::str\(","\), &fyrqo::Value::Number\(2/,
  )
  for (const m of ['includes_from(', 'starts_with_at(', 'ends_with_at(']) expect(code).toContain(m)
  expect(code).toContain('index_of_from(')
  expect(code).toMatch(/\.concat\(&.*\)\.concat\(&fyrqo::Value::Number\(3/)
  fails('export function loader() { return JSON.stringify({}, null, 2) }', /JSON.stringify\(\)/)
  fails('export function loader() { return { s: (255).toString(16) } }', /toString\(radix\)/)
  fails('export function loader() { return [1].map((x) => x, null) }', /takes one argument/)
  fails('export function loader() { return Math.round(1, 2) }', /Math.round\(\)` takes one/)
  fails("export function loader() { return 'a'.trim(1) }", /takes no arguments/)
})

test('for…of, array spread and array destructuring read what JavaScript iterates', () => {
  // A string is iterated by code point and an array by item, so none of them assumes an array.
  const code = emit(`export function loader() {
  let chars = ''
  for (const ch of 'A😀B') chars += ch
  const [first, ...rest] = chars
  return { chars, first, rest, all: [...chars, ...rest] }
}
export default function P() { return <p /> }`)
  expect(code.match(/fyrqo::js::iterable\(&/g)).toHaveLength(4)
  expect(code).toMatch(
    /let (__arr\d+) = fyrqo::js::iterable\(&.*\)\?; for __it\d+ in \1\.items\(\)/,
  )
  expect(code).toMatch(/let (__a\d+) = fyrqo::js::iterable\(&.*\)\?;.*\1\.get\("0"\)/)
  expect(code).toContain('fyrqo::js::Item::Many(fyrqo::js::iterable(&')
})

test('an array method that returns an iterator is not an object helper', () => {
  // `xs.keys()` gives indices as numbers and `Object.keys(xs)` as strings; only arrays have the first.
  const code = emit(`export function loader(ctx) {
  const xs = ['a', 'b']
  let out = ''
  for (const i of xs.keys()) out += i
  for (const x of xs.values()) out += x
  for (const [i, x] of xs.entries()) out += i + x
  return { out, keys: Object.keys(xs), values: Object.values(ctx.locals), entries: Object.entries(xs) }
}
export default function P() { return <p /> }`)
  for (const call of ['keys', 'values', 'entries']) expect(code).toContain(`fyrqo::js::${call}(&`)
  expect(code).toContain('fyrqo::js::object_entries(&')
  expect(code.match(/\.keys\(\)/g)).toHaveLength(1)
  expect(code.match(/\.values\(\)/g)).toHaveLength(1)
})

test('what the Rust build cannot iterate stops the build', () => {
  const loader = (body: string): string =>
    `export async function loader(ctx) { ${body} }\nexport default function P() { return <p /> }`
  fails(
    loader('for (const x of { a: 1 }) console.log(x)'),
    /An object is not iterable.*Object\.entries/,
  )
  fails(loader('return [...{ a: 1 }]'), /An object is not iterable/)
  fails(loader('const [a] = { a: 1 }; return a'), /An object is not iterable/)
  fails(loader('for (const x of 5) console.log(x)'), /`5` is not iterable/)
  fails(loader('return [...null]'), /`null` is not iterable/)
  fails(loader('return Array.from("ab")'), /`Array\.from\(\)` is not portable/)
  fails(loader('for await (const x of [1]) console.log(x)'), /`for await` is not portable/)
  fails(loader('for (const k in { a: 1 }) console.log(k)'), /`for … in` is not portable/)
  // URLSearchParams and FormData are iterable in JavaScript; here only `get(name)` reads them.
  const only = /`searchParams` of a URL is not portable: .* and `searchParams\.get\(name\)`/
  fails(loader('for (const [k, v] of ctx.url.searchParams) console.log(k, v)'), only)
  fails(loader('return [...ctx.url.searchParams]'), only)
  fails(loader('return ctx.url.searchParams.has("q")'), only)
  const form = 'const form = await ctx.request.formData();'
  const fields = /A form's fields are read by name in portable code: `form\.get\(name\)`/
  fails(loader(`${form} for (const [k, v] of form) console.log(k, v)`), fields)
  fails(loader(`${form} return [...form]`), fields)
  fails(loader(`${form} const [first] = form; return first`), fields)
  fails(loader(`${form} return [...form.entries()]`), fields)
})

test('a posted form has no fields as an object, so reading one that way stops the build', () => {
  const loader = (body: string): string =>
    `export async function loader(ctx) { ${body} }\nexport default function P() { return <p /> }`
  const fields = /A form's fields are read by name in portable code: `form\.get\(name\)`/
  for (const read of [
    'form.email',
    'form[ctx.params.name]',
    '{ ...form }',
    'Object.keys(form)',
    'Object.entries(form)',
    '(await ctx.request.formData()).email',
  ])
    fails(loader(`const form = await ctx.request.formData(); return ${read}`), fields)
  fails(loader('const { email } = await ctx.request.formData(); return email'), fields)
  fails(
    `function email(form: FormData) { return form.email }\nexport default function P() { return <p /> }`,
    fields,
  )
  // Its JSON has them where a FormData has a `toJSON`, as in Bun.
  expect(
    emit(loader(`const form = await ctx.request.formData(); return JSON.stringify(form)`)),
  ).toContain('.to_json()')
})

test('a posted form keeps its files, and a file is read as text', () => {
  const code = emitEndpoint(`import { error, json } from 'fyrqo/server'
export async function POST(ctx) {
  const form = await ctx.request.formData()
  const file = form.get('notes')
  if (file === null || typeof file === 'string') throw error(400, 'Attach the file')
  return json({ name: file.name, size: file.size, text: await file.text(), logo: await form.get('logo').text() })
}`)
  // Not the reader of a validated body, which keeps a form's text fields only: `form.get('notes')` was null.
  expect(code).toContain('ctx.form_data().await?')
  expect(code).not.toContain('form_value(')
  expect(code).toContain('fyrqo::js::file_text(&v_file.clone())?')
  expect(code).toMatch(/fyrqo::js::file_text\(&[^;]*"logo"[^;]*\)\?/)
  expect(code).toMatch(/v_file\.read\("size"\)\?/)
  // The body and a stored file keep their own readers.
  const others = emitEndpoint(`import { json } from 'fyrqo/server'
export async function POST(ctx) {
  return json({ body: await ctx.request.text(), stored: await (await ctx.files.get('a.txt'))?.text() })
}`)
  expect(others).toContain('ctx.text().await?')
  expect(others).toContain('ctx.files_text(&')
  expect(others).not.toContain('file_text(')
  const action = (body: string): string =>
    `export async function loader(ctx) { const form = await ctx.request.formData(); const file = form.get('f'); ${body} }\nexport default function P() { return <p /> }`
  fails(
    action('return { n: (await file.arrayBuffer()).byteLength }'),
    /`\.arrayBuffer\(\)` is not portable: a body or an uploaded file is read as text/,
  )
  fails(
    action('return { t: file.text() }'),
    /`\.text\(\)` is portable in three places, each awaited/,
  )
  fails(action('return { t: await file.text("utf-8") }'), /`\.text\(\)` takes no arguments/)
  fails(action('return { f: file instanceof File }'), /not portable|not defined/)
  // A value that is not a field of the form has nothing to read natively: the build says so.
  fails(
    action('const request = ctx.request; return { t: await request.text() }'),
    /Read `ctx.request` directly/,
  )
})

/** The Rust of one endpoint body (`ctx` in scope), without platform bindings. */
const endpoint = (body: string): string => {
  const scan = scanModule(
    '/app/src/routes/api/+server.ts',
    'src/routes/api/+server.ts',
    `import { json } from 'fyrqo/server'\nexport async function GET(ctx) {\n${body}\n}`,
  )
  return emitModule(scan, { resolve: () => undefined })
}

const failsEndpoint = (body: string, message: string | RegExp): PortableError => {
  try {
    endpoint(body)
  } catch (e) {
    expect(e).toBeInstanceOf(PortableError)
    expect((e as Error).message).toMatch(message)
    return e as PortableError
  }
  throw new Error('expected a PortableError')
}

test('new Date(value).toISOString() parses the value as JavaScript does, or says why not (audit 64)', () => {
  const code = endpoint(
    "const at = ctx.url.searchParams.get('at'); return json({ a: new Date(at).toISOString(), b: new Date('2026-12-12T15:15:30+05:30').toISOString(), c: new Date(0).toISOString() })",
  )
  // Read as a date, not coerced to a number: an ISO string was the epoch.
  expect(code).toContain('fyrqo::js::date_iso(&')
  expect(code).not.toContain('.to_number()))')
  expect(code).not.toContain('iso_string(')
  // A literal the Rust build can't read the way JavaScript does stops the build at the expression.
  failsEndpoint(
    "return json({ t: new Date('2026-12-12T10:00').toISOString() })",
    /no offset.*local time zone.*`Z`.*`\+05:30`/,
  )
  failsEndpoint(
    "return json({ t: new Date('Dec 12 2026').toISOString() })",
    /ECMAScript date-time string format/,
  )
  failsEndpoint(
    "return json({ t: new Date('2026-13-01').toISOString() })",
    /Invalid Date.*RangeError/,
  )
  // The fields form is local time, and its second argument was dropped: `new Date(2026)` is 2 seconds past 1970.
  failsEndpoint(
    'return json({ t: new Date(2026, 11, 12).toISOString() })',
    /`new Date\(\)` takes one argument in portable code/,
  )
  failsEndpoint(
    "return json({ t: new Date('2026-12-12Z').toISOString('x') })",
    /`\.toISOString\(\)` takes no arguments/,
  )
})

test('an optional chain short-circuits as a whole, arguments included (audit 65)', () => {
  const code = endpoint(
    "const city = ctx.url.searchParams.get('city'); return json({ list: city?.trim().toLowerCase() ?? 'all', tags: city?.split(',') ?? ['all'], n: city?.length ?? -1 })",
  )
  // Each `?.` leaves the whole chain with `undefined`: `trim()` and `toLowerCase()` never see a null.
  const chain =
    /'(__chain\d+): \{ \(\{ let (__oc\d+) = &v_city; if \2\.is_nullish\(\) \{ break '\1 fyrqo::Value::Undefined; \} \2 \}\)\.on\(fyrqo::js::kind::TEXT, "city\?\.trim"\)\?\.trim\(\)\.to_lower_case\(\) \}/
  expect(code).toMatch(chain)
  expect(code).toMatch(
    /fyrqo::js::split\(\(\{ let (__oc\d+) = &v_city; if \1\.is_nullish\(\) \{ break '__chain\d+ fyrqo::Value::Undefined; \} \1 \}\)\.on\(fyrqo::js::kind::TEXT, "city\?\.split"\)\?, &fyrqo::Value::str\(","\)/,
  )
  expect(code).toMatch(
    /is_nullish\(\) \{ break '__chain\d+ fyrqo::Value::Undefined; \} __oc\d+ \}\)\.length\(\)/,
  )
  // Arguments come after the check: `a?.b(f())` calls nothing when `a` is missing.
  const args = endpoint(
    "const a = ctx.url.searchParams.get('a'); return json({ x: a?.padStart(a.length + 2, '*').toUpperCase() })",
  )
  expect(args).toMatch(
    /break '__chain\d+ fyrqo::Value::Undefined; \} __oc\d+ \}\);\s+let (__a\d+) = fyrqo::js::add\(.*\.try_pad_start\(&\1, /,
  )
  // Nested chains: each has its own label; a member, a computed member, and a method on a property.
  const nested = endpoint(
    'const body = await ctx.request.json(); return json({ a: body?.user?.name?.trim(), b: body?.tags?.[0], c: body.list?.map((x) => x?.id) })',
  )
  expect(nested.match(/break '__chain\d+/g)?.length).toBe(7)
  expect(nested).toMatch(/__oc\d+ \}\)\.index\(&fyrqo::Value::Number\(0\.0\)\)/)
  // A chain with no `?.` the Rust build has to check (`ctx` always exists) has no label.
  expect(endpoint('return json({ m: ctx?.request.method })')).not.toContain("'__chain")
  // `?.()` asks whether a function exists: in portable code every callable one does.
  failsEndpoint(
    "const s = ctx.url.searchParams.get('s'); return json({ t: s?.trim?.() })",
    /`\?\.\(\)` is not portable/,
  )
})

test('a ctx field is read before its own properties, not in their place', () => {
  // `ctx.locals.user.name` was `ctx.local("user")`, and `ctx.params.id.length` the id itself.
  const code = endpoint(
    'return json({ name: ctx.locals.user.name, n: ctx.params.id.length, m: ctx.request.method.length })',
  )
  expect(code).toContain('ctx.local("user").read("name")?')
  expect(code).toContain('fyrqo::Value::from(ctx.param("id").map(str::to_string)).read("length")?')
  expect(code).toContain('fyrqo::Value::str(ctx.method.as_str()).read("length")?')
})

test("split('') stops the build, and a separator the build can't see is checked when it runs (audit 66)", () => {
  // An emoji is two UTF-16 units: `split('')` gives each half, which a Rust string can't hold.
  failsEndpoint(
    "return json({ chars: 'Order 📦 paid'.split('') })",
    /`split\(''\)` cuts a character outside the Basic Multilingual Plane.*`\[\.\.\.text\]`/,
  )
  failsEndpoint("return json({ chars: 'abc'.split(``, 2) })", /`split\(''\)`/)
  const code = endpoint(
    "const sep = ctx.url.searchParams.get('sep'); const s = 'a📦,b'; return json({ a: s.split(sep), b: s.split(',', 1), c: s.split('📦') })",
  )
  expect(code).toContain('fyrqo::js::split(&v_s, &v_sep.clone(), &fyrqo::Value::Undefined)?')
  expect(code).toContain(
    'fyrqo::js::split(&v_s, &fyrqo::Value::str(","), &fyrqo::Value::Number(1.0))?',
  )
})

test('before and after hooks: wired on the app, layouts and routes, background ones deferred', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-rs-'))
  const files: Record<string, string> = {
    'src/routes/+layout.tsx':
      "async function tag(ctx) { return { locals: { area: 'all' } } }\nexport const before = [tag]\nexport default function L(props) { return <main>{props.children}</main> }",
    'src/routes/+page.tsx': 'export default function H() { return <h1>Home</h1> }',
    'src/routes/api/+server.ts':
      "import { background, json } from 'fyrqo/server'\nasync function log({ ctx, response }) { ctx.audit('seen', {}) }\nasync function stamp({ response }) { response.headers.set('x-a', '1') }\nexport const after = [stamp, background(log)]\nexport async function GET(ctx) { ctx.defer(async () => { ctx.audit('later', {}) }); return json({ ok: true }) }",
    'src/hooks.ts':
      "async function who(ctx) { return { locals: { app: 'x' } } }\nexport const before = [who]",
  }
  for (const [f, s] of Object.entries(files)) {
    mkdirSync(dirname(join(root, f)), { recursive: true })
    writeFileSync(join(root, f), s)
  }
  const app = await compileRustApp({ root, srcDir: join(root, 'src') })
  expect(app.code).toContain('b = b.before(fyrqo::app::before_fn(m_src_hooks::f_who));')
  expect(app.code).toContain(
    'before: vec![fyrqo::app::before_fn(m_src_routes_layout::f_tag)], after: vec![]',
  )
  expect(app.code).toContain(
    'e.after = vec![fyrqo::app::after_fn(m_src_routes_api_server::f_stamp), fyrqo::app::background_after(fyrqo::app::after_fn(m_src_routes_api_server::f_log))];',
  )
  const api = app.code
  expect(api).toContain(
    'pub async fn f_stamp(ctx: std::sync::Arc<fyrqo::Ctx>, response: fyrqo::Response) -> fyrqo::Result<fyrqo::Response>',
  )
  expect(api).toContain('Ok(res_response)')
  expect(api).toContain('.defer(__task).await')
  // The lists are wiring, not values: no `k_after()`.
  expect(api).not.toContain('k_after')
})

test('a hook list that names anything but functions of the module is not portable', () => {
  fails(
    'export const before = [() => ({})]\nexport default function P() { return <p /> }',
    /Name each hook in `before`/,
  )
  fails(
    'const auth = 1\nexport const before = [auth]\nexport default function P() { return <p /> }',
    /`auth` in `before` must be a function declared in this module/,
  )
})

test('ctx.path reads the path the route was found by', () => {
  const code = emitEndpoint(
    `import { json } from 'fyrqo/server'\nexport async function GET(ctx) { return json({ path: ctx.path, admin: ctx.path.startsWith('/admin') }) }`,
  )
  expect(code).toContain('fyrqo::Value::str(ctx.path())')
})

test('ctx.route reads the route id the runtime set', () => {
  const code = emitEndpoint(
    `import { json } from 'fyrqo/server'\nexport async function GET(ctx) { return json({ id: ctx.route.id, route: ctx.route }) }`,
  )
  expect(code).toContain('ctx.route_value().get("id")')
  expect(code).toContain('ctx.route_value()')
})

test("a channel's `before` hooks and a crate's #[fyrqo::before]/#[fyrqo::after] hooks are wired in", async () => {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-rs-'))
  const files: Record<string, string> = {
    'src/routes/+page.tsx': 'export default function H() { return <h1>Home</h1> }',
    'src/channels/chat.ts':
      "import { error } from 'fyrqo/server'\nexport async function gate(ctx) { if (!ctx.locals.user) throw error(401, 'no') }\nexport const before = [gate]\nexport async function join(conn) { conn.join('lobby') }",
    'src/hooks.ts':
      "import { tenant, stamp } from 'rust:tools'\nexport const before = [tenant]\nexport const after = [stamp]",
  }
  for (const [f, s] of Object.entries(files)) {
    mkdirSync(dirname(join(root, f)), { recursive: true })
    writeFileSync(join(root, f), s)
  }
  const hook = (name: string, which: 'before' | 'after') => ({
    crate: 'tools',
    name,
    wrapper: `tools::auth::__fyrqo_export_${name}`,
    params: [],
    ret: '()',
    async: true,
    file: '/x/auth.rs',
    hook: which,
  })
  const crates = [
    {
      package: 'tools',
      ident: 'tools',
      dir: '/x',
      exports: [hook('tenant', 'before'), hook('stamp', 'after')],
      structs: [],
      data: [],
      worker: { scheduled: [], queues: [], objects: [] },
      codecs: [],
    },
  ]
  const app = await compileRustApp({ root, srcDir: join(root, 'src'), crates })
  // A crate's hooks are called as they are, at their path in the crate.
  expect(app.code).toContain('b = b.before(fyrqo::app::before_fn(tools::auth::tenant));')
  expect(app.code).toContain('b = b.after(fyrqo::app::after_fn(tools::auth::stamp));')
  // The channel's hook runs when a connection opens; it is no event handler.
  expect(app.code).toContain(
    '.handler("join", fyrqo::realtime::handler_fn(m_src_channels_chat::f_join)).before(fyrqo::app::before_fn(m_src_channels_chat::f_gate))',
  )
  expect(app.code).not.toContain('.handler("gate"')
})

test('plugin rules, plugins, onStart / onStop (RFC 0031) and ready: wired only where written', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-rs-'))
  const files: Record<string, string> = {
    'src/routes/(admin)/+layout.tsx':
      'export const rules = { tenant: { required: true } }\nexport default function L(props) { return <main>{props.children}</main> }',
    'src/routes/(admin)/+page.tsx':
      "import { route } from 'fyrqo/openapi'\nexport const rules = { tenant: null }\nexport const action = route({ rules: { tenant: { required: false } } }, async function save(ctx) { return { ok: true } })\nexport default function H() { return <h1>Home</h1> }",
    'src/routes/api/+server.ts':
      "import { json } from 'fyrqo/server'\nimport { route } from 'fyrqo/openapi'\nexport const rules = { tenant: {} }\nexport const POST = route({ rules: { tenant: { required: true } } }, async function post(ctx) { return json({ t: ctx.tenant }) })\nexport function GET(ctx) { return json({ t: ctx.tenant }) }",
    'src/routes/(admin)/team/+page.tsx': 'export default function T() { return <p>team</p> }',
    'src/routes/plain/+server.ts':
      "import { json } from 'fyrqo/server'\nexport function GET() { return json({}) }",
    'src/hooks.ts':
      'export async function onStart({ env }) { return env.DB }\nexport function onStop() { return 1 }\nexport const ready = async (app) => { await app.kv.get("up") }',
  }
  for (const [f, s] of Object.entries(files)) {
    mkdirSync(dirname(join(root, f)), { recursive: true })
    writeFileSync(join(root, f), s)
  }
  const plugins = [{ maker: 'my_crate::__fyrqo_export_tenant', options: '{"header":"x"}' }]
  const app = await compileRustApp({ root, srcDir: join(root, 'src'), plugins })
  /** The rule set the build resolved for a route, as the Rust app gets it (`r.rules = rule_set("…")`). */
  const ruleSet = (id: string): unknown => {
    const at = new RegExp(
      `r\\.id = ${JSON.stringify(id).replace(/[()]/g, '\\$&')}\\.to_string\\(\\); r\\.rules = fyrqo::app::rule_set\\(("(?:[^"\\\\]|\\\\.)*")\\);`,
    ).exec(app.code)
    return at?.[1] ? JSON.parse(JSON.parse(at[1])) : undefined
  }
  expect(app.code).toContain(
    'b = b.made_plugin(my_crate::__fyrqo_export_tenant(fyrqo::serde_json::from_str("{\\"header\\":\\"x\\"}").unwrap_or_default()));',
  )
  // The plugins' keys go in the route rules' own levels (RFC 0019 §7): the most specific wins, with its source.
  expect(ruleSet('(admin)')).toEqual({
    methods: {},
    page: { off: [], from: { tenant: '(admin)' }, plugins: { tenant: null } },
    action: { off: [], from: { tenant: '(admin) POST' }, plugins: { tenant: { required: false } } },
  })
  expect(ruleSet('(admin)/team')).toEqual({
    methods: {},
    page: { off: [], from: { tenant: '(admin)/+layout' }, plugins: { tenant: { required: true } } },
  })
  expect(ruleSet('api')).toEqual({
    methods: {
      GET: { off: [], from: { tenant: 'api' }, plugins: { tenant: {} } },
      POST: { off: [], from: { tenant: 'api POST' }, plugins: { tenant: { required: true } } },
    },
  })
  // A method with rules and no hooks is the plain handler.
  expect(app.code).not.toContain('with_hooks')
  // `ctx.tenant`: what the plugins derived, read as any ctx key.
  expect(app.code).toContain('ctx.member("tenant")')
  expect(app.code).toContain(
    'b = b.on_start_ctx(fyrqo::jobs::job_fn(|c, v| async move { Ok(m_src_hooks::f_onStart(c, v).await?) }));',
  )
  expect(app.code).toContain(
    'b = b.on_stop_ctx(fyrqo::jobs::job_fn(|c, v| async move { Ok(m_src_hooks::f_onStop(c, v).await?) }));',
  )
  expect(app.code).toContain(
    'b = b.ready_ctx(fyrqo::jobs::job_fn(|c, v| async move { Ok(m_src_hooks::f_ready(c, v).await?) }));',
  )
  // Nothing for routes without rules, and no plugin lines without plugins.
  expect(ruleSet('plain')).toBeUndefined()
  const bare = await compileRustApp({ root, srcDir: join(root, 'src') })
  expect(bare.code).not.toContain('made_plugin')
})

test('a folder with an error page is wired in with its path and the rules of a page in it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-rs-'))
  const page = 'export default function P() { return <p>page</p> }'
  const files: Record<string, string> = {
    'src/routes/+error.tsx': page,
    'src/routes/(staff)/+layout.tsx':
      'export const rules = { rateLimit: { limit: 5, window: 60 } }\nexport default function L(props) { return <main>{props.children}</main> }',
    'src/routes/(staff)/+404.tsx': page,
    'src/routes/(staff)/reports/+page.tsx': page,
  }
  for (const [f, s] of Object.entries(files)) {
    mkdirSync(dirname(join(root, f)), { recursive: true })
    writeFileSync(join(root, f), s)
  }
  const app = await compileRustApp({ root, srcDir: join(root, 'src') })
  const folder =
    /\("([^"]+)", fyrqo::app::rule_set\(("(?:[^"\\]|\\.)*")\), fyrqo::Fallback \{ pattern: "([^"]+)"/g
  const found = [...app.code.matchAll(folder)].map(([, id, rules, pattern]) => [
    id,
    pattern,
    JSON.parse(JSON.parse(rules ?? '')),
  ])
  // Its layout's limit, counted under the name it has for the routes there.
  const name = '(staff)/+layout'
  const rateLimit = { name, rule: { limit: 5, window: 60 } }
  const staff = { methods: {}, page: { off: [], from: { rateLimit: name }, rateLimit } }
  expect(found).toEqual([
    ['(staff)/reports', '/reports', staff],
    ['/', '/', {}],
    ['(staff)', '/', staff],
  ])
})

test('rules a Rust build cannot read are not portable', () => {
  fails(
    'const level = { tenant: null }\nexport const rules = level\nexport default function P() { return <p /> }',
    /Write `rules` as a literal/,
  )
})

test('an idempotent route requires a positive whole number of seconds on both runtimes', () => {
  for (const ttl of [0, -1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
    fails(`export const idempotent = {ttl: ${ttl}}`, /positive integer/)
  }
})

test('Rust refuses unresolved route exports instead of dropping them', () => {
  for (const name of [
    'guard',
    'before',
    'after',
    'loader',
    'action',
    'head',
    'rateLimit',
    'revalidate',
    'GET',
  ]) {
    fails(`import { shared } from './shared'; export { shared as ${name} }`, /Re-export/)
  }
  fails("export * from './guard'", /Re-export/)
  const scan = scanModule(
    '/+page.tsx',
    '+page.tsx',
    'export { seconds as revalidate }; const seconds=60',
  )
  expect(scan.options.revalidate).toEqual({ after: 60 })
})
test('context capabilities cannot silently become missing data in portable code', () => {
  for (const body of [
    'const s = ctx.session',
    'const c = ctx.kvs.cache',
    'const h = ctx.request.headers',
    'return helper(ctx)',
    'const op = ctx.kv.get("a"); return await op',
    'return await ctx.kv?.get("a")',
  ]) {
    fails(`function helper(c){return c}; export async function loader(ctx){${body}}`, /ctx|context/)
  }
  expect(emit('export function loader({params}) { return params }')).toContain(
    'ctx.member("params")',
  )
})
test('portable server rendering keeps values from untrack and data props beginning with on', () => {
  const code = emit(`import { untrack } from 'fyrqo'
 function Badge(p) { return <i>{p.onSale}</i> }
 export default function Page(){ const sale=untrack(()=>5); return <Badge onSale={sale} /> }`)
  expect(code).toContain('onSale')
  expect(code).toContain('Number(5')
})
test('a function of the app that reads what a value of Fyrqo lacks is named in a warning', () => {
  const warned = (code: string): string[] => {
    const tsOnly: string[] = []
    const scan = scanModule('/app/src/routes/+page.tsx', 'src/routes/+page.tsx', code)
    emitModule(scan, { resolve: () => undefined, tsOnly })
    return tsOnly
  }
  const caught = (text: string): string[] =>
    warned(`${text}
 export async function loader(ctx) { try { return ctx.params.x.y } catch (e) { return text(e) + text(e) } }
 export default () => <p />`)
  expect(caught('const text = (e) => e.mesage')).toEqual([
    '/app/src/routes/+page.tsx:1:23: `mesage` of a caught error is not portable: the Rust runtime has `name`, `message` and `status`. /app/src/routes/+page.tsx calls this function with one, and it reads `undefined` then.',
  ])
  expect(caught('const text = ({ message, code }) => message + code')).toHaveLength(1)
  expect(caught('function text(e) { const { code } = e; return code }')).toHaveLength(1)
  for (const fine of [
    'const text = (e) => e.name + e.message.toUpperCase() + e.status + e.stack + e.toString()',
    'const text = (e) => [{ code: 1 }].map((e) => e.code).length',
    'const text = ({ message }) => message',
  ])
    expect(caught(fine)).toEqual([])
  const head = (title: string): string[] =>
    warned(`const title = (all) => ${title}
 export function head(all) { return { title: title(all) } }
 export default () => <p />`)
  expect(head('all.requestId + all.url.hash')).toEqual([
    expect.stringContaining('`head` has no `requestId` on the Rust runtime'),
    expect.stringContaining('`hash` of a URL is not portable'),
  ])
  expect(head("all.data.name + all.url.pathname + all.url.searchParams.get('q')")).toEqual([])
})
test('a component sees that it was given a handler, whose code is not compiled', () => {
  const page = (attrs: string): string =>
    emit(`import debounce from 'lodash/debounce'
 function Badge(p) { return <i>{p.onSale}{p.onClick && 'can'}</i> }
 const price = (item) => item * 2
 const later = (fn, _ms) => fn
 const soon = (fn) => later(fn, 1)
 export default function Page(p) { const go = (n) => n; return <Badge onSale={price(4)} ${attrs}/> }`)
  const given = page('onClick={() => {}}')
  expect(given).toMatch(/fixed\("onSale"\), .*fixed\("onClick"\)\]; &NAMES \}, \[[\w:]*f_price\(/)
  expect(given).toContain('fyrqo::Value::Function')
  for (const handler of [
    'debounce(() => go(1), 200)',
    'debounce(go, 200)',
    'later(() => go(1), 200)',
    'soon(go)',
    'go.bind(null, 1)',
    'p.onClick ?? (() => {})',
    'p.readonly ? go : () => go(1)',
  ])
    expect(page(`onClick={${handler}}`)).toBe(given)
  // Whether one is there depends on the data.
  for (const [handler, test] of [
    ['p.readonly ? undefined : () => go(1)', 'v_p.get("readonly")'],
    ['p.can && (() => go(1))', 'v_p.get("can")'],
  ] as const) {
    const code = page(`onClick={${handler}}`)
    expect(code).toContain(test)
    expect(code).toContain('fyrqo::Value::Function')
  }
})
test('data of an on… prop reaches the component, or stops the build, when its call takes a function', () => {
  const page = (value: string, before = ''): string => `import { untrack } from 'fyrqo'
 function Badge(p) { return <i>{p.onSale}</i> }
 const isNew = (row) => row.new
 const pick = (rows, test) => rows[0]
 ${before}
 export default function Page(p) { return <Badge onSale={${value}} /> }`
  expect(emit(page('untrack(() => p.sale)'))).toContain(
    '[fyrqo::js::Key::fixed("onSale")]; &NAMES }, [v_p.get("sale")])',
  )
  const refused = (source: string): string[] => {
    const clientOnlyIslands: string[] = []
    const scan = scanModule('/app/src/routes/+page.tsx', 'src/routes/+page.tsx', source)
    emitModule(scan, { resolve: () => undefined, clientOnlyIslands })
    return clientOnlyIslands
  }
  expect(refused(page('pick(p.rows, isNew)'))).toEqual([
    expect.stringMatching(/`isNew` can't be used as a value here/),
  ])
  expect(refused(page('uniqBy(p.rows, isNew)', "import uniqBy from 'lodash/uniqBy'"))).toEqual([
    expect.stringMatching(/can only use Fyrqo built-ins/),
  ])
  // What a function of the component gives is read in its code.
  const local = (code: string): string =>
    emit(`import debounce from 'lodash/debounce'
 function Badge(p) { return <i>{p.onSale}</i> }
 export default function Page(p) { ${code} return <Badge onSale={wrap(() => p.sale, 1)} /> }`)
  const plain = local('const wrap = (f) => f;')
  expect(plain).toContain('c_Badge(r.clone()')
  expect(plain).not.toContain('"onSale".to_string()')
  for (const code of [
    'const wrap = (f) => () => f();',
    'const wrap = (f, ms) => debounce(f, ms);',
    'function wrap(f) { const later = () => f(); if (p.now) return f; return later }',
  ])
    expect(local(code)).toBe(plain)
  expect(local('const wrap = (f, n) => n;')).not.toBe(plain)
})
test('a mark that turns the direction of text is written as its number', () => {
  const turns = [0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069]
  for (const code of turns) {
    const mark = String.fromCodePoint(code)
    expect(rustStr(`a${mark}b`)).toBe(`"a\\u{${code.toString(16)}}b"`)
    expect(emit(`export default () => <p title="${mark}Dana">${mark}</p>`)).not.toContain(mark)
  }
})
test('module counters use a single update', () => {
  const code = emit('let n=0; export function loader() { n=n+1; n+=2; return n }')
  expect(code.match(/S_n\.update\(/g)).toHaveLength(2)
})

test('module transforms snapshot external values before locking their target', () => {
  const code = emit(`
    let events=[]
    let limit=50
    let counts={ total: 0 }
    export function loader() {
      const event={name:"added"}
      events=[...events,event].slice(-limit)
      counts={...counts,total:counts.total+1}
      events=events.concat([event])
      return {}
    }`)
  expect(code.match(/S_events\.transform\(/g)).toHaveLength(2)
  expect(code).toContain('S_counts.transform(')
  expect(code).toContain('fyrqo::js::spread_array(')
  expect(code).toContain('.slice(')
  expect(code).not.toContain('S_events.get(')
  expect(code).not.toContain('S_counts.get(')
  expect(code.indexOf('S_limit.get(')).toBeGreaterThan(-1)
  expect(code.indexOf('S_limit.get(')).toBeLessThan(code.indexOf('S_events.transform('))
})

test('module transforms reject user calls and async work under the state lock', () => {
  fails(
    'let rows=[]; function combine(rows){return rows} export function loader(){rows=combine(rows);return rows}',
    /read-modify-write/,
  )
  fails(
    'let rows=[]; async function next(){return 1} export async function loader(){rows=[...rows, await next()];return rows}',
    /read-modify-write/,
  )
})

test('portable rendering shares form values, spread ordering and hydration markers', () => {
  const code = emit(`export default function Form(p){
    return <form><button type="button" {...p} type="submit"/><textarea value={p.bio}/>
    <select value={p.country}><option value="b">B</option></select>
    <style>{p.css}</style><section aria-hidden draggable={false} /></form>
  }`)
  expect(code).toContain('fyrqo::js::merge')
  expect(code).toContain('r.with_selection(&__attrs)')
  expect(code).toContain('r.element("option"')
  expect(code).toContain('r.element("textarea"')
  expect(code).toContain('r.element("style"')
  expect(code).toContain('aria-hidden=\\"true\\" draggable=\\"false\\"')
})
