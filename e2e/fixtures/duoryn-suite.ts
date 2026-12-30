/**
 * The tests of an app whose server is in Duoryn, for each server that can be behind it: Bun with the app's JavaScript
 * (`duoryn-main.test.ts`), or the app's Rust server (`duoryn-front.test.ts`). Each request is asked of the same app on
 * that server alone too, and the answers are the same. Then what can go wrong between the two. Skipped without the
 * compiler (`FYRQO_DUORYN`) and where Duoryn has no program for the system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type ChildProcess, spawn } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { thisSystem } from '../../packages/fyrqo/src/cli/languages/systems.ts'
import { linkFyrqo, projects, TSCONFIG } from '../../packages/fyrqo/test/cli/fixtures/app.ts'
import { freePort } from '../../scripts/local-server.ts'
import { BODY_FILES, bodyTests } from './duoryn-bodies.ts'
import { LOAD_FILES, loadTests, WAITING } from './duoryn-load.ts'
import { RAW_FILES, rawTests } from './duoryn-raw.ts'
import { SOCKET_CONFIG, SOCKET_FILES, socketTests } from './duoryn-sockets.ts'

const runs = Boolean(process.env.FYRQO_DUORYN) && thisSystem()?.startsWith('linux-x64') === true
const cli = resolve(import.meta.dir, '../../packages/fyrqo/bin/fyrqo.ts')
const { create, remove } = projects()
const work = mkdtempSync(join(tmpdir(), 'duoryn-main-'))

const SERVER = "import { type EndpointHandler, error, json } from 'fyrqo/server'\n"
/** A file that is worth compressing. */
const LONG_FILE = 'a line of a long file\n'.repeat(200)

