/**
 * Byte-parity of the TS and Rust runtimes: builds an example with `--runtime rust`, then sends
 * the same requests to the TS handler (from the same build) and to the native binary, and
 * compares status, content type and HTML. Run: bun scripts/rust-parity.ts [exampleDir]
 */
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import {
  CACHE_IMMUTABLE,
  SERVER_TIMING_PHASES,
  TIMING_HEADER,
} from '../packages/fyrqo/src/config/defaults.ts'
import type { ClientManifest } from '../packages/fyrqo/src/spec/types.ts'
import { apiCases, type Case, json } from './rust-parity-api.ts'

const dir = resolve(process.argv[2] ?? 'examples/basic')
const skipBuild = process.argv.includes('--no-build')
const cli = resolve(import.meta.dir, '../packages/fyrqo/bin/fyrqo.ts')

if (!skipBuild) {
  const b = Bun.spawnSync(['bun', cli, 'build', '--runtime', 'rust'], {
    cwd: dir,
    stdout: 'inherit',
    stderr: 'inherit',
  })
  if (b.exitCode !== 0) process.exit(b.exitCode ?? 1)
}

const dist = join(dir, 'dist')

// The files the TS build wrote, against the spec both runtimes are generated from.
const { checkBuild } = await import('../packages/fyrqo/spec/check.ts')
const specIssues = checkBuild(join(dist, 'server'))
if (specIssues.length) {
  console.error(`build output does not match @fyrqo/spec:\n  ${specIssues.join('\n  ')}`)
  process.exit(1)
}

// The TS handler reaches `rust:` crates through the Node-API addon (the Rust build links them).
const { loadConfig } = await import('../packages/fyrqo/src/cli/config.ts')
const { findCrates } = await import('../packages/fyrqo/src/cli/crates.ts')
const { buildAddon } = await import('../packages/fyrqo/src/cli/rust.ts')
const config = await loadConfig(dir, 'production', { runtime: 'rust' })
const crates = findCrates(dir, config.backend.crate)
if (crates.some((c) => c.exports.length > 0)) {
  const addon = join(dir, '.fyrqo', 'parity', 'fyrqo-addon.node')
  if (!skipBuild || !existsSync(addon)) await buildAddon(config, crates, addon, { release: false })
  process.env.FYRQO_ADDON = addon
}

// The session keys both runtimes read (`app.session` in examples/basic): a cookie one seals, the other opens.
process.env.SESSION_SECRET ??= 'parity-session-key-0123456789abcdef'
const { handler } = (await import(join(dist, 'server', 'entry.js'))) as {
  handler: (r: Request, platform?: unknown) => Promise<Response>
}

const PROFILE_TOKEN = 'parity-profile'
// examples/basic's `/api/upstream` calls this server (`UPSTREAM_URL`), from both runtimes (RFC 0025).
const { compareOutbound, startUpstream } = await import('./parity-outbound.ts')
const { startLocal } = await import('./local-server.ts')
const upstream = startUpstream()
const { proc, origin } = await startLocal(
  'the Rust server',
  (p) =>
    Bun.spawn([join(dist, 'server', 'app'), '--port', String(p), '--host', '127.0.0.1'], {
      env: {
        ...process.env,
        FYRQO_DIST: dist,
        // The soak looks for leaks. glibc gives each thread its own heap arena and grows them slowly under load (from
        // about 220 to 290 MB over 200,000 requests, on main as on this branch): with two, the binary stays at 126 to
        // 134 MB, so only a leak can fail the soak. How many arenas a server should run with is a capacity question.
        MALLOC_ARENA_MAX: '2',
        // `server.profile` of examples/basic: `Server-Timing` goes to requests with this token (`serverTiming` below).
        FYRQO_PROFILE_TOKEN: PROFILE_TOKEN,
        UPSTREAM_URL: upstream.url,
      },
      stdout: 'pipe',
      stderr: 'inherit',
    }),
  '/_fyrqo/health',
)

