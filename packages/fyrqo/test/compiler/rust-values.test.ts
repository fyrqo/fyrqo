/**
 * The values Fyrqo hands to an app's code, on the Rust runtime: each member of their public types reads as on the
 * TypeScript runtime or stops the build. None is `undefined` because the Rust runtime lacks it.
 */
import { describe, expect, test } from 'bun:test'
import { emitModule, PortableError, scanModule } from '../../src/compiler/rust/index.ts'
import type { JobContext, JobInfo } from '../../src/jobs/index.ts'
import type { Conn } from '../../src/realtime/server.ts'
import type { RequestContext, RouteInfo, TlsInfo } from '../../src/router/index.ts'
import type { HandleError } from '../../src/server/index.ts'
import type { RunningApp } from '../../src/server/plugins.ts'
import type { TlsPeer } from '../../src/spec/index.ts'

type EmitOptions = Parameters<typeof emitModule>[1]

const PAGE = 'src/routes/+page.tsx'
const HOOKS = 'src/hooks.ts'
const CHANNEL = 'src/channels/chat.ts'
const JOB = 'src/jobs/mail.ts'

const emit = (source: string, file = PAGE, options: Partial<EmitOptions> = {}): string =>
  emitModule(scanModule(`/app/${file}`, file, source), { resolve: () => undefined, ...options })

/** Why the build stops, or `undefined` when it goes on. */
function refused(
  source: string,
  file?: string,
  options?: Partial<EmitOptions>,
): string | undefined {
  try {
    emit(source, file, options)
  } catch (e) {
    if (e instanceof PortableError) return e.message.split('\n')[0]
    throw e
  }
  return undefined
}

/**
 * How portable code uses each member of a public type: `true`, as a value; `false`, not at all; a function, in the
 * statement it gives and not as a value. The keys are the type's own: a member added there is added here too.
 */
type Use = boolean | ((value: string) => string)
type Uses<T> = Record<keyof T, Use>

const URL_USES: Uses<URL> = {
  href: true,
  origin: true,
  protocol: true,
  host: true,
  hostname: true,
  port: true,
  pathname: true,
  search: true,
  searchParams: (url) => `return ${url}.searchParams.get('q')`,
  toString: (url) => `return ${url}.toString()`,
  toJSON: false,
  hash: false,
  username: false,
  password: false,
}
const STORE_USES: Uses<Pick<RunningApp, 'kv' | 'db' | 'files' | 'kvs' | 'dbs'>> = {
  kv: (of) => `return await ${of}.kv.get('x')`,
  db: (of) => `return await ${of}.db.query('SELECT 1')`,
  files: (of) => `return await (await ${of}.files.get('x'))?.text()`,
  kvs: (of) => `return await ${of}.kvs.cache.get('x')`,
  dbs: (of) => `return await ${of}.dbs.main.query('SELECT 1')`,
}
const CHANNELS: Use = (ctx) => `${ctx}.channels.orders.to('a').emit('b', 1)`
const CONTEXT_USES: Uses<RequestContext> = {
  ...STORE_USES,
  params: true,
  search: true,
  url: true,
  path: true,
  locals: true,
  locale: true,
  route: true,
  tls: true,
  requestId: true,
  nonce: true,
  request: (ctx) => `return ${ctx}.request.headers.get('x')`,
  platform: (ctx) => `return ${ctx}.platform.env.NAME`,
  cookies: (ctx) => `return ${ctx}.cookies.get('x')`,
  session: (ctx) => `return ${ctx}.session.get('x')`,
  jobs: (ctx) => `return await ${ctx}.jobs.send('mail')`,
  channels: CHANNELS,
  audit: (ctx) => `${ctx}.audit('read')`,
  defer: (ctx) => `${ctx}.defer(async () => 1)`,
  setHeader: (ctx) => `${ctx}.setHeader('x-a', 'b')`,
}
const JOB_CONTEXT_USES: Uses<JobContext> = {
  ...STORE_USES,
  job: true,
  requestId: true,
  platform: (ctx) => `return ${ctx}.platform.env.NAME`,
  jobs: (ctx) => `return await ${ctx}.jobs.send('mail')`,
  channels: CHANNELS,
  signal: (ctx) => `return (await fetch('https://example.com', { signal: ${ctx}.signal })).ok`,
}
const CONN_USES: Uses<Conn> = {
  id: true,
  locals: true,
  url: true,
  data: true,
  platform: false,
  emit: (conn) => `${conn}.emit('a', 1)`,
  join: (conn) => `${conn}.join('a')`,
  leave: (conn) => `${conn}.leave('a')`,
  to: (conn) => `${conn}.to('a').emit('b', 1)`,
  broadcast: (conn) => `${conn}.broadcast('a', 1)`,
  presence: (conn) => `return ${conn}.presence('a')`,
  set: (conn) => `${conn}.set(1)`,
  close: (conn) => `${conn}.close(error(401, 'Signed out'))`,
}
type Failure = Parameters<HandleError>[0]
const FAILURE_USES: Uses<Failure> & Uses<Extract<Failure, { where: 'job' }>> = {
  error: true,
  status: true,
  where: true,
  job: true,
  ctx: (failure) => `return ${failure}.ctx.requestId`,
}
const APP_USES: Uses<RunningApp> = { ...STORE_USES, env: true }
const PEER_USES: Uses<TlsPeer> = { subject: true, sans: true, fingerprint256: true, notAfter: true }
const JOB_USES: Uses<JobInfo> = { id: true, name: true, attempt: true, attempts: true }
const ROUTE_USES: Uses<RouteInfo<string>> = { id: true }
const TLS_USES: Uses<TlsInfo> = { peer: true }