const FILES = {
  'package.json': '{"name":"shop","private":true,"type":"module"}',
  'fyrqo.config.ts': `import { defineConfig } from 'fyrqo/config'
export default defineConfig({
  headers: { '/*': { 'x-shop': 'one, two' } },
  server: { limits: { requestTimeout: 5000 } },
  ${SOCKET_CONFIG}
  duoryn: { waiting: ${WAITING} },
  security: { contentTypeOptions: 'nosniff', frameOptions: true },
})\n`,
  // As the starters have it: the build writes the types of the routes there.
  'tsconfig.json': JSON.stringify({ ...JSON.parse(TSCONFIG), include: ['src', '.fyrqo/types'] }),
  'public/robots.txt': 'User-agent: *\n',
  'public/empty.css': '',
  'public/deep/pic.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
  'public/deep/a b.txt': 'a space',
  'public/plain': 'no ending',
  'public/ancient.txt': 'before 1970',
  'public/old.html': '<h1>Old</h1>',
  'public/large.mp4': 'z'.repeat(3_000_000),
  ...BODY_FILES,
  ...LOAD_FILES,
  ...RAW_FILES,
  ...SOCKET_FILES,
  'src/routes/+page.tsx': 'export default () => <h1>Shop</h1>\n',
  // Compiled.
  'src/routes/api/hello/+server.ts': `${SERVER}export const GET: EndpointHandler = () => json({ hello: 'world' })\n`,
  'src/routes/api/users/[id]/+server.ts': `${SERVER}export const GET: EndpointHandler<'/api/users/[id]'> = ({ params, url }) => {
  if (params.id === 'none') return error(409, 'Taken')
  return json({ id: params.id, as: url.searchParams.get('as') }, { status: 201 })
}\n`,
  'src/routes/api/order/+server.ts': `import { route, s } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'
export const POST = route(
  { body: s.object({ name: s.string().min(2), count: s.integer() }) },
  (_ctx, { body }) => json({ name: body.name, twice: body.count * 2 }),
)\n`,
  'src/routes/api/text/+server.ts': `import { type EndpointHandler, redirect } from 'fyrqo/server'
export const GET: EndpointHandler = ({ url }) => {
  const to = url.searchParams.get('to')
  if (to !== null) return redirect(to, 307)
  if (url.searchParams.get('away') !== null) throw redirect('/é/☕?a=ü%20')
  return new Response(\`a;b \${url.searchParams.get('q') ?? 'é'}\`, {
    status: 202,
    headers: { 'Content-Type': 'text/csv', 'Cache-Control': 'no-store', 'x-shop': 'mine' },
  })
}
export const POST: EndpointHandler = () => new Response('plain ☕')
export const PUT: EndpointHandler = () => new Response(null)
export const DELETE: EndpointHandler = () => new Response(null, { status: 204, headers: { 'x-a': '' } })\n`,
  'src/routes/api/jar/+server.ts': `${SERVER}export const GET: EndpointHandler = ({ cookies, url }) =>
  json(
    { a: cookies.get('a'), long: cookies.get('long-name') ?? 'none' },
    { headers: { 'x-say': url.searchParams.get('say') ?? '', vary: 'Cookie' } },
  )\n`,
  'src/routes/api/jar/late/+server.ts': `import { type EndpointHandler, error, json } from 'fyrqo/server'
export const GET: EndpointHandler = ({ cookies, url }) => {
  const way = url.searchParams.get('way')
  if (way === 'before') return json(1)
  const found = ['x', 'y'].map((name) => name + (cookies.get('a') ?? '-'))
  if (way === 'error') throw error(404, 'none')
  if (way === 'broken') throw new Error('broken')
  if (way === 'away') return new Response(null, { status: 302, headers: { location: '/' } })
  if (way === 'page') return json(found, { headers: { 'cache-control': ' no-cache ' } })
  return json(found, { headers: { 'cache-control': 'max-age=60' } })
}
export const POST: EndpointHandler = ({ cookies }) => json(cookies.get('a') ?? null)\n`,
  'src/routes/api/jar/set/+server.ts': `import { type EndpointHandler, error, json } from 'fyrqo/server'
export const GET: EndpointHandler = ({ cookies, url }) => {
  const way = url.searchParams.get('way')
  if (way === 'before') return json(1)
  cookies.set('seen', \`\${cookies.get('seen') ?? ''}\${url.searchParams.get('add') ?? '+'}\`, { maxAge: way === null ? 9.5 : -2.5 })
  if (url.searchParams.has('out')) cookies.delete('old', { path: '/a', domain: 'shop.example' })
  if (way === 'error') throw error(409, 'none')
  if (way === 'broken') throw new Error('broken')
  if (way === 'away') return new Response(null, { status: 303, headers: { location: '/' } })
  if (way === 'page') return json(1, { headers: { 'cache-control': 'no-cache' } })
  if (way === 'own') return json(1, { headers: { 'cache-control': 'max-age=60' } })
  cookies.set('theme', 'dark', { httpOnly: false, sameSite: 'none', partitioned: true, priority: 'low' })
  return json(way)
}
export const POST: EndpointHandler = ({ cookies }) => {
  cookies.set('__Host-id', 'a', { sameSite: 'strict' })
  return new Response(null, { status: 204 })
}\n`,
  'src/routes/api/head/+server.ts': `import { type EndpointHandler, error, json, redirect } from 'fyrqo/server'
export const GET: EndpointHandler = (ctx) => {
  const way = ctx.url.searchParams.get('way')
  ctx.setHeader('X-Way', 'first')
  ctx.setHeader('x-way', ctx.url.searchParams.get('say') ?? 'second')
  ctx.setHeader('Vary', ctx.url.searchParams.get('vary') ?? 'Cookie')
  for (const n of [1, 2, 3]) ctx.setHeader('x-n', String(n))
  if (way === 'error') throw error(409, 'none')
  if (way === 'broken') throw new Error('broken')
  if (way === 'type') ctx.setHeader('content-type', 'text/csv')
  if (way === 'mine') {
    ctx.setHeader('x-mine', ctx.cookies.get('a') ?? '')
    return json(1)
  }
  ctx.setHeader('cache-control', 'max-age=60')
  if (way === 'late') throw error(404, 'late')
  if (way === 'away') throw redirect('/there')
  if (way === 'empty') return new Response(null)
  if (way === 'cookie') return json(ctx.cookies.get('a') ?? null)
  if (way === 'own') return json(1, { headers: { 'x-way': 'mine', 'cache-control': 'no-store' } })
  return new Response(null, { status: 200 })
}
export const POST: EndpointHandler = ({ setHeader }) => {
  setHeader('x-a', 'é')
  return json(1)
}\n`,
  // Own async functions, one of which calls Duoryn that looks at the clock.
  'src/lib/shop.duo': `/// Cents with the tax, and whether the clock runs.
fn taxed(cents: Int) -> Result<Int> uses clock {
    if cents < 0 { return Err("No amount") }
    return Ok(if unixMillis() > 0 { cents * 119 / 100 } else { 0 })
}
`,
  // One that keeps a number in the memory of its process.
  'src/lib/keep.duo': `fn kept(number: Int) -> Int uses workspace {
    workSet(1000, number)
    return workGet(1000)
}
`,
  'src/routes/api/kept/+server.ts': `import { kept } from 'duo:lib/keep'
import { type EndpointHandler, json } from 'fyrqo/server'
export const GET: EndpointHandler = async ({ url }) => json(await kept(Number(url.searchParams.get('n'))))\n`,
  'src/lib/bill.ts': `import { taxed } from 'duo:lib/shop'
export const total = async (cents: number[]): Promise<number> => {
  let sum = 0
  for (const one of cents) sum += await taxed(one)
  return sum
}
`,
  'src/routes/api/bill/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
import { total } from '../../../lib/bill'
const said = async (cents: number[]): Promise<string> => \`Total \${await total(cents)}\`
export const GET: EndpointHandler = async ({ url }) => {
  const cents = (url.searchParams.get('cents') ?? '').split(',').map((one) => Number(one))
  try {
    return json({ said: await said(cents) })
  } catch (error) {
    return json({ error: (error as Error).message }, { status: 400 })
  }
}\n`,
  // It cuts through an emoji where the JavaScript has to do it.
  'src/routes/api/cut/+server.ts': `import { route, s } from 'fyrqo/openapi'
import { type EndpointHandler, json } from 'fyrqo/server'
const short = async (name: string, size: number): Promise<string> => name.slice(0, size).toUpperCase()
export const GET: EndpointHandler = async ({ url, setHeader }) => {
  const name = url.searchParams.get('name') ?? ''
  setHeader('x-size', String(name.length))
  try {
    return json({ first: name[0] ?? null, short: await short(name, 3), sorted: name.split(' ').sort() })
  } catch {
    return json('caught')
  }
}
export const POST = route({ body: s.object({ name: s.string() }) }, (_ctx, { body }) =>
  json(body.name.padEnd(4, '\u{1f389}')),
)\n`,
  // More exact than `[id]`.
  'src/routes/api/users/me/+server.ts': `${SERVER}export const GET: EndpointHandler = ({ request }) =>
  json(Object.fromEntries([...request.headers].filter(([name]) => !['host', 'connection'].includes(name))))\n`,
  'src/routes/api/guarded/+server.ts': `${SERVER}export const guard = ({ request }: { request: Request }) => request.headers.get('x-key') === 'open'
export const GET = () => json({ in: true })\n`,
  'src/routes/api/who/+server.ts': `${SERVER}export const GET = (ctx) => json({ ip: ctx.clientAddress ?? ctx.platform.clientAddress, pid: process.pid })\n`,
  'src/routes/api/cookies/+server.ts': `export const GET = () => {
  const headers = new Headers({ 'content-type': 'text/plain' })
  headers.append('set-cookie', 'a=1')
  headers.append('set-cookie', 'b=2')
  return new Response('two', { headers })
}\n`,
  'src/routes/api/large/+server.ts': `export const GET = () => new Response('a'.repeat(6_000_000))
export const POST = async ({ request }) => new Response(String((await request.arrayBuffer()).byteLength))\n`,
  'src/routes/api/upload/+server.ts': `${SERVER}export const POST = async ({ request }) => {
  const form = await request.formData()
  const files = form.getAll('files')
  const hash = async (file) =>
    Buffer.from(await crypto.subtle.digest('SHA-256', await file.arrayBuffer())).toString('hex')
  return json({
    note: form.get('note'),
    files: await Promise.all(files.map(async (f) => [f.name, f.type, f.size, await hash(f)])),
  })
}\n`,
  'src/routes/api/parts/+server.ts': `export const GET = ({ url }) => {
  const { signal } = new AbortController()
  let timer
  return new Response(
    new ReadableStream({
      start(c) {
        let n = 0
        timer = setInterval(() => {
          c.enqueue(new TextEncoder().encode(\`part \${n++};\`))
          if (url.searchParams.has('die') && n === 2) process.exit(7)
          if (n === 4) { clearInterval(timer); c.close() }
        }, url.searchParams.has('slow') ? 600 : 60)
      },
      cancel() { clearInterval(timer) },
    }),
    { headers: { 'content-type': 'text/plain' } },
  )
}\n`,
  'src/routes/api/slow/+server.ts': `import { appendFileSync } from 'node:fs'
import type { EndpointHandler } from 'fyrqo/server'
export const GET: EndpointHandler = async ({ request, url }) => {
  request.signal.addEventListener('abort', () => appendFileSync(process.env.SEEN, 'left\\n'))
  await new Promise((done) => setTimeout(done, url.searchParams.has('long') ? 4000 : 900))
  return new Response('late')
}
export const POST = () => {
  appendFileSync(process.env.SEEN, 'ran\\n')
  process.exit(9)
}\n`,
}