const html = { accept: 'text/html' }
/** examples/basic covers every feature; other examples (rust-app) get a short list. */
const basic = dir.endsWith(join('examples', 'basic'))
const rustAppCases: Case[] = [
  { path: '/', headers: html },
  { path: '/greet/Ada', headers: html },
  { path: '/greet/Ada%20Lovelace', headers: html },
  { path: '/greet/%20', headers: html },
  { path: '/api/hello?name=Grace%20Hopper' },
  { path: '/api/hello' },
  // The default `api.securityCheck` (`'document'`): a route's `security` lets a request without the credential in.
  { path: '/api/documented' },
  { path: '/api/documented', headers: { authorization: 'Bearer t' } },
  { path: '/missing', headers: html },
  // Stores (RFC 0016): the request's cart, filled by a hook and the loader, and the `app` store of visits, handed to
  // the island in the same bytes; the visits count on in step on both runtimes.
  { path: '/cart', headers: html },
  { path: '/cart?add=pen,cup,pen', headers: html },
  { path: '/cart?add=%3C/script%3E%E2%80%A8', headers: html },
  { path: '/api/cart' },
  { path: '/api/cart?add=ink' },
  // The tenant plugin (RFC 0031): `ctx.tenant` from a header, its rule (`required`, and `null` off), its `after`.
  { path: '/api/tenant' },
  { path: '/api/tenant', headers: { 'x-tenant-id': 'acme' } },
  { path: '/api/tenant/open' },
  { path: '/api/tenant/open', headers: { 'x-tenant-id': 'acme' } },
  // Body codecs (RFC 0031 §6): NDJSON in src/hooks.ts and in server/src/codecs.rs. Read by Content-Type, written by
  // Accept, and the same 400, 406 and 415 problems.
  ...[
    { type: 'application/json', accept: 'application/x-ndjson', body: '[{"n":1},{"n":2}]' },
    { type: 'application/x-ndjson', accept: '', body: '{"n":1}\n{"n":2}\n' },
    {
      type: 'application/x-ndjson',
      accept: 'application/json;q=0.5, */*;q=0.9',
      body: '{"n":3}\n',
    },
    { type: 'application/x-ndjson', accept: '', body: '{"n":1}\nnope\n' },
    { type: 'application/x-ndjson', accept: '', body: '{"n":"one"}\n' },
    { type: 'application/xml', accept: '', body: '<n>1</n>' },
    { type: 'application/json', accept: 'application/*;q=0, text/html', body: '[]' },
    // Over the route's `bodyLimit` (256 bytes): the 413, before the codec decodes anything.
    { type: 'application/x-ndjson', accept: '', body: '{"n":1}\n'.repeat(40) },
  ].map(
    (c): Case => ({
      path: '/api/lines',
      method: 'POST',
      headers: { 'content-type': c.type, ...(c.accept ? { accept: c.accept } : {}) },
      body: c.body,
    }),
  ),
  // The response cache keeps one copy per type `Accept` picks: JSON, then NDJSON, then each again from its copy.
  ...['', 'application/x-ndjson', 'application/json', 'application/x-ndjson'].map(
    (accept): Case => ({ path: '/api/lines', ...(accept ? { headers: { accept } } : {}) }),
  ),
]
const basicCases: Case[] = [
  { path: '/', headers: html },
  { path: '/counter', headers: html },
  { path: '/news', headers: html },
  { path: '/stream?slow=40', headers: html },
  { path: '/stream/async', headers: html },
  { path: '/chart', headers: html },
  // Typed search params (`export const search`): parsed, defaulted, invalid values dropped.
  { path: '/search', headers: html },
  { path: '/search?q=rust&page=2', headers: html },
  { path: '/search?q=a%20b&page=0', headers: html },
  { path: '/search?page=abc&q=i', headers: html },
  { path: '/errors/private', headers: html },
  { path: '/errors/crash', headers: html },
  { path: '/errors/broken-island', headers: html },
  { path: '/errors/missing', headers: html },
  { path: '/missing', headers: html },
  { path: '/missing' },
  { path: '/counter/', headers: html },
  {
    path: '/news/refresh',
    method: 'POST',
    headers: { origin: 'http://localhost', 'content-type': 'application/json' },
  },
  // ctx.db / ctx.kv / try-catch: the same sequence on both runtimes.
  { path: '/api/notes' },
  { path: '/api/notes', method: 'POST', headers: json, body: '{"text":" first "}' },
  // The same key again: the first answer, no second note; another body with it: 422.
  {
    path: '/api/notes',
    method: 'POST',
    headers: { ...json, 'idempotency-key': '"note-1"' },
    body: '{"text":"once"}',
  },
  {
    path: '/api/notes',
    method: 'POST',
    headers: { ...json, 'idempotency-key': '"note-1"' },
    body: '{"text":"once"}',
  },
  {
    path: '/api/notes',
    method: 'POST',
    headers: { ...json, 'idempotency-key': '"note-1"' },
    body: '{"text":"twice"}',
  },
  { path: '/api/notes', method: 'POST', headers: json, body: 'not json' },
  { path: '/api/notes', method: 'POST', headers: json, body: '{"text":""}' },
  { path: '/api/notes' },
  // rust: imports: the addon on the TS runtime, the linked crate in the Rust build.
  { path: '/api/slug?title=Hello%2C%20Big%20World!' },
  // Language semantics of compiled code: control flow and the arguments of built-ins.
  { path: '/api/hooks' },
  { path: '/api/hooks?name=Ada' },
  { path: '/api/hooks?name=nobody' },
  { path: '/api/hooks', method: 'POST', headers: json, body: '{"note":"hi"}' },
  { path: '/api/hooks', method: 'POST', headers: json, body: '{"note":1}' },
  { path: '/api/semantics' },
  // Optional chains over a query parameter: missing (above), empty, padded with two parts, an emoji.
  { path: '/api/semantics?city=' },
  { path: '/api/semantics?city=%20Paris%20,%20Lyon' },
  { path: '/api/semantics?city=%F0%9F%93%A6' },
  // An import with a byte-order mark: at the start of the body, and again inside it.
  {
    path: '/api/semantics',
    method: 'POST',
    headers: { 'content-type': 'text/csv' },
    body: '\uFEFFamount,\uFEFFnote \r\n\uFEFF19.95,paid\r\n\u00a07.5\u2003,x',
  },
  // The same import as a form: two text fields with one name, the file, and a second file.
  {
    path: '/api/semantics',
    method: 'POST',
    headers: { origin: 'http://localhost', 'content-type': 'multipart/form-data; boundary=b0' },
    body: [
      '--b0\r\nContent-Disposition: form-data; name="title"\r\n\r\nSummer',
      '--b0\r\nContent-Disposition: form-data; name="notes"; filename="notes.csv"\r\nContent-Type: text/csv\r\n\r\n\uFEFFamount,note\r\n19.95,paid',
      '--b0\r\nContent-Disposition: form-data; name="logo"; filename="logo.png"\r\nContent-Type: image/png\r\n\r\n\u0001PNG',
      '--b0\r\nContent-Disposition: form-data; name="title"\r\n\r\nWinter',
      '--b0--\r\n',
    ].join('\r\n'),
  },
  // route(): validation, RFC 9457 problems, OpenAPI document and docs page.
  { path: '/api/users/123e4567-e89b-12d3-a456-426614174000?expand=roles' },
  { path: '/api/users/123e4567-e89b-12d3-a456-426614174000?limit=0&expand=x' },
  { path: '/api/users/not-a-uuid' },
  { path: '/api/users/00000000-0000-0000-0000-000000000000' },
  {
    path: '/api/users/123e4567-e89b-12d3-a456-426614174000',
    method: 'PUT',
    headers: json,
    body: '{"name":"Grace"}',
  },
  {
    path: '/api/users/123e4567-e89b-12d3-a456-426614174000',
    method: 'PUT',
    headers: json,
    body: '{"name":"","email":"x","admin":true}',
  },
  {
    path: '/api/users/123e4567-e89b-12d3-a456-426614174000',
    method: 'PUT',
    headers: json,
    body: '{',
  },
  { path: '/openapi.json' },
  { path: '/docs/api' },
  // A typed form (RFC 0019): the action implements a contract. Invalid input renders the page again with a 400, the
  // values as sent and the field errors; valid input is coerced (`age`) before the action runs.
  { path: '/signup', headers: html },
  {
    path: '/signup',
    method: 'POST',
    headers: {
      ...html,
      origin: 'http://localhost',
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: 'name=&email=ada%3Cat%3E&age=12',
  },
  {
    path: '/signup',
    method: 'POST',
    headers: {
      ...html,
      origin: 'http://localhost',
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: 'name=Ada&email=ada%40example.com&age=36',
  },
  // A dynamic prerendered page: a slug outside its `prerender = { entries }` renders on demand.
  { path: '/titles/c', headers: html },
  // A GET endpoint with `revalidate`: the second request gets the first one's copy (`edition: 1` twice), with the
  // derived Cache-Control.
  { path: '/api/edition' },
  { path: '/api/edition' },
  ...apiCases,
]
/** examples/i18n: every locale, the redirects and 404s of locale routing, preferences. */
const translated = dir.endsWith(join('examples', 'i18n'))
const form = {
  ...html,
  origin: 'http://localhost',
  'content-type': 'application/x-www-form-urlencoded',
}
// Prerendered pages (`/`, `/es`, `/ar`) are files the Rust server serves as is: compared below.
const i18nCases: Case[] = [
  { path: '/about', headers: html },
  { path: '/about', headers: { ...html, 'accept-language': 'es-AR,es;q=0.9' } },
  { path: '/about?x=1', headers: { ...html, cookie: 'fyrqo-locale=ar', 'accept-language': 'es' } },
  {
    path: '/about',
    headers: {
      ...html,
      'accept-language': 'es',
      'user-agent': 'Mozilla/5.0 (compatible; Googlebot/2.1)',
    },
  },
  { path: '/es/about', headers: html },
  { path: '/ar/about', headers: { ...html, cookie: 'fyrqo-prefs=textSize%3Dlarge' } },
  { path: '/es/about?x=1', headers: { ...html, cookie: 'fyrqo-prefs=textSize%3Dhuge' } },
  { path: '/en/about?x=1', headers: html },
  { path: '/es-xx/about', headers: html },
  { path: '/fr', headers: html },
  { path: '/missing', headers: html },
  { path: '/es/missing', headers: html },
  { path: '/es/about', method: 'POST', headers: form, body: 'x=1' },
  { path: '/api/hello' },
  { path: '/es/api/hello' },
]
const cases = basic ? basicCases : translated ? i18nCases : rustAppCases

/** Values that differ per render by design: timestamps, timings, build-time dates. */
const normalize = (s: string): string =>
  s
    .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/g, '<time>')
    .replace(/Edition \d+/g, 'Edition N')
    // A new id per request (`ctx.requestId`), in an error page's props.
    .replace(/(requestId(?:"|&quot;):(?:"|&quot;))[\w.:-]+/g, '$1<id>')

/** A streamed page: the shell, then regions in the order they finished. */
const regions = (s: string): string => {
  const chunks = [
    ...s.matchAll(/<template data-fq="\d+">[\s\S]*?<\/template><fyrqo-swap><\/fyrqo-swap>/g),
  ].map((m) => m[0])
  let shell = s
  for (const c of chunks) shell = shell.replace(c, '')
  return `${shell}\n${chunks.sort().join('\n')}`
}

/** Of two JSON objects, every top-level key whose value differs: a fixture of many vectors names them all. */
function differingKeys(a: string, b: string): string[] {
  const object = (text: string): Record<string, unknown> | undefined => {
    try {
      const value: unknown = JSON.parse(text)
      return typeof value === 'object' && value !== null && !Array.isArray(value)
        ? { ...value }
        : undefined
    } catch {
      return undefined
    }
  }
  const [x, y] = [object(a), object(b)]
  if (!x || !y) return []
  return [...new Set([...Object.keys(x), ...Object.keys(y)])]
    .filter((k) => JSON.stringify(x[k]) !== JSON.stringify(y[k]))
    .map((k) => `${k}:\n    ts:   ${JSON.stringify(x[k])}\n    rust: ${JSON.stringify(y[k])}`)
}

// The crash route logs its error on purpose.
const logError = console.error
console.error = () => {}
let failed = 0
for (const c of cases) {
  const init = {
    method: c.method ?? 'GET',
    headers: c.headers ?? {},
    ...(c.body ? { body: c.body } : {}),
  }
  // As bytes, which is how a body arrives: Bun hands a string body back as it is, undecoded.
  const ts = await handler(
    new Request(`http://localhost${c.path}`, {
      ...init,
      ...(c.body ? { body: new TextEncoder().encode(c.body) } : {}),
    }),
  )
  const rs = await fetch(`${origin}${c.path}`, {
    ...init,
    headers: { ...init.headers, host: 'localhost' },
    redirect: 'manual',
  })
  const [a, b] = [normalize(regions(await ts.text())), normalize(regions(await rs.text()))]
  const problems: string[] = []
  if (ts.status !== rs.status) problems.push(`status ${ts.status} ≠ ${rs.status}`)
  for (const h of [
    'content-type',
    'location',
    'cache-control',
    'etag',
    'allow',
    // Set by the `after` hooks of examples/basic (RFC 0019 §6).
    'x-hooks',
    'x-hooks-route',
    // RFC 0019: the 401's challenges, an operation's lifecycle, and the version header's Vary.
    'www-authenticate',
    'deprecation',
    'sunset',
    // Set by the tenant plugin of examples/rust-app (RFC 0031).
    'x-tenant',
    ...(translated || basic ? ['vary'] : []),
  ]) {
    // The Rust server compresses: its own `Vary: accept-encoding` is not the app's.
    const own = (v: string | null): string | null =>
      h === 'vary' && v !== null
        ? v
            .split(',')
            .map((x) => x.trim())
            .filter((x) => x.toLowerCase() !== 'accept-encoding')
            .join(', ') || null
        : v
    const [x, y] = [own(ts.headers.get(h)), own(rs.headers.get(h))]
    if (h === 'etag' && c.path === '/news') continue
    if (x !== y) problems.push(`${h}: ${x} ≠ ${y}`)
  }
  if (a !== b) {
    let i = 0
    while (i < a.length && a[i] === b[i]) i++
    problems.push(
      `body differs at ${i}:\n    ts:   ${JSON.stringify(a.slice(Math.max(0, i - 60), i + 80))}\n    rust: ${JSON.stringify(b.slice(Math.max(0, i - 60), i + 80))}`,
      ...differingKeys(a, b),
    )
  }
  console.log(
    `${problems.length ? '✗' : '✓'} ${init.method} ${c.path}${problems.length ? `\n  ${problems.join('\n  ')}` : ''}`,
  )
  if (problems.length) failed++
}

console.error = logError

await buildFiles()
if (basic) await basicOnly()
if (basic) await sessions()
if (basic) await sessionStores()
if (basic) await serverTiming()
if (basic) failed += await compareOutbound(handler, origin, upstream.url)
if (translated) await i18nOnly()

/**
 * The build's files: the Rust server serves every URL the manifest names, cached for good, wherever the app's
 * `assetsPrefix` put them (examples/i18n keeps them under `/assets/`, the others under the default).
 */
async function buildFiles(): Promise<void> {
  const manifest: ClientManifest = JSON.parse(
    readFileSync(join(dist, 'server', 'manifest.json'), 'utf8'),
  )
  const urls = [
    ...Object.values(manifest.islands),
    ...(manifest.css && 'href' in manifest.css ? [manifest.css.href] : []),
    ...(manifest.router ? [manifest.router] : []),
    ...(manifest.loading ? [manifest.loading] : []),
    ...Object.values(manifest.i18n ?? {}).flatMap((byLocale) => Object.values(byLocale)),
  ]
  const cached = config.server.static?.immutableCacheControl ?? CACHE_IMMUTABLE
  const problems: string[] = []
  for (const url of urls) {
    if (!url.startsWith(config.assetsPrefix)) problems.push(`${url}: not under assetsPrefix`)
    const res = await fetch(`${origin}${url}`)
    await res.arrayBuffer()
    const cache = res.headers.get('cache-control')
    if (res.status !== 200) problems.push(`${url}: status ${res.status}`)
    else if (cache !== cached) problems.push(`${url}: cache-control ${cache}`)
  }
  console.log(
    `${problems.length ? '✗' : '✓'} ${urls.length} build files under ${config.assetsPrefix}, served by Rust and cached for good${problems.length ? `\n  ${problems.join('\n  ')}` : ''}`,
  )
  if (problems.length) failed++
}

/**
 * `ctx.cookies`, `ctx.session` and guards: each runtime opens the session cookie the other sealed, and both answer
 * the same with it, without it, and after sign-out.
 */
async function sessions(): Promise<void> {
  const ts = (path: string, init: RequestInit = {}) =>
    handler(new Request(`http://localhost${path}`, init))
  const rs = (path: string, init: RequestInit = {}) =>
    fetch(`${origin}${path}`, {
      ...init,
      headers: { ...Object.fromEntries(new Headers(init.headers)), host: 'localhost' },
      redirect: 'manual',
    })
  const problems: string[] = []
  const signIn = {
    method: 'POST',
    headers: json,
    body: '{"name":"Ada","role":"admin"}',
  }
  const [a, b] = [await ts('/api/account', signIn), await rs('/api/account', signIn)]
  /** The cookie lines without their values: names and attributes must match; values are random. */
  const shape = (r: Response) => r.headers.getSetCookie().map((c) => c.replace(/=[^;]*/, '=…'))
  // A session's Max-Age is what is left of its life in whole seconds, counted from when the request made it: two
  // requests a moment apart can straddle a second (86400 and 86399), so the two answers may differ by one.
  const ages = (lines: string[]) =>
    lines.map((c) => Number(/Max-Age=(\d+)/.exec(c)?.[1] ?? Number.NaN))
  const withoutAge = (lines: string[]) => lines.map((c) => c.replace(/Max-Age=\d+/, 'Max-Age=…'))
  const close = (x: number[], y: number[]) =>
    x.length === y.length &&
    x.every(
      (n, i) =>
        (Number.isNaN(n) && Number.isNaN(y[i] ?? 0)) || Math.abs(n - (y[i] ?? Number.NaN)) <= 1,
    )
  if (
    JSON.stringify(withoutAge(shape(a))) !== JSON.stringify(withoutAge(shape(b))) ||
    !close(ages(shape(a)), ages(shape(b)))
  )
    problems.push(`sign-in cookies: ${shape(a)} ≠ ${shape(b)}`)
  const [ja, jb] = [await a.text(), await b.text()]
  if (ja !== jb) problems.push(`sign-in: ${ja} ≠ ${jb}`)
  const session = (r: Response) =>
    r.headers
      .getSetCookie()
      .find((c) => c.startsWith('__Host-fyrqo-session='))
      ?.split(';')[0] ?? ''
  const fromTs = session(a)
  const fromRust = session(b)
  if (!fromTs || !fromRust) problems.push('no session cookie')
  const cases: [string, string, string][] = [
    ['GET', '/api/account', ''],
    ['GET', '/api/account/admin', ''],
    ['GET', '/api/account/private', ''],
    ['GET', '/api/account', fromRust],
    ['GET', '/api/account/admin', fromRust],
    ['GET', '/api/account/private', `${fromRust}; theme=dark`],
    ['DELETE', '/api/account', fromRust],
  ]
  for (const [method, path, cookie] of cases) {
    const init = { method, headers: cookie ? { cookie } : {} }
    // The Rust-sealed cookie to TypeScript, and the TypeScript-sealed one to Rust.
    const x = await ts(path, init)
    const y = await rs(
      path,
      cookie ? { ...init, headers: { cookie: cookie.replace(fromRust, fromTs) } } : init,
    )
    const [bx, by] = [await x.text(), await y.text()]
    const label = `${method} ${path}${cookie ? ' (signed in)' : ''}`
    if (x.status !== y.status) problems.push(`${label}: status ${x.status} ≠ ${y.status}`)
    if (x.headers.get('location') !== y.headers.get('location'))
      problems.push(
        `${label}: location ${x.headers.get('location')} ≠ ${y.headers.get('location')}`,
      )
    if (bx !== by) problems.push(`${label}: ${bx.slice(0, 120)} ≠ ${by.slice(0, 120)}`)
    if (JSON.stringify(shape(x)) !== JSON.stringify(shape(y)))
      problems.push(`${label}: cookies ${shape(x)} ≠ ${shape(y)}`)
  }
  console.log(
    `${problems.length ? '✗' : '✓'} sessions and guards: cookies sealed by one runtime open in the other${problems.length ? `\n  ${problems.join('\n  ')}` : ''}`,
  )
  if (problems.length) failed++
}

/**
 * A `session` store (RFC 0016): each runtime reads the copy the other saved in the session (`fyrqo:wizard`), and
 * saves the next step for the other to read.
 */
async function sessionStores(): Promise<void> {
  const post = (answer: string, cookie = ''): RequestInit => ({
    method: 'POST',
    headers: { ...json, ...(cookie ? { cookie } : {}) },
    body: JSON.stringify({ answer }),
  })
  const ts = (init: RequestInit = {}) => handler(new Request('http://localhost/api/wizard', init))
  const rs = (init: RequestInit = {}) =>
    fetch(`${origin}/api/wizard`, {
      ...init,
      headers: { ...Object.fromEntries(new Headers(init.headers)), host: 'localhost' },
    })
  const cookie = (r: Response) =>
    r.headers
      .getSetCookie()
      .find((c) => c.startsWith('__Host-fyrqo-session='))
      ?.split(';')[0] ?? ''
  const problems: string[] = []
  const same = async (label: string, a: Response, b: Response): Promise<void> => {
    const [x, y] = [await a.text(), await b.text()]
    if (a.status !== b.status || x !== y)
      problems.push(`${label}: ${a.status} ${x} ≠ ${b.status} ${y}`)
  }
  // No session yet: the first step, and nothing saved.
  await same('first step', await ts(), await rs())
  const [a, b] = [await ts(post('red')), await rs(post('red'))]
  const [fromTs, fromRust] = [cookie(a), cookie(b)]
  await same('first answer', a, b)
  if (!fromTs || !fromRust) problems.push('the answer saved no session')
  // Each runtime reads the other's copy, and answers on from it.
  await same(
    'read across',
    await ts({ headers: { cookie: fromRust } }),
    await rs({ headers: { cookie: fromTs } }),
  )
  const [c, d] = [await ts(post('blue', fromRust)), await rs(post('blue', fromTs))]
  const [tsNext, rustNext] = [cookie(c), cookie(d)]
  await same('second answer', c, d)
  await same(
    'read back',
    await ts({ headers: { cookie: rustNext } }),
    await rs({ headers: { cookie: tsNext } }),
  )
  console.log(
    `${problems.length ? '✗' : '✓'} session stores: a copy saved by one runtime reads on the other${problems.length ? `\n  ${problems.join('\n  ')}` : ''}`,
  )
  if (problems.length) failed++
}

/** The pages the binary prerendered, one file per locale, match the TS render of each. */
async function i18nOnly(): Promise<void> {
  for (const [path, file] of [
    ['/', 'index.html'],
    ['/es', 'es.html'],
    ['/ar', 'ar.html'],
  ] as const) {
    const written = normalize(readFileSync(join(dist, 'client', file), 'utf8'))
    const res = await handler(
      new Request(`http://localhost${path}`, { headers: { ...html, 'x-fyrqo-prerender': '1' } }),
    )
    const same = written === normalize(await res.text())
    console.log(`${same ? '✓' : '✗'} prerendered ${file}`)
    if (!same) failed++
  }
}
/**
 * `Server-Timing` (RFC 0029): the phases each runtime measured for the same requests, by name (times differ by
 * nature). The TS handler is asked as `fyrqo/serve` asks it; the binary answers a request with the profile token.
 */
async function serverTiming(): Promise<void> {
  const ours = (value: string | null): string =>
    (value ?? '')
      .split(',')
      .map((e) => e.split(';')[0]?.trim() ?? '')
      .filter((n) => n !== 'total' && SERVER_TIMING_PHASES.some((p) => p === n))
      .join(', ')
  const problems: string[] = []
  const paths = [
    '/',
    '/news',
    '/search?q=a',
    '/errors/private',
    '/missing',
    '/api/notes',
    '/api/hooks',
  ]
  for (const path of paths) {
    const ts = await handler(new Request(`http://localhost${path}`, { headers: html }), {
      observe: { route: true, timing: true },
    })
    const rs = await fetch(`${origin}${path}`, {
      headers: { ...html, host: 'localhost', authorization: `Bearer ${PROFILE_TOKEN}` },
      redirect: 'manual',
    })
    await Promise.all([ts.arrayBuffer(), rs.arrayBuffer()])
    const [a, b] = [ours(ts.headers.get(TIMING_HEADER)), ours(rs.headers.get('server-timing'))]
    if (a !== b) problems.push(`${path}: ts [${a}] ≠ rust [${b}]`)
    if (!(rs.headers.get('server-timing') ?? '').includes('total;dur='))
      problems.push(`${path}: no total from the binary`)
  }
  console.log(
    `${problems.length ? '✗' : '✓'} Server-Timing names of ${paths.length} requests${problems.length ? `\n  ${problems.join('\n  ')}` : ''}`,
  )
  if (problems.length) failed++
}

async function basicOnly(): Promise<void> {
  // The page the binary prerendered matches the TS render of it.
  const file = normalize(readFileSync(join(dist, 'client', 'about.html'), 'utf8'))
  const tsAbout = normalize(
    await (
      await handler(
        new Request('http://localhost/about', { headers: { ...html, 'x-fyrqo-prerender': '1' } }),
      )
    ).text(),
  )
  console.log(`${file === tsAbout ? '✓' : '✗'} prerendered about.html`)
  if (file !== tsAbout) failed++
  // A dynamic page's `prerender = { entries }`: the binary wrote one file per entry, as the TS build does.
  for (const slug of ['a', 'b']) {
    const at = join(dist, 'client', 'titles', `${slug}.html`)
    const written = existsSync(at) ? normalize(readFileSync(at, 'utf8')) : '(missing)'
    const ts = normalize(
      await (
        await handler(
          new Request(`http://localhost/titles/${slug}`, {
            headers: { ...html, 'x-fyrqo-prerender': '1' },
          }),
        )
      ).text(),
    )
    console.log(`${written === ts ? '✓' : '✗'} prerendered titles/${slug}.html`)
    if (written !== ts) failed++
  }

  // Realtime channel (src/channels/chat.ts) over SSE + POST: the same frames on both runtimes.
  type Send = (path: string, init?: RequestInit) => Promise<Response>
  async function channelScript(send: Send): Promise<unknown[]> {
    const open = async () => {
      const res = await send('/_fyrqo/ch/chat', { headers: { accept: 'text/event-stream' } })
      const reader = (res.body as ReadableStream<Uint8Array>).getReader()
      const dec = new TextDecoder()
      let buf = ''
      const frames: Record<string, unknown>[] = []
      void (async () => {
        for (;;) {
          const { value, done } = await reader
            .read()
            .catch(() => ({ value: undefined, done: true }))
          if (done) return
          buf += dec.decode(value)
          for (let i = buf.indexOf('\n\n'); i >= 0; i = buf.indexOf('\n\n')) {
            const chunk = buf.slice(0, i)
            buf = buf.slice(i + 2)
            if (chunk.startsWith('data: ')) frames.push(JSON.parse(chunk.slice(6)))
          }
        }
      })()
      const until = async (n: number) => {
        for (let t = 0; t < 200 && frames.length < n; t++) await Bun.sleep(10)
      }
      await until(1)
      const { id, token } = frames[0] as { id: string; token: string }
      return { id, token, frames, until, close: () => reader.cancel() }
    }
    const a = await open()
    await a.until(2)
    const b = await open()
    await b.until(2)
    await a.until(3)
    const post = (who: { id: string; token: string }, frame: unknown) =>
      send(`/_fyrqo/ch/chat?sid=${who.id}`, {
        method: 'POST',
        headers: { 'x-fyrqo-channel-token': who.token },
        body: typeof frame === 'string' ? frame : JSON.stringify(frame),
      })
    const statuses = [
      (await post(a, { t: 'emit', e: 'send', d: { room: 'lobby', text: 'hi' } })).status,
      (await post(a, { t: 'rpc', id: 1, m: 'history', d: { room: 'lobby' } })).status,
      (await post(a, { t: 'emit', e: 'send', d: { room: 'lobby', text: '' } })).status,
      (await post(a, { t: 'rpc', id: 2, m: 'history', d: {} })).status,
      (await post(a, { t: 'emit', e: 'nope' })).status,
      (await post(a, 'garbage')).status,
      (await post(a, { t: 'ping' })).status,
      (await post(a, { t: 'emit', e: 'signal', d: { to: b.id, data: { sdp: 'x' } } })).status,
      (await post({ id: 'missing', token: a.token }, { t: 'ping' })).status,
      // The public id alone, or b's token for a's session, is no way in.
      (await post({ id: a.id, token: '' }, { t: 'ping' })).status,
      (await post({ id: a.id, token: b.token }, { t: 'ping' })).status,
    ]
    await a.until(11)
    await b.until(5)
    const refused = await send('/_fyrqo/ch/chat?blocked=1', {
      headers: { accept: 'text/event-stream' },
    })
    const refusedBody = await refused.text()
    // Refused by the channel's `before` hook, before `join`.
    const gated = await send('/_fyrqo/ch/chat?gate=closed', {
      headers: { accept: 'text/event-stream' },
    })
    const gatedAnswer = [gated.status, await gated.text()]
    await b.close()
    await Bun.sleep(50)
    await a.until(12)
    await a.close()
    const ok = /^[\da-f]{64}$/.test(a.token) && /^[\da-f]{64}$/.test(b.token) && a.token !== b.token
    const ids = (v: unknown): unknown =>
      JSON.parse(
        JSON.stringify(v)
          .replaceAll(a.id, '<A>')
          .replaceAll(b.id, '<B>')
          .replaceAll(a.token, '<TA>')
          .replaceAll(b.token, '<TB>'),
      )
    return [ok, statuses, ids(a.frames), ids(b.frames), refused.status, refusedBody, gatedAnswer]
  }
  console.error = () => {}
  const tsFrames = await channelScript((p, init) =>
    handler(new Request(`http://localhost${p}`, init)),
  )
  const rsFrames = await channelScript((p, init) => fetch(`${origin}${p}`, init))
  console.error = logError
  const same = JSON.stringify(tsFrames) === JSON.stringify(rsFrames)
  console.log(`${same ? '✓' : '✗'} channel chat over SSE + POST`)
  if (!same) {
    console.log(`  ts:   ${JSON.stringify(tsFrames)}\n  rust: ${JSON.stringify(rsFrames)}`)
    failed++
  }

  // WebSocket on the Rust server.
  const ws = new WebSocket(`${origin.replace('http', 'ws')}/_fyrqo/ch/chat`)
  const wsFrames: Record<string, unknown>[] = []
  ws.onmessage = (e) => wsFrames.push(JSON.parse(String(e.data)))
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve()
    ws.onerror = () => reject(new Error('WebSocket failed'))
  })
  ws.send(JSON.stringify({ t: 'rpc', id: 9, m: 'history', d: { room: 'lobby' } }))
  for (let t = 0; t < 200 && !wsFrames.some((f) => f.t === 'rpc'); t++) await Bun.sleep(10)
  ws.close()
  const wsOk =
    wsFrames[0]?.t === 'hello' &&
    wsFrames.some((f) => f.t === 'rpc' && f.id === 9 && Array.isArray(f.d))
  console.log(`${wsOk ? '✓' : '✗'} channel chat over WebSocket (Rust)`)
  if (!wsOk) {
    console.log(`  frames: ${JSON.stringify(wsFrames)}`)
    failed++
  }
}

// The soak (RFC 0017): the binary's memory settles under the same requests the TS server's soak sends.
if (basic) {
  const { describe, MAX_SOAK_GROWTH, SOAK, settles } = await import('./soak.ts')
  const verdict = await settles(origin, proc.pid)
  const { settled, grew, rounds } = verdict
  const over = rounds.length > 1 ? ' within a second soak, after the first grew past the limit' : ''
  console.log(
    `${settled ? '✓' : '✗'} soak: ${SOAK.requests * rounds.length} requests, resident memory ${(grew / 1024 / 1024).toFixed(1)} MB more at the end${over} (at most ${MAX_SOAK_GROWTH / 1024 / 1024})`,
  )
  if (!settled) {
    console.log(describe(verdict))
    failed++
  }
}

proc.kill()
upstream.stop()
console.log(failed ? `\n${failed} difference(s)` : '\nTS and Rust output match')
process.exit(failed ? 1 : 0)