/**
 * Checks every use of `value`'s members, in the module `wrap` makes of a function's body. `open`: a member that is
 * no part of the type is read as it is (a plugin's).
 */
function covers(
  value: string,
  uses: Record<string, Use>,
  wrap: (body: string) => string,
  file = PAGE,
  open = false,
): void {
  const wrong: string[] = []
  const check = (body: string, works: boolean): void => {
    const why = refused(wrap(body), file)
    if ((why === undefined) !== works) wrong.push(`${body}: ${why ?? 'compiles'}`)
  }
  const all: Record<string, Use> = { ...uses, other: open }
  for (const [member, use] of Object.entries(all)) {
    check(`const x = ${value}.${member}; return x`, use === true)
    if (typeof use === 'function') check(use(value), true)
  }
  expect(wrong).toEqual([])
}

const loader = (body: string): string => `export async function loader(ctx) { ${body} }`
const job = (body: string): string => `export default job({ async run(ctx) { ${body} } })`
const joined = (body: string): string =>
  `import { error } from 'fyrqo/server'; export async function join(conn) { ${body} }`
const started = (body: string): string => `export async function onStart(app) { ${body} }`
const failed = (body: string): string => `export async function handleError(failure) { ${body} }`

test('a member of a context reads as in TypeScript or stops the build', () => {
  covers('ctx', CONTEXT_USES, loader, PAGE, true)
  covers('ctx', JOB_CONTEXT_USES, job, JOB, true)
  covers('ctx.tls', TLS_USES, loader)
  covers('ctx.tls.peer', PEER_USES, loader)
  covers('ctx.tls.peer?', PEER_USES, loader)
  covers('ctx.route', ROUTE_USES, loader)
  covers('ctx.job', JOB_USES, job, JOB)
  covers('conn', CONN_USES, joined, CHANNEL)
  // In a variable, and destructured.
  covers('peer', PEER_USES, (body) => loader(`const { peer } = ctx.tls; ${body}`))
  covers('of', ROUTE_USES, (body) => `export function loader({ route: of }) { ${body} }`)
})