interface Server {
  /** Its folder for temporary files. */
  temp: string
  url: string
  child: ChildProcess
  said: () => string
  seen: () => string[]
}

const servers: ChildProcess[] = []

/** A server behind the program. */
export interface Behind {
  /** Whether this machine can build it. */
  here: boolean
  /** The runtime of an app that has this server alone. */
  alone: 'ts' | 'rust'
  /** What such an app has more. */
  files: Record<string, string>
  /** The pages that the program answers, and why others do not. */
  pages: readonly string[]
  stays: Readonly<Record<string, RegExp>>
  /** A line of the config. */
  config: string
  /** What a request gets whose JavaScript ended while it worked on it. */
  lost: number
  /** More requests that both answer alike. */
  cases: [string, RequestInit?][]
  /** What starts a build in this folder. */
  start: (build: string) => string[]
  /** The program's file in `server/`. */
  program: string
}
let behind: Behind

/** Starts a build and waits until it answers. `command`: what starts it at a port, without: what starts a build. */
async function start(
  name: string,
  env: Record<string, string> = {},
  command = (_port: number): string[] => behind.start(join(work, name)),
  cwd = work,
): Promise<Server> {
  const port = freePort()
  const seen = join(work, `${name}-${port}.txt`)
  const temp = mkdtempSync(join(work, 'temp-'))
  let said = ''
  const [program = '', ...args] = command(port)
  const child = spawn(program, args, {
    cwd,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(port),
      HOST: '127.0.0.1',
      FYRQO_WORKERS: '1',
      SEEN: seen,
      TMPDIR: temp,
      FYRQO_BUN: process.execPath,
      ...env,
    },
  })
  servers.push(child)
  for (const from of [child.stdout, child.stderr]) from?.on('data', (data) => (said += data))
  const url = `http://127.0.0.1:${port}`
  for (let i = 0; ; i++) {
    const up = await fetch(`${url}/api/who`).then(
      (r) => r.ok,
      () => false,
    )
    if (up) break
    if (i > 200 || child.exitCode !== null) throw new Error(`${name} does not answer: ${said}`)
    await Bun.sleep(50)
  }
  return {
    temp,
    url,
    child,
    said: () => said,
    seen: () => (existsSync(seen) ? readFileSync(seen, 'utf8').trim().split('\n') : []),
  }
}

const ended = (child: ChildProcess): Promise<number | null> =>
  child.exitCode === null && child.signalCode === null
    ? new Promise((done) => child.once('exit', done))
    : Promise.resolve(child.exitCode)

/** Waits until `is` holds. */
async function until(is: () => boolean | Promise<boolean>, what: string): Promise<void> {
  for (let i = 0; !(await is()); i++) {
    if (i > 100) throw new Error(`Not after 5 s: ${what}`)
    await Bun.sleep(50)
  }
}

/** The process that is the program: a child of the server. */
function programOf({ child }: Server): number {
  const children = readFileSync(`/proc/${child.pid}/task/${child.pid}/children`, 'utf8')
  const all = readdirSync(`/proc/${child.pid}/task`).flatMap((task) =>
    readFileSync(`/proc/${child.pid}/task/${task}/children`, 'utf8').trim().split(' '),
  )
  const found = [...new Set([...children.trim().split(' '), ...all])].find(
    (pid) =>
      pid && readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes(`/server/${behind.program}`),
  )
  if (!found) throw new Error('No program runs')
  return Number(found)
}

/** The files of the app in a build. */
const shipped = (runtime: string): string => join(work, runtime, 'client')

/** All of them, for one server. */
export const duorynSuite = (server: Behind, name: string): void =>
  describe.skipIf(!runs || !server.here)(name, () => {
    behind = server
    const files = { ...FILES, ...server.files }
    const configured = (text: string): string =>
      text.replace('defineConfig({\n', `defineConfig({\n${server.config}`)
    let duo: Server
    let alone: Server
    let built = ''
    let root = ''

    beforeAll(async () => {
      root = create({ ...files, 'fyrqo.config.ts': configured(files['fyrqo.config.ts']) })
      linkFyrqo(root, { typescript: true })
      for (const runtime of [behind.alone, 'duoryn']) {
        const run = Bun.spawnSync([process.execPath, cli, 'build', '--runtime', runtime], {
          cwd: root,
        })
        if (!run.success) throw new Error(`${run.stdout}${run.stderr}`)
        cpSync(join(root, 'dist'), join(work, runtime), { recursive: true })
        // The same date in both, as it is a part of the answer.
        for (const name of readdirSync(shipped(runtime), { recursive: true, encoding: 'utf8' }))
          utimesSync(join(shipped(runtime), name), 1_790_000_000, 1_790_000_000.123)
        // `utimesSync` of Bun knows no time before 1970.
        Bun.spawnSync(['touch', '-d', '1960-01-01', join(shipped(runtime), 'ancient.txt')])
        built = String(run.stdout)
      }
      ;[duo, alone] = await Promise.all([start('duoryn'), start(behind.alone)])
    }, 600_000)

    afterAll(async () => {
      for (const child of servers) child.kill('SIGTERM')
      await Promise.all(servers.map(ended))
      remove()
      rmSync(work, { recursive: true, force: true })
    })

    test('the build says which routes are compiled, and why the others are not', () => {
      const answers = /Duoryn answers (.*), and sends the files of the app/
        .exec(built)?.[1]
        ?.split(', ')
      expect(answers?.sort()).toEqual(
        [
          ...server.pages.map((page) => `GET ${page}`),
          ...['DELETE', 'GET', 'PATCH', 'POST', 'PUT'].map((method) => `${method} /api/read`),
          'DELETE /api/text',
          'GET /api/bill',
          'GET /api/cut',
          'GET /api/deep',
          'GET /api/endless',
          'GET /api/guarded',
          'GET /api/head',
          'GET /api/hello',
          'GET /api/jar',
          'GET /api/jar/late',
          'GET /api/jar/set',
          'GET /api/kept',
          'GET /api/new',
          'GET /api/text',
          'GET /api/users/[id]',
          'GET /api/users/me',
          'POST /api/cut',
          'POST /api/forever',
          'POST /api/goods',
          'POST /api/head',
          'POST /api/jar/late',
          'POST /api/jar/set',
          'POST /api/order',
          'POST /api/text',
          ...server.pages.filter((page) => page === '/pages/form').map((page) => `POST ${page}`),
          'PUT /api/text',
        ].sort(),
      )
      for (const [page, why] of Object.entries(server.stays))
        expect(built.split('\n').find((line) => line.startsWith(`  ${page}: `))).toMatch(why)
      expect(built).toMatch(/\/api\/who: line \d+: /)
    })

    /** What a visitor sees of an answer. */
    async function ask({ url }: Server, path: string, init: RequestInit = {}) {
      const answer = await fetch(url + path, { redirect: 'manual', ...init })
      const headers = [...answer.headers].filter(
        // Bun says no length for HEAD, and names its connection.
        ([name]) =>
          !['date', 'connection', 'keep-alive'].includes(name) &&
          !(init.method === 'HEAD' && name === 'content-length'),
      )
      // And writes the charset of its own texts in small letters, which the program does too.
      for (const header of headers)
        if (header[0] === 'content-type') header[1] = header[1].toLowerCase()
      return { status: answer.status, headers, body: (await answer.text()).replaceAll(url, '') }
    }

    const json = { 'content-type': 'application/json' }
    const order = JSON.stringify({ name: 'tea', count: 3 })
    const post = (body: string, headers: Record<string, string> = json) => ({
      method: 'POST',
      body,
      headers,
    })
    const cases: [string, RequestInit?][] = [
      ...server.cases,
      ['/'],
      ['/', { headers: { accept: 'text/html' } }],
      ['/ancient.txt'],
      ['/api/hello'],
      ['/api/hello', { method: 'HEAD' }],
      ['/api/hello', { method: 'POST' }],
      ['/api/hello', { method: 'OPTIONS' }],
      ['/api/hello/'],
      ['/api//hello'],
      ['/api/h%65llo'],
      ['/%E0%A4%A'],
      ['/nothing'],
      ['/nothing', { headers: { accept: 'text/html' } }],
      ['/api/users/7?as=a%20b&as=c'],
      ['/api/users/none'],
      ['/api/users/none', { headers: { accept: 'text/html' } }],
      ['/api/users/none', { method: 'HEAD' }],
      ['/api/users/%C3%A9'],
      ['/api/users/me', { headers: { cookie: 'a=1', 'accept-language': 'de', 'user-agent': 'x' } }],
      [
        '/api/users/me',
        {
          headers: {
            // No code of the app names the first ones, and the last one names one of them.
            'made-up': 'a, "b"  c',
            'x-latin': 'caf\u00e9',
            'x-empty': '',
            'proxy-authorization': 'Basic eA==',
            'x-forwarded-for': '8.8.8.8, 9.9.9.9',
            'x-forwarded-proto': 'https',
            'x-real-ip': '8.8.8.8',
            forwarded: 'for=8.8.8.8',
            connection: 'made-up, x-forwarded-for',
          },
        },
      ],
      ['/api/order', post(order)],
      ['/api/order', post('{"name":"x","count":1.5}')],
      ['/api/order', post('{')],
      ['/api/order', post('')],
      ['/api/order', post(order, { 'content-type': 'text/plain' })],
      ['/api/order', post(order, { ...json, origin: 'https://other.example' })],
      [
        '/api/order',
        post('name=tea&count=3', { 'content-type': 'application/x-www-form-urlencoded' }),
      ],
      [
        '/api/order',
        post('name=tea', {
          'content-type': 'application/x-www-form-urlencoded',
          origin: 'https://other.example',
        }),
      ],
      ['/api/order'],
      ['/api/order', post('a'.repeat(10 * 1024 * 1024 + 1))],
      ...['tea time', 'Stra\u00dfe', '\u{1f389}a', 'ab\u{1f389}', 'abc\u{1f389}', ''].flatMap(
        (name): [string, RequestInit?][] => [
          [`/api/cut?name=${encodeURIComponent(name)}`],
          ['/api/cut', post(JSON.stringify({ name }))],
        ],
      ),
      ['/api/bill?cents=100,250'],
      ['/api/bill?cents=100,-1'],
      ['/api/kept?n=41'],
      ['/api/guarded'],
      ['/api/guarded', { headers: { 'x-key': 'open' } }],
      ['/api/cookies'],
      ['/api/large', post('b'.repeat(3_000_000), { 'content-type': 'application/octet-stream' })],
      ['/api/parts'],
      ['/_fyrqo/health'],
      ['/api/text'],
      ['/api/text?q=%E2%98%95'],
      ['/api/text', { method: 'HEAD' }],
      ['/api/text', post('')],
      ['/api/text', { ...post(''), method: 'PUT' }],
      ['/api/text', { ...post(''), method: 'DELETE' }],
      ['/api/text', { ...post(''), method: 'PATCH' }],
      // Without a body, from several places.
      ...[
        { origin: 'https://other.example' },
        { origin: 'null' },
        { origin: 'https://other.example', 'sec-fetch-site': 'cross-site' },
        { origin: 'https://other.example', 'sec-fetch-site': 'same-origin' },
        { 'sec-fetch-site': 'cross-site' },
        { 'sec-fetch-site': 'same-site' },
        { 'sec-fetch-site': 'none' },
      ].flatMap((headers): [string, RequestInit][] => [
        ['/api/text', { method: 'POST', headers }],
        ['/api/text', { method: 'DELETE', headers }],
        [
          '/api/text',
          post('', { ...headers, 'content-type': 'application/x-www-form-urlencoded' }),
        ],
        ['/api/text', post('', { ...headers, ...json })],
      ]),
      ...[
        '/a',
        '/%C3%A9 é"<☕>',
        'https://other.example/?a=b',
        '//x',
        '',
        '%0Aset-cookie:%20a=1',
      ].map((to): [string] => [
        `/api/text?to=${to.startsWith('%0A') ? to : encodeURIComponent(to)}`,
      ]),
      ['/api/text?away=1'],
      ['/api/jar'],
      ...['a=1', 'b=1'].flatMap((cookie) => [
        ...['before', 'error', 'broken', 'away', 'page', 'own'].map(
          (way): [string, RequestInit] => [`/api/jar/late?way=${way}`, { headers: { cookie } }],
        ),
        ['/api/jar/late', { method: 'POST', headers: { cookie } }] satisfies [string, RequestInit],
      ]),
      ...[
        'a=1',
        'b=2; a=3; a=4',
        ' a = "5" ;long-name=x%20y%zz',
        'a=%C3%A9; long-name=%E2%98%95',
        '=1; a; long-name="',
        'aa=1; a="',
        'a==1=; long-name=',
        'A=1',
      ].map((cookie): [string, RequestInit] => ['/api/jar', { headers: { cookie } }]),
      ...['é', 'a%09b', '%20a%20', 'a%0Ab', '%0Aa%0D', '%E2%98%95'].map((say): [string] => [
        `/api/jar?say=${say}`,
      ]),
      ...['before', 'error', 'broken', 'away', 'page', 'own', 'other'].flatMap(
        (way): [string, RequestInit?][] => [
          [`/api/jar/set?way=${way}`],
          [`/api/jar/set?way=${way}&out`, { headers: { cookie: 'seen=1' } }],
        ],
      ),
      ...['error', 'broken', 'type', 'mine', 'late', 'away', 'empty', 'cookie', 'own', 'other'].map(
        (way): [string, RequestInit] => [`/api/head?way=${way}`, { headers: { cookie: 'a=1' } }],
      ),
      ...['é', '%E2%98%95', '%0Aa', 'a%0Ab', '', '%20'].map((say): [string] => [
        `/api/head?say=${say}&way=late`,
      ]),
      ...['*', 'accept', 'a, ACCEPT ,b', '', 'Accept-Language'].map((vary): [string] => [
        `/api/head?way=late&vary=${encodeURIComponent(vary)}`,
      ]),
      ['/api/head', post('')],
      ['/api/head', { method: 'HEAD' }],
      ['/api/jar/set', { method: 'HEAD' }],
      ['/api/jar/set', post('')],
      ...['é☕ ;,%"\\\n', "aZ09-_.!~*'()", ''].map((add): [string] => [
        `/api/jar/set?add=${encodeURIComponent(add)}`,
      ]),
      ['/robots.txt'],
      ['/robots.txt?v=1'],
      ['/robots.txt', { method: 'HEAD' }],
      ['/robots.txt', { method: 'POST' }],
      ['/robots.txt/'],
      ['//robots.txt'],
      ['/deep/../robots.txt'],
      ['/r%6Fbots.txt'],
      ['/empty.css'],
      ['/deep/pic.svg', { headers: { accept: 'text/html' } }],
      ['/deep/a%20b.txt'],
      ['/deep/none.svg'],
      ['/deep'],
      ['/plain'],
      ['/old'],
      ['/old.html'],
      ['/large.mp4'],
      ['/large.mp4', { method: 'HEAD' }],
      ['/large.mp4', { headers: { range: 'bytes=5-9' } }],
      ['/large.mp4', { headers: { range: 'bytes=9999999-' } }],
      ['/robots.txt', { headers: { 'if-none-match': '*' } }],
      ['/robots.txt', { headers: { 'if-none-match': '"other", W/"no"' } }],
      ['/robots.txt', { headers: { 'if-modified-since': 'Fri, 01 Jan 2100 00:00:00 GMT' } }],
      ['/robots.txt', { headers: { 'if-modified-since': 'Fri, 01 Jan 1999 00:00:00 GMT' } }],
    ]
    for (const [path, init] of cases)
      test(`${init?.method ?? 'GET'} ${path} ${JSON.stringify(init?.headers ?? {})} ${String(init?.body ?? '').slice(0, 20)}`, async () => {
        expect(await ask(duo, path, init)).toEqual(await ask(alone, path, init))
      })

    test('files and pages come from the program, also while the JavaScript is away', async () => {
      const server = await start('duoryn')
      const { pid } = await (await fetch(`${server.url}/api/who`)).json()
      process.kill(pid, 'SIGSTOP')
      try {
        // As a browser asks: `accept` says which answers of an endpoint the JavaScript has to make.
        const headers = { accept: 'text/html,*/*;q=0.8' }
        // `/pages/both (the endpoint)` is how the build calls the other one at an address.
        for (const page of behind.pages.filter((name) => !name.includes(' ')))
          expect(
            (await fetch(server.url + page.replace('[name]', 'a'), { headers })).status,
            page,
          ).toBe(200)
        const answer = await fetch(`${server.url}/robots.txt`)
        expect(await answer.text()).toBe('User-agent: *\n')
        const date = answer.headers.get('last-modified') ?? ''
        const same = await fetch(`${server.url}/robots.txt`, {
          headers: { 'if-modified-since': date },
        })
        expect([same.status, await same.text(), same.headers.get('last-modified')]).toEqual([
          304,
          '',
          date,
        ])
      } finally {
        process.kill(pid, 'SIGCONT')
      }
    }, 20_000)

    test('a file that changes, goes or comes while the server runs is as on Bun', async () => {
      const seen: unknown[] = []
      for (const [server, runtime] of [
        [duo, 'duoryn'],
        [alone, behind.alone],
      ] as const) {
        const changes = join(shipped(runtime), 'deep/pic.svg')
        const before = readFileSync(changes)
        const old = (await ask(server, '/deep/pic.svg')).headers
        writeFileSync(changes, '<svg>new</svg>')
        utimesSync(changes, 1_700_000_000, 1_700_000_000)
        const next = await ask(server, '/deep/pic.svg')
        expect(next.headers).not.toEqual(old)
        rmSync(changes)
        const gone = await ask(server, '/deep/pic.svg')
        writeFileSync(join(shipped(runtime), 'later.txt'), 'later')
        utimesSync(join(shipped(runtime), 'later.txt'), 1_700_000_000, 1_700_000_000)
        seen.push([next, gone, await ask(server, '/later.txt')])
        writeFileSync(changes, before)
      }
      expect(seen[0]).toEqual(seen[1])
    })

    test('a file that another replaces is never sent with the date of another one', async () => {
      const file = join(shipped('duoryn'), 'deep/a b.txt')
      const before = readFileSync(file)
      const first = 1_600_000_000
      /** How many files later the bytes are than the date that they came with. */
      const later = new Map<number, number>()
      let answers = 0
      let replaced = 0
      let ends = false
      const asks = Array.from({ length: 8 }, async () => {
        while (!ends) {
          const answer = await fetch(`${duo.url}/deep/a%20b.txt`)
          const date = Date.parse(answer.headers.get('last-modified') ?? '') / 1000 - first
          const { length } = await answer.text()
          // The first ones are of the file that was there before.
          if (!answer.ok || date < 0 || date > replaced) continue
          const by = (((length - 1 - date) % 50) + 50) % 50
          later.set(by, (later.get(by) ?? 0) + 1)
          answers++
        }
      })
      // A busy machine takes longer to have seen enough.
      for (let i = 0; i < 400 || answers < 200; i++) {
        replaced = i
        writeFileSync(`${file}.next`, 'x'.repeat(1 + (i % 50)))
        utimesSync(`${file}.next`, first + i, first + i)
        renameSync(`${file}.next`, file)
        await Bun.sleep(1)
      }
      ends = true
      await Promise.all(asks)
      writeFileSync(file, before)
      expect([...later.keys()]).toEqual([0])
    }, 20_000)

    test('the JavaScript knows who asks, and nobody else can say it', async () => {
      const answer = await fetch(`${duo.url}/api/who`, {
        headers: { 'x-fyrqo-peer': '9.9.9.9', 'x-forwarded-for': '8.8.8.8' },
      })
      expect((await answer.json()).ip).toBe('127.0.0.1')
      const headers = await (
        await fetch(`${duo.url}/api/users/me`, { headers: { 'x-fyrqo-peer': '9.9.9.9' } })
      ).json()
      expect(headers).not.toHaveProperty('x-fyrqo-peer')
    })

    test('an answer of many megabytes comes whole', async () => {
      const answer = await fetch(`${duo.url}/api/large`)
      expect((await answer.text()).length).toBe(6_000_000)
    })

    test('many at once: each gets its own answer', async () => {
      const all = await Promise.all(
        Array.from({ length: 400 }, async (_, i) =>
          i % 2
            ? (await (await fetch(`${duo.url}/api/users/${i}`)).json()).id === String(i)
            : (await fetch(`${duo.url}/api/large`, post('c'.repeat(i * 50), {})))
                .text()
                .then((t) => t === String(i * 50)),
        ),
      )
      expect(all.filter((ok) => !ok)).toEqual([])
    })

    test('files of a form arrive as they were sent', async () => {
      const bytes = new Uint8Array(1_500_000).map((_, i) => (i * 7919) >> 3)
      const form = new FormData()
      form.set('note', 'über ☕')
      form.append('files', new File([bytes], 'a “photo”.bin', { type: 'image/png' }))
      form.append('files', new File([], 'empty.txt', { type: 'text/plain' }))
      const send = { method: 'POST', body: form }
      const answer = await ask(duo, '/api/upload', send)
      expect(answer.status).toBe(200)
      expect(answer).toEqual(await ask(alone, '/api/upload', send))
      const { note, files } = JSON.parse(answer.body)
      expect(note).toBe('über ☕')
      expect(files.map(([, , size]: [string, string, number]) => size)).toEqual([bytes.length, 0])
      expect(files[0][3]).toBe(new Bun.CryptoHasher('sha256').update(bytes).digest('hex'))
    })

    test('a visitor who leaves ends the work beside the server too', async () => {
      const leaves = fetch(`${duo.url}/api/slow?long`, { signal: AbortSignal.timeout(200) })
      await expect(leaves).rejects.toThrow()
      await until(() => duo.seen().includes('left'), 'the JavaScript hears that the visitor left')
    })

    test('JavaScript that stops takes no compiled route with it, and starts again', async () => {
      const server = await start('duoryn')
      const pid = async (): Promise<number> =>
        (await (await fetch(`${server.url}/api/who`)).json()).pid
      const before = await pid()
      // In the middle of an answer: it must not look like a whole one.
      await expect(fetch(`${server.url}/api/parts?die`).then((r) => r.text())).rejects.toThrow()
      for (let i = 0; i < 20; i++) expect((await fetch(`${server.url}/api/hello`)).status).toBe(200)
      await until(
        async () => (await fetch(`${server.url}/api/who`)).ok,
        'the JavaScript answers again',
      )
      expect(await pid()).not.toBe(before)
      // What may not run twice runs once.
      expect((await fetch(`${server.url}/api/slow`, { method: 'POST' })).status).toBe(behind.lost)
      expect(server.seen()).toEqual(['ran'])
    }, 20_000)

    test('a program that stops starts again on the same port', async () => {
      const server = await start('duoryn')
      process.kill(programOf(server), 'SIGKILL')
      await until(() => server.said().includes('the server in Duoryn stopped'), 'the stop is told')
      await until(
        () =>
          fetch(`${server.url}/api/hello`).then(
            (r) => r.ok,
            () => false,
          ),
        'the program answers again',
      )
    }, 20_000)

    test('a stop lets the requests end that are on their way, and leaves nothing behind', async () => {
      const server = await start('duoryn')
      const program = programOf(server)
      const slow = fetch(`${server.url}/api/slow`).then((r) => r.text())
      await Bun.sleep(200)
      server.child.kill('SIGTERM')
      expect(await slow).toBe('late')
      expect(await ended(server.child)).toBe(0)
      expect(existsSync(`/proc/${program}`)).toBe(false)
      expect(readdirSync(server.temp)).toEqual([])
    }, 20_000)

    test('routes left out at the start are not answered', async () => {
      const server = await start('duoryn', { FYRQO_ROUTES_EXCLUDE: '/api/hello' })
      expect((await fetch(`${server.url}/api/hello`)).status).toBe(404)
      expect((await fetch(`${server.url}/api/users/1`)).status).toBe(201)
    }, 20_000)

    test('`fyrqo start` and `fyrqo preview` run the same server', async () => {
      for (const command of ['start', 'preview']) {
        const at = (port: number): string[] => [
          process.execPath,
          cli,
          command,
          '--port',
          String(port),
        ]
        const server = await start('duoryn', { FYRQO_RUNTIME: 'duoryn' }, at, root)
        expect(await ask(server, '/api/users/7?as=x')).toEqual(await ask(duo, '/api/users/7?as=x'))
        expect((await fetch(`${server.url}/api/who`)).status).toBe(200)
        server.child.kill('SIGTERM')
        await ended(server.child)
        await expect(fetch(`${server.url}/api/hello`)).rejects.toThrow()
        expect(readdirSync(server.temp)).toEqual([])
      }
    }, 30_000)

    loadTests(
      (...args) => start('duoryn', {}, () => [...behind.start(join(work, 'duoryn')), ...args]),
      programOf,
      until,
      server.alone === 'ts',
    )
    rawTests(() => ({ duo, alone }), server.alone === 'ts')
    bodyTests(() => ({ duo, alone }), server.alone === 'ts')
    socketTests(
      () => ({ duo, alone }),
      (files) => {
        const command = behind.start(join(work, 'duoryn'))
        const few = ['bash', '-c', `ulimit -n ${files}; exec "$@"`, 'bash', ...command]
        return start('duoryn', {}, () => (files ? few : command))
      },
      until,
      server.alone === 'ts',
    )

    test('a server that is killed keeps no port', async () => {
      const server = await start('duoryn')
      const program = programOf(server)
      const beside = [(await (await fetch(`${server.url}/api/who`)).json()).pid]
      server.child.kill('SIGKILL')
      await until(() => !existsSync(`/proc/${program}`), 'the program is gone')
      await expect(fetch(`${server.url}/api/hello`)).rejects.toThrow()
      for (const pid of beside) await until(() => !existsSync(`/proc/${pid}`), 'Bun is gone too')
    }, 20_000)

    if (server.alone !== 'rust')
      test('several processes with the JavaScript share the work', async () => {
        const server = await start('duoryn', { FYRQO_WORKERS: '3' })
        const pids = new Set<number>()
        await until(async () => {
          pids.add((await (await fetch(`${server.url}/api/who`)).json()).pid)
          return pids.size === 3
        }, 'all three have answered')
      }, 20_000)

    test('port 0 is a free one, which the start names, also after the program stopped', async () => {
      const [program = '', ...args] = behind.start(join(work, 'duoryn'))
      const child = spawn(program, args, {
        env: { ...process.env, PORT: '0', HOST: '127.0.0.1', FYRQO_WORKERS: '1', TMPDIR: work },
      })
      servers.push(child)
      let said = ''
      for (const from of [child.stdout, child.stderr]) from.on('data', (data) => (said += data))
      const port = (): string | undefined => /127\.0\.0\.1:([1-9]\d*)/.exec(said)?.[1]
      await until(() => port() !== undefined, 'the port is named')
      const url = `http://127.0.0.1:${port()}`
      expect(await (await fetch(`${url}/api/hello`)).json()).toEqual({ hello: 'world' })
      process.kill(programOf({ ...duo, child }), 'SIGKILL')
      await until(() => said.includes('the server in Duoryn stopped'), 'the stop is told')
      const again = (): Promise<boolean> =>
        fetch(`${url}/api/hello`).then(
          (r) => r.ok,
          () => false,
        )
      await until(again, 'it answers on the same port')
    }, 20_000)

    test('it listens on a local socket, as Bun does, and takes the place of one left behind', async () => {
      const path = join(work, 'shop.sock')
      const app = create({
        ...files,
        'public/long.txt': LONG_FILE,
        'fyrqo.config.ts': configured(`import { defineConfig } from 'fyrqo/config'
import { compression } from 'fyrqo/plugins'
export default defineConfig({
  plugins: [compression()],
  server: { trustProxy: true, listen: ['unix:${path}'], static: { etag: true }, limits: { requestTimeout: 1000 } },
  headers: { '/*': { 'cache-control': 'max-age=9', 'x-shop': null } },
})\n`),
      })
      linkFyrqo(app, { typescript: true })
      const answers: unknown[] = []
      for (const runtime of [behind.alone, 'duoryn']) {
        const run = Bun.spawnSync([process.execPath, cli, 'build', '--runtime', runtime], {
          cwd: app,
        })
        expect(run.success, String(run.stderr)).toBe(true)
        // The second start finds the socket of one that was killed.
        for (const signal of ['SIGKILL', 'SIGTERM'] as const) {
          const env: Record<string, string | undefined> = {
            ...process.env,
            FYRQO_WORKERS: '1',
            TMPDIR: work,
            SEEN: join(work, 'unix.txt'),
          }
          // They would replace the address.
          const { PORT: _port, HOST: _host, ...without } = env
          const [program = '', ...args] = behind.start(join(app, 'dist'))
          const child = spawn(program, args, { env: without })
          servers.push(child)
          let said = ''
          for (const from of [child.stdout, child.stderr]) from.on('data', (data) => (said += data))
          const get = async (at: string): Promise<[number, string]> => {
            const answer = await fetch(`http://localhost${at}`, { unix: path })
            return [answer.status, await answer.text()]
          }
          await until(
            () =>
              get('/api/hello').then(
                ([status]) => status === 200,
                () => false,
              ),
            `${runtime} answers on the socket: ${said}`,
          )
          const who = async (headers: Record<string, string> = {}): Promise<unknown> =>
            (await (await fetch('http://localhost/api/who', { unix: path, headers })).json()).ip
          // The last address is the one that the proxy itself has seen.
          const ip = [
            await who(),
            await who({ 'x-forwarded-for': '192.0.2.1, 192.0.2.2' }),
            await who({ 'x-forwarded-for': '192.0.2.2', 'x-fyrqo-peer': '192.0.2.9' }),
          ]
          // The start of a tag is the size, the rest the date of the build.
          const file = await fetch('http://localhost/robots.txt', { unix: path })
          const tag = file.headers.get('etag') ?? ''
          expect(tag).toMatch(/^W\/"e-[a-z\d]{8}"$/)
          const known = async (tags: string): Promise<number> =>
            (
              await fetch('http://localhost/robots.txt', {
                unix: path,
                headers: {
                  'if-none-match': tags,
                  'if-modified-since': 'Fri, 01 Jan 2100 00:00:00 GMT',
                },
              })
            ).status
          const tags = [tag, tag.slice(2), `"x" , ${tag}`, '*', '"x"', tag.slice(3, -1)]
          // What a rule of the config says counts where the endpoint says nothing, and what it takes away is away.
          const headed = async (at: string): Promise<unknown[]> => {
            const { headers, status } = await fetch(`http://localhost${at}`, {
              unix: path,
              headers: { cookie: 'a=1' },
              redirect: 'manual',
            })
            return [at, status, headers.get('cache-control'), headers.get('x-shop')]
          }
          const ways = ['before', 'error', 'away', 'page', 'own'].map(
            (way) => `/api/jar/late?way=${way}`,
          )
          answers.push([
            await Promise.all([...ways, '/api/jar', '/api/text'].map(headed)),
            await get('/api/hello'),
            await get('/'),
            await get('/nothing'),
            ip,
            await Promise.all(tags.map(known)),
            // Its first part is there in time. What follows may take longer than `requestTimeout`.
            await get('/api/parts?slow'),
          ])
          for (const coding of ['br', 'gzip', 'br']) {
            const init = { unix: path, headers: { 'accept-encoding': coding } }
            const long = await fetch('http://localhost/long.txt', init)
            expect(long.headers.get('content-encoding')).toBe(coding)
            expect(await long.text()).toBe(LONG_FILE)
          }
          // The server behind the program makes the copies, and the program finds them.
          const copies = (): string[] =>
            readdirSync(work, { recursive: true, encoding: 'utf8' }).filter((name) =>
              /copies\/!long\.txt\.[a-z\d]+-[a-z\d]{8}\.(?:br|gzip)$/.test(name),
            )
          if (runtime === 'duoryn')
            await until(async () => copies().length >= 2, 'the copies of the file are there')
          child.kill(signal)
          await ended(child)
        }
        // Nothing is left to connect to.
        await expect(fetch('http://localhost/api/hello', { unix: path })).rejects.toThrow()
      }
      for (const answer of answers) expect(answer).toEqual(answers[0])
    }, 600_000)

    test('a port that is taken stops the start, and says so', async () => {
      const port = new URL(duo.url).port
      const run = Bun.spawnSync(behind.start(join(work, 'duoryn')), {
        env: { ...process.env, PORT: port, HOST: '127.0.0.1', FYRQO_WORKERS: '1', TMPDIR: work },
        timeout: 15_000,
      })
      expect(run.exitCode).toBe(1)
      expect(String(run.stderr)).toContain('before it listened')
    }, 20_000)
  })