test('the arguments of the hooks read as in TypeScript or stop the build', () => {
  covers('app', APP_USES, started, HOOKS)
  covers('app', APP_USES, (body) => started(body).replace('onStart', 'onStop'), HOOKS)
  covers('app', APP_USES, (body) => started(body).replace('onStart', 'ready'), HOOKS)
  covers('failure', FAILURE_USES, failed, HOOKS)
  covers('failure.ctx', { ...CONTEXT_USES, job: true }, failed, HOOKS, true)
  covers('failure.job', JOB_USES, failed, HOOKS)
  // `stack` and `cause` are optional in the type of an error: absent on the Rust runtime.
  const error: Uses<Required<Error>> = { name: true, message: true, stack: true, cause: true }
  covers('failure.error', error, failed, HOOKS)
  covers('input', { env: true }, (body) => `export function init(input) { ${body} }`, HOOKS)
  // Destructured.
  for (const [name, use] of Object.entries(STORE_USES)) {
    if (typeof use !== 'function') continue
    const body = use('app').replace('app.', '')
    expect(refused(`export async function onStart({ ${name} }) { ${body} }`, HOOKS)).toBeUndefined()
    expect(refused(`export async function onStart({ ${name}: x }) { return x }`, HOOKS)).toMatch(
      /`x` can't be passed on/,
    )
  }
  expect(
    refused('export async function onStart({ env, session }) { return env.A }', HOOKS),
  ).toMatch(
    /`session` of the app in `ready`, `onStart` and `onStop` is not portable: the Rust runtime has `env`, `kv`, `db`, `files`, `kvs` and `dbs`\./,
  )
  expect(refused('export function init({ kv }) { return 1 }', HOOKS)).toMatch(/`kv` of `init`'s/)
  expect(refused('export function handleError({ error }) { return error.code }', HOOKS)).toMatch(
    /`code` of an error is not portable: the Rust runtime has `name` and `message`\./,
  )
})

test('a caught error is the error itself, also where its text is wanted', () => {
  // Its text is that of `Error.prototype.toString()` (crates/fyrqo/tests/values.rs).
  for (const use of [
    'String(error)',
    `\`failed: \${error}\``,
    "'failed: ' + error",
    'error.toString()',
  ])
    expect(emit(loader(`try { throw new Error('x') } catch (error) { return ${use} }`))).toContain(
      'let v_error: fyrqo::Value = fyrqo::answers::caught(',
    )
})

test('a caught error has a name, a message and a status, and a check on another member stops the build', () => {
  const caught = (use: string, name = 'e'): string =>
    loader(`try { await ctx.kv.get('a') } catch (${name}) { return ${use} }`)
  for (const use of ['e.name', 'e.message', 'e.status === 404', 'e.stack', '(e as Error).cause'])
    expect(refused(caught(use))).toBeUndefined()
  const why =
    /`code` of a caught error is not portable: the Rust runtime has `name`, `message` and `status`\./
  expect(refused(caught('e.code === "SQLITE_CONSTRAINT"'))).toMatch(why)
  expect(refused(caught('code', '{ code }'))).toMatch(why)
  expect(refused(caught('e?.code'))).toMatch(why)
  const page = (body: string): string =>
    `import { Await, ErrorBoundary } from 'fyrqo'
    export default function P({ data }) { return ${body} }`
  const boundary = (use: string): string =>
    page(`<ErrorBoundary fallback={(e) => <p>{${use}}</p>}><b>{data.x}</b></ErrorBoundary>`)
  const awaited = (use: string): string =>
    page(`<Await value={data.x} error={(e) => <p>{${use}}</p>}>{(x) => <b>{x}</b>}</Await>`)
  expect(emit(boundary('e.message'))).toContain('let v_e: fyrqo::Value = e;')
  expect(refused(boundary('e.digest'))).toMatch(/`digest` of a caught error/)
  expect(refused(awaited('e.message'))).toBeUndefined()
  expect(refused(awaited('e.status'))).toMatch(/`status` of an error is not portable/)
})

test('a URL has the same members everywhere the app gets one', () => {
  const inPage = (kind: string, body: string): string =>
    `export default function ${kind}({ url }) { ${body} }`
  covers('ctx.url', URL_USES, loader)
  covers('conn.url', URL_USES, joined, CHANNEL)
  covers('url', URL_USES, (body) => loader(`const url = ctx.url; ${body}`))
  covers('url', URL_USES, (body) => joined(`const url = conn.url; ${body}`), CHANNEL)
  covers('url', URL_USES, (body) => `export async function loader({ url }) { ${body} }`)
  for (const file of ['+page', '+layout', '+error', '+404'].map((f) => `src/routes/${f}.tsx`)) {
    covers('url', URL_USES, (body) => inPage('View', body), file)
    covers('p.url', URL_USES, (body) => `export default function View(p) { ${body} }`, file)
    covers('ctx.url', URL_USES, (body) => `export function head(ctx) { ${body} }`, file)
  }
  const errorHead = (body: string): string => `export function head({ data }) { ${body} }`
  covers('data.url', URL_USES, errorHead, 'src/routes/+error.tsx')
  // A page's `data` is what its loader returned: a `url` there is the app's own.
  expect(refused(errorHead('return { title: data.url.length }'))).toBeUndefined()
  expect(refused(loader('return ctx.url.hash'))).toMatch(
    /\+page\.tsx:1:\d+: `hash` of a URL is not portable: the Rust runtime has `href`, .* and `searchParams`\./,
  )
})

test('a URL is a value: assigned, destructured and passed on', () => {
  const code = emit(
    loader(
      `const url = ctx.url; const { host } = url; return { host, a: \`\${url}\`, b: ctx.url.port }`,
    ),
  )
  expect(code).toContain('let v_url: fyrqo::Value = ctx.url.to_value();')
  expect(code).toContain('ctx.url.get("port")')
  expect(emit(joined('return conn.url.hostname'), CHANNEL)).toContain(
    'conn.url_value().get("hostname")',
  )
  // In a function of the app's own nothing says that `u` is a URL: a wrong use throws when it runs.
  const helper = emit(`function query(u) { return u.searchParams.get('q') }
    function all(u) { return u.searchParams }
    function part({ searchParams }) { return searchParams }
    ${loader('return [query(ctx.url), all(ctx.url), part(ctx.url)]')}`)
  expect(helper).toContain('fyrqo::url::search_param_of(&v_u, &fyrqo::Value::str("q"))?')
  expect(helper.match(/fyrqo::url::search_params_of\(&/g)).toHaveLength(2)
})

test('the query of a URL is used where it is, and one value of it is read by name', () => {
  const only = /A `URLSearchParams` can only be used where it is/
  for (const use of [
    'ctx.url.searchParams',
    'ctx.url["searchParams"]',
    '{ q: ctx.url.searchParams }',
  ])
    expect(refused(loader(`return ${use}`))).toMatch(only)
  expect(refused(joined('return conn.url.searchParams'), CHANNEL)).toMatch(only)
  expect(emit(joined('return conn.url.searchParams.has("q")'), CHANNEL)).toContain(
    'fyrqo::js::Pairs::of(&conn.url_value())?.has(',
  )
  expect(emit(loader('return ctx.url.searchParams.has("q")'))).toContain(
    'fyrqo::js::Pairs::from(&ctx.url).has(',
  )
  expect(refused(loader('const { searchParams } = ctx.url; return searchParams'))).toMatch(only)
  expect(
    emit(
      'export default function P({ url: { searchParams } }) { return <p>{searchParams.size}</p> }',
    ),
  ).toContain('v_searchParams.size()')
  expect(refused(loader('return ctx.url.searchParams.get("a", "b")'))).toMatch(/takes one argument/)
  expect(refused(loader('return ctx.url[ctx.params.name]'))).toMatch(/by the name of its member/)
})

test('head finds the data of the context, and says where the rest is read', () => {
  const head = (use: string): string => `export function head(ctx) { return { title: ${use} } }`
  for (const use of ['ctx.params.id', 'ctx.search.q', 'ctx.route.id', 'ctx.locale', 'ctx.data.t'])
    expect(refused(head(use))).toBeUndefined()
  for (const use of [
    'ctx.cookies.get("a")',
    'ctx.session.get("a")',
    'ctx.request.method',
    'ctx.requestId',
    'ctx.platform.env.A',
  ])
    expect(refused(head(use))).toMatch(/`head` has no `\w+` on the Rust runtime: return .* loader/)
  expect(refused('export function head({ session }) { return {} }')).toMatch(/no `session`/)
})

test('env in the hooks holds vars and secrets, and names a binding that it lacks', () => {
  const bindings = { DB: 'd1', AI: 'ai', API: 'var', TOKEN: 'secret' }
  for (const name of ['init', 'ready', 'onStart', 'onStop']) {
    const hook = (use: string): string => `export async function ${name}({ env }) { return ${use} }`
    for (const use of ['env.API', 'env.TOKEN', 'env.PORT'])
      expect(refused(hook(use), HOOKS, { bindings })).toBeUndefined()
    expect(refused(hook('env.DB'), HOOKS, { bindings })).toMatch(/`env\.DB` \(D1\) is not portable/)
    expect(refused(hook('env.AI'), HOOKS, { bindings })).toMatch(/`env\.AI` \(Workers AI\)/)
  }
})

test('the hooks run in Rust with what they are given, taken or not', () => {
  const ctx = 'ctx: std::sync::Arc<fyrqo::Ctx>, p0: fyrqo::Value'
  for (const [name, params] of [
    ['ready', ctx],
    ['onStart', ctx],
    ['onStop', ctx],
    ['handleError', ctx],
    ['init', 'p0: fyrqo::Value'],
    ['audit', 'p0: fyrqo::Value'],
    ['securityReport', 'p0: fyrqo::Value'],
  ]) {
    expect(emit(`export const ${name} = async () => 1`, HOOKS)).toContain(
      `pub async fn f_${name}(${params}) -> `,
    )
    expect(emit(`export function ${name}(input) { return 1 }`, HOOKS)).toContain(`(${params}) -> `)
  }
  expect(emit('export const head = () => ({ title: "Home" })')).toContain(
    'pub fn f_head(p0: fyrqo::Value) -> ',
  )
  // A module of the app's own may name a function `init`.
  expect(emit('export function init() { return 1 }', 'src/lib/start.ts')).toContain('f_init() -> ')
  const code = emit(
    `export async function onStart({ env, kv, db: main }) {
      await kv.set('a', env.A)
      if ((await kv.get('b')) === null) await main.run('DELETE FROM b')
    }`,
    HOOKS,
  )
  expect(code).toContain('ctx.kv_set(&fyrqo::Value::str("a"), &v_env.get("A")')
  expect(code).toContain('ctx.kv_get(&fyrqo::Value::str("b")).await?')
  expect(code).toContain('ctx.db_run(&fyrqo::Value::str("DELETE FROM b")')
  // Only a request has a cache to renew.
  const renew = "import { revalidatePath } from 'fyrqo/server'\n"
  const renews = (name: string): string =>
    `${renew}export async function ${name}() { await revalidatePath('/') }`
  expect(refused(renews('onStart'), HOOKS)).toMatch(/needs the request context/)
  expect(refused(renews('handleError'), HOOKS)).toBeUndefined()
})

test('the argument of a hook is not passed on without the context it goes with', () => {
  const helper = 'async function warm(x) { return x.kv }\n'
  const passedOn = (name: string): RegExp => new RegExp(`\`${name}\` can't be passed on: use it`)
  for (const use of ['await warm(app)', 'return { ...app }', 'const a = app', 'return [app]'])
    expect(refused(helper + started(use), HOOKS)).toMatch(passedOn('app'))
  const rest = (use: string): string =>
    `${helper}export async function onStop({ env, ...rest }) { ${use} }`
  expect(refused(rest('await warm(rest)'), HOOKS)).toMatch(passedOn('rest'))
  expect(emit(rest('await rest.kv.get("a")'), HOOKS)).toContain('ctx.kv_get(')
  expect(refused(started('let { env, ...rest } = app; await rest.kv.get("a")'), HOOKS)).toMatch(
    passedOn('rest'),
  )
  expect(emit(started('const { kv } = app; await kv.get("a")'), HOOKS)).toContain('ctx.kv_get(')
  const reports = (use: string): string =>
    `${helper}export async function handleError(input) { ${use} }`
  expect(refused(reports('await warm(input)'), HOOKS)).toMatch(passedOn('input'))
  expect(refused(reports('await warm(input.error)'), HOOKS)).toBeUndefined()
})

test('members taken from the context by name are the ones it has', () => {
  const taken = 'fyrqo::Value::str(ctx.request_id())'
  for (const source of [
    'export function handleError({ ctx: { requestId, url } }) { return requestId + url.pathname }',
    'export function handleError({ ctx }) { const { requestId, url } = ctx; return requestId + url.host }',
    'export function handleError(input) { const { requestId } = input.ctx; return requestId }',
  ])
    expect(emit(source, HOOKS)).toContain(`let v_requestId: fyrqo::Value = ${taken};`)
  expect(
    emit(loader('const { requestId, params: { id } } = ctx; return requestId + id')),
  ).toContain(`let v_requestId: fyrqo::Value = ${taken};`)
  const takes = (pattern: string, use = '1'): string =>
    loader(`const ${pattern} = ctx; return ${use}`)
  expect(refused(takes('{ url }', 'url.hash'))).toMatch(/`hash` of a URL/)
  expect(refused(takes('{ route: { path } }'))).toMatch(/`path` of `ctx\.route`/)
  expect(refused(takes('{ session: { get } }'))).toMatch(/Name `session` here/)
  expect(refused(takes('{ session }', 'session'))).toMatch(/`session` can't be/)
  expect(refused(takes('{ params, ...rest }'))).toMatch(/Name each member you take/)
})

test('a member taken in the parameter of a handler is the one of the context', () => {
  const uses = [
    "json(cookies.get('a') ?? null)",
    "json(request.headers.get('a'))",
    'json(await request.json())',
    "json(session.get('a') ?? null)",
    "json(await kv.get('a'))",
    'json([url.pathname, params.id, locals.who, requestId])',
  ]
  const names = 'cookies, request, session, kv, url, params, locals, requestId, setHeader'
  const endpoint = (parameter: string, does: string): string =>
    emit(
      `import { json } from 'fyrqo/server'\nexport const GET = async (${parameter}) => { ${does} }`,
      'src/routes/api/a/+server.ts',
    )
  const lines = (code: string): string => code.replace(/\s+/g, ' ')
  for (const use of uses) {
    const does = `setHeader('x-a', '1'); return ${use}`
    const inBody = endpoint('ctx', `const { ${names} } = ctx; ${does}`)
    expect(lines(endpoint(`{ ${names} }`, does))).toBe(lines(inBody))
  }
  const code = endpoint('{ cookies: jar }', "return json(jar.get('a') ?? null)")
  expect(code).toBe(endpoint('ctx', "return json(ctx.cookies.get('a') ?? null)"))
})

test('what a binding of Cloudflare gives has the members the Rust Worker fills in', () => {
  const bindings = { DB: 'd1', FILES: 'r2' }
  const why = (use: string): string | undefined =>
    refused(
      loader(`const env = 1; const o = await ctx.platform.env.FILES.head('a');
        const r = await ctx.platform.env.DB.prepare('DELETE FROM t').bind(1).run();
        const { results, meta } = await ctx.platform.env.DB.prepare('SELECT 1').all(); return ${use}`),
      PAGE,
      { bindings },
    )
  for (const use of [
    'o?.httpMetadata.contentType',
    'o.customMetadata.owner',
    'o.version',
    'r.meta.rows_written',
    'r.results.length',
    'results.map((row) => row.anything)',
    'meta.changed_db',
  ])
    expect(why(use)).toBeUndefined()
  expect(why('o.uploaded')).toMatch(/`uploaded` of an R2 object is not portable/)
  expect(why('o?.checksums')).toMatch(/`checksums` of an R2 object is not portable/)
  expect(why('o.httpMetadata.cacheExpiry')).toMatch(/`cacheExpiry` of `httpMetadata`/)
  expect(why('r.meta.served_by')).toMatch(/`served_by` of the `meta` of a D1 result/)
  expect(why('meta.timings')).toMatch(/`timings` of the `meta`/)
  expect(why('r.error')).toMatch(/`error` of a D1 result/)
})

test('put() of R2 gives what it stored, and takes the options the Rust Worker passes on', () => {
  const bindings = { FILES: 'r2', KV: 'kv' }
  const puts = (call: string, use = '1'): string =>
    loader(`const o = await ctx.platform.env.${call}; return ${use}`)
  const why = (call: string, use?: string): string | undefined =>
    refused(puts(call, use), PAGE, { bindings })
  expect(emit(puts("FILES.put('a', 'b')", 'o.etag'), PAGE, { bindings })).toContain(
    '.await?.unwrap_or(fyrqo::Value::Null);',
  )
  expect(why("FILES.put('a', 'b')", 'o.uploaded')).toMatch(/`uploaded` of an R2 object/)
  const only = (known: string): RegExp => new RegExp(`Only \`${known}\` is portable here`)
  const file = (options: string): string => `FILES.put('a', 'b', ${options})`
  expect(why(file("{ httpMetadata: { contentType: 'text/plain' } }"))).toBeUndefined()
  expect(why(file("{ onlyIf: { etagMatches: 'x' } }"))).toMatch(only('httpMetadata'))
  expect(why(file("{ httpMetadata: {}, customMetadata: { a: 'b' } }"))).toMatch(
    only('httpMetadata'),
  )
  expect(why(file("{ httpMetadata: { cacheControl: 'no-store' } }"))).toMatch(only('contentType'))
  expect(why("KV.put('a', 'b', { expirationTtl: 60 })")).toBeUndefined()
  expect(why("KV.put('a', 'b', { metadata: { a: 1 } })")).toMatch(only('expirationTtl'))
  expect(why("KV.get(['a', 'b'])")).toMatch(/One key at a time is portable: `await Promise\.all\(/)
  const both = 'await Promise.all([ctx.platform.env.KV.get(k), ctx.platform.env.KV.get(k)])'
  expect(refused(loader(`const k = 'a'; return ${both}`), PAGE, { bindings })).toBeUndefined()
  // Options from elsewhere are looked at when the code runs.
  const later = (call: string): string =>
    emit(
      `export const loader = async (ctx) => {
      const options = { onlyIf: { etagMatches: 'x' } }
      return await ctx.platform.env.${call}
    }\nexport default () => <p>x</p>`,
      PAGE,
      { bindings },
    )
  expect(later("FILES.put('a', 'b', options)")).toMatch(
    /js::passed_on\(&fyrqo::js::passed_on\(&v_options\.clone\(\), "httpMetadata"\)\?, "contentType"\)\?/,
  )
  expect(later("KV.put('a', 'b', options)")).toMatch(
    /js::passed_on\(&v_options\.clone\(\), "expirationTtl"\)\?/,
  )
})

describe('console', () => {
  const log = (args: string): string => `
let made = 0
const count = (x) => { made = made + 1; return x }
export const loader = ({ url }) => { console.log(${args}); return url.pathname }
export default function Page(props) { return <p>{props.data}</p> }`

  test('writes the values of its arguments, to standard output or standard error', () => {
    const written = (method: string): string =>
      emit(log("'seen', count(url.pathname)").replace('.log(', `.${method}(`))
    for (const [methods, to] of [
      [['log', 'info', 'debug'], 'fyrqo::console::out'],
      [['warn', 'error'], 'fyrqo::console::err'],
      // They keep a clock or draw a table: what their arguments run is all that is left of them.
      [['time', 'table'], 'let _ = '],
    ] as const)
      for (const method of methods) {
        const [, line = ''] = written(method).split(to)
        expect([method, line]).toEqual([
          method,
          expect.stringMatching(/^\(?&?fyrqo::Value::array\(vec!\[fyrqo::Value::str\("seen"\), /),
        ])
        expect(line).toMatch(/[\w:]*f_count\(/)
      }
    expect(emit(log('...[1, 2], 3'))).toContain('fyrqo::console::out(&fyrqo::js::spread_array(')
  })

  test('the code of an argument that only reads stands for a value that Rust can not make', () => {
    for (const args of [
      'new Date()',
      'new Date().toLocaleTimeString()',
      'url.pathname.normalize()',
      'url.pathname.localeCompare("/a")',
      'process.memoryUsage().heapUsed',
      "new Intl.NumberFormat('en').format(made)",
      "'© ' + new Date().getFullYear()",
      '[new Map([[1, 2]]).size, url.pathname.normalize()]',
      '() => count(1)',
    ]) {
      const tsOnly: string[] = []
      const code = emit(log(`url.host, ${args}`), PAGE, { tsOnly })
      const [, line = ''] = code.split('fyrqo::console::out(')
      const shown = `<${args}>`
      const text = shown.length > 22 ? 'fixed' : 'str'
      expect(line).toStartWith(
        `&fyrqo::Value::array(vec![v_url.get("host"), fyrqo::Value::${text}(${JSON.stringify(shown)})]));`,
      )
      // The build says so, with the place and with what there is instead.
      expect(tsOnly).toEqual([
        expect.stringMatching(
          /^\/app\/src\/routes\/\+page\.tsx:4:\d+: .+ The log of the Rust server /,
        ),
      ])
    }
  })

  test('any other one stops the build', () => {
    for (const args of [
      'new Date(count(1))',
      'count(1).toLocaleString()',
      'Object.keys({ a: 1 }).map(count).copyWithin(0, 1)',
      'new Intl.NumberFormat(count(1))',
      'queueMicrotask((made = 2))',
      'globalThis.start()',
    ])
      expect(refused(log(args))).toStartWith(`/app/${PAGE}:4:`)
  })
})
