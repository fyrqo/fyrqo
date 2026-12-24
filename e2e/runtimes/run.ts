/**
 * Builds examples/basic with each adapter and runs the same smoke test (smoke.ts) against it on
 * the real runtime: Node, Deno, Cloudflare's workerd, Vercel's Edge Runtime. One at a time,
 * so it fits in little memory. Needs `node` and `deno` on PATH; wrangler and edge-runtime are
 * installed on first run into .fyrqo/runtimes.
 *
 *   bun run e2e:runtimes            # all
 *   bun run e2e:runtimes deno node  # some
 */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import type { Subprocess } from 'bun'
import { build } from '../../packages/fyrqo/src/cli/build.ts'
import { loadConfig } from '../../packages/fyrqo/src/cli/config.ts'
import { prerenderPages } from '../../packages/fyrqo/src/cli/prerender.ts'
import type { RustWorkerOptions } from '../../packages/fyrqo/src/cli/rust.ts'
import { pathRules } from '../../packages/fyrqo/src/router/rules.ts'
import { quotaScript } from '../../scripts/rust-parity-channel.ts'

const root = join(import.meta.dir, '..', '..')
const example = join(root, 'examples', 'basic')
/** The Cloudflare fixture: every binding Wrangler simulates, from portable code (RFC 0003). */
const fixture = join(root, 'examples', 'cloudflare')
const tools = join(root, '.fyrqo', 'runtimes')
const here = import.meta.dir

/**
 * Cloudflare targets use Workers KV and D1 (local bindings from `wrangler dev`, declared in wrangler.jsonc here), and
 * channels with a heartbeat that `checkStream` can wait for.
 */
const WORKERS_OPTIONS = {
  data: {
    kv: { driver: 'cloudflare-kv', binding: 'KV' },
    db: { driver: 'd1', binding: 'DB' },
  },
  realtime: { heartbeat: 500 },
} as const
const workersOptions = <T extends { app: object }>(config: T, name: string): T =>
  name === 'cloudflare' ? { ...config, app: { ...config.app, ...WORKERS_OPTIONS } } : config
/** The Rust Worker's own crate and wrangler.jsonc: what `checkVisitors` calls. */
const workerCrate = join(here, 'worker')

/** A copy of that crate, as deep in the repository, whose workspace has the example's crate too: the app's crates. */
function workerCrates(): string {
  const dir = join(tools, 'worker')
  cpSync(workerCrate, dir, { recursive: true })
  const manifest = readFileSync(join(workerCrate, 'Cargo.toml'), 'utf8')
  const member = relative(dir, join(example, 'server'))
  writeFileSync(join(dir, 'Cargo.toml'), `${manifest}members = [${JSON.stringify(member)}]\n`)
  return relative(example, dir)
}

/** Adapter options per target: Cloudflare reads this folder's wrangler.jsonc, or another. */
const adapterOptions = (
  name: string,
  config = join(here, 'wrangler.jsonc'),
): Record<string, unknown> | undefined => (name === 'cloudflare' ? { config } : undefined)

/** `wrangler dev` for a build: its generated config, under Node when installed (else Bun). */
function wranglerDev(out: string, port: number): string[] {
  const config = join(out, 'cloudflare', 'wrangler.json')
  const args = ['dev', '-c', config, '--port', String(port)]
  return Bun.which('node')
    ? [join(tools, 'node_modules', '.bin', 'wrangler'), ...args]
    : [process.execPath, join(tools, 'node_modules', 'wrangler', 'bin', 'wrangler.js'), ...args]
}

/** The last line each adapter printed: its output, and the command that runs it. */
const printed = new Map<string, string>()

async function buildWith(name: string): Promise<string> {
  const mod = await import(`../../packages/fyrqo/src/adapters/${name}/index.ts`)
  const factory = Object.values(mod).find(
    (v) => typeof v === 'function' && /Adapter$/.test((v as { name: string }).name),
  ) as (options?: Record<string, unknown>) => { build: (ctx: unknown) => Promise<void> }
  const adapter = factory(adapterOptions(name))
  const outDir = join(example, '.fyrqo', `runtime-${name}`)
  const config = workersOptions(
    { ...(await loadConfig(example)), adapter: adapter as never, outDir },
    name,
  )
  const result = await build(config)
  const prerendered = await prerenderPages(result.serverEntry, result.clientDir, () => {})
  await adapter.build({
    root: example,
    outDir,
    clientDir: result.clientDir,
    serverEntry: result.serverEntry,
    prerendered,
    log: (line: string) => printed.set(name, line),
  })
  return outDir
}

/** examples/basic built with `--runtime rust`: the native binary, plus the adapter's output. */
async function buildRustWith(name: string): Promise<string> {
  const { buildRust, buildWorker } = await import('../../packages/fyrqo/src/cli/rust.ts')
  const mod = await import(`../../packages/fyrqo/src/adapters/${name}/index.ts`)
  const factory = Object.values(mod).find(
    (v) => typeof v === 'function' && /Adapter$/.test((v as { name: string }).name),
  ) as (options?: Record<string, unknown>) => { build: (ctx: unknown) => Promise<void> }
  const adapter = factory(adapterOptions(name, join(workerCrate, 'wrangler.jsonc')))
  const outDir = join(example, '.fyrqo', `runtime-rust-${name}`)
  const loaded = await loadConfig(example, 'production', { runtime: 'rust' })
  if (name === 'cloudflare') {
    loaded.backend.crate = workerCrates()
    const rules = pathRules({
      '/worker/copy': { revalidate: 60 },
      '/worker/broken': { revalidate: 60 },
      '/worker/limited': { rateLimit: { limit: 5, window: 60 } },
    })
    loaded.app.rules = [...(loaded.app.rules ?? []), ...rules]
  }
  const config = workersOptions({ ...loaded, adapter: adapter as never, outDir }, name)
  const result = await build(config)
  const log = (m: string): void => console.log(`  ${m}`)
  const native = await buildRust(config, log)
  await adapter.build({
    root: example,
    outDir,
    clientDir: result.clientDir,
    serverEntry: result.serverEntry,
    prerendered: native.prerendered,
    backend: { runtime: 'rust' },
    rust: {
      binary: native.binary,
      worker: (out: string, options?: RustWorkerOptions) => buildWorker(config, out, log, options),
    },
    log,
  })
  return outDir
}

function ensureTools(): void {
  if (
    existsSync(join(tools, 'node_modules', 'wrangler')) &&
    existsSync(join(tools, 'node_modules', 'edge-runtime'))
  )
    return
  mkdirSync(tools, { recursive: true })
  writeFileSync(join(tools, 'package.json'), '{"private":true,"type":"module"}')
  const r = Bun.spawnSync(['bun', 'add', 'wrangler@4', 'edge-runtime@4'], {
    cwd: tools,
    stdout: 'ignore',
    stderr: 'inherit',
  })
  if (r.exitCode !== 0) throw new Error('Installing wrangler and edge-runtime failed')
}

async function waitFor(url: string, proc: Subprocess): Promise<void> {
  for (let i = 0; i < 120; i++) {
    if (proc.exitCode !== null) throw new Error(`server exited (${proc.exitCode})`)
    if (
      await fetch(url).then(
        () => true,
        () => false,
      )
    )
      return
    await Bun.sleep(250)
  }
  throw new Error(`${url} never answered`)
}

type Target = {
  port: number
  start: () => Promise<Subprocess>
  data?: true
  channels?: true
  /** examples/cloudflare: the binding checks instead of the basic smoke test. */
  bindings?: true
  /** The crate in `worker/`: whom the platform names on the Rust Worker. */
  visitors?: true
}

/**
 * examples/cloudflare built with its own config (adapter and data options) on one runtime:
 * `fyrqo sync`'s bindings first, so compiled `platform.env` calls know their bindings.
 */
async function buildFixture(runtime: 'ts' | 'rust'): Promise<string> {
  const outDir = join(fixture, '.fyrqo', `runtime-${runtime}`)
  const loaded = await loadConfig(
    fixture,
    'production',
    runtime === 'rust' ? { runtime: 'rust' } : {},
  )
  const config = { ...loaded, outDir }
  const log = (m: string): void => console.log(`  ${m}`)
  await config.adapter?.types?.({ root: fixture, srcDir: config.srcDir, log })
  const result = await build(config)
  const base = {
    root: fixture,
    srcDir: config.srcDir,
    outDir,
    clientDir: result.clientDir,
    serverEntry: result.serverEntry,
    log,
  }
  if (runtime === 'ts') {
    const prerendered = await prerenderPages(result.serverEntry, result.clientDir, () => {})
    await config.adapter?.build({ ...base, prerendered } as never)
    return outDir
  }
  const { buildRust, buildWorker } = await import('../../packages/fyrqo/src/cli/rust.ts')
  const native = await buildRust(config, log)
  await config.adapter?.build({
    ...base,
    prerendered: native.prerendered,
    backend: { runtime: 'rust' },
    rust: {
      binary: native.binary,
      worker: (out: string, options?: RustWorkerOptions) => buildWorker(config, out, log, options),
    },
  } as never)
  return outDir
}

/** `wrangler dev` for the fixture: a fresh state folder, its `.dev.vars`, and `/__scheduled`. */
function wranglerFixture(out: string, port: number): string[] {
  const state = join(out, 'wrangler-state')
  rmSync(state, { recursive: true, force: true })
  return [
    ...wranglerDev(out, port),
    '--persist-to',
    state,
    '--env-file',
    join(fixture, '.dev.vars'),
    '--test-scheduled',
  ]
}

/** Polls `GET path` until `test` passes (queues and crons deliver in the background). */
async function until<T>(get: () => Promise<T>, test: (v: T) => boolean): Promise<T | undefined> {
  for (let i = 0; i < 40; i++) {
    const v = await get().catch(() => undefined)
    if (v !== undefined && test(v)) return v
    await Bun.sleep(250)
  }
  return undefined
}

/**
 * examples/cloudflare: each binding from a portable endpoint, `ctx.files` on R2, ISR in Workers
 * KV, a queue round trip and a cron through src/worker.ts.
 */
async function checkBindings(origin: string): Promise<boolean> {
  const results: [string, boolean][] = []
  const r = (await (await fetch(`${origin}/api/bindings`)).json()) as Record<string, unknown>
  const count = (r.count as { n?: number } | null)?.n ?? 0
  const head = r.head as { size?: number } | null
  results.push([
    'vars and .dev.vars secrets',
    r.greeting === 'hello from vars' && r.secret === 'local-secret',
  ])
  results.push([
    'Workers KV (text and json)',
    r.kv === 'hello' && (r.doc as { n?: number })?.n === 1,
  ])
  results.push([
    'D1 (the row and what run() reports)',
    count >= 1 &&
      JSON.stringify(r.wrote) === '{"results":[{"name":"a"}],"success":true,"changes":1}',
  ])
  results.push([
    'R2 (put, get, head)',
    r.stored === 7 && r.r2 === 'from r2' && head?.size === 7 && r.type === 'text/plain',
  ])
  const none = ['kv', 'text', 'json', 'row', 'object', 'header', 'query']
  results.push([
    'what is not there is null',
    JSON.stringify(r.none) === JSON.stringify(Object.fromEntries(none.map((k) => [k, null]))),
  ])
  results.push(['onStart has the vars and the stores', r.started === 'hello from vars'])
  results.push([
    'ctx.files on R2',
    r.file === 'from ctx.files' && JSON.stringify(r.files) === '["notes/a.txt"]',
  ])
  const page = () => fetch(`${origin}/edition`, { headers: { accept: 'text/html' } })
  const first = (await page()).headers.get('x-fyrqo-cache')
  const second = (await page()).headers.get('x-fyrqo-cache')
  await Bun.sleep(2500)
  const third = (await page()).headers.get('x-fyrqo-cache')
  results.push([
    `ISR in Workers KV (${first} ${second} ${third})`,
    first === 'MISS' && second === 'HIT' && third === 'STALE',
  ])
  const id = Date.now()
  const sent = await fetch(`${origin}/api/jobs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify({ id }),
  })
  const jobs = () =>
    fetch(`${origin}/api/jobs`).then(
      (x) => x.json() as Promise<{ job: string | null; cron: string | null }>,
    )
  const job = await until(jobs, (j) => j.job === JSON.stringify({ id }))
  results.push(['queue round trip (src/worker.ts consumer)', sent.status === 202 && !!job])
  await fetch(`${origin}/__scheduled?cron=${encodeURIComponent('0 3 * * *')}`)
  const cron = await until(jobs, (j) => j.cron === '0 3 * * *')
  results.push(['cron through /__scheduled (src/worker.ts)', !!cron])
  for (const [name, ok] of results) console.log(`${ok ? '✓' : '✗'} ${name}`)
  return results.every(([, ok]) => ok)
}

/** The fixture's home page from each runtime, compared at the end (byte-identical HTML). */
const homes = new Map<string, string>()

/** `ctx.db` and `ctx.kv` through /api/notes: a row goes in, the view counter goes up. */
async function checkData(origin: string): Promise<boolean> {
  const post = await fetch(`${origin}/api/notes`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify({ text: 'from the e2e' }),
  })
  const first = (await (await fetch(`${origin}/api/notes`)).json()) as {
    notes: { text: string }[]
    views: number
  }
  const second = (await (await fetch(`${origin}/api/notes`)).json()) as { views: number }
  const ok =
    post.status === 201 &&
    first.notes.some((n) => n.text === 'from the e2e') &&
    second.views === first.views + 1
  console.log(`${ok ? '✓' : '✗'} ctx.db (D1) and ctx.kv (Workers KV)`)
  return ok
}
/** A frame from a channel socket, or a timeout. */
function nextFrame(ws: WebSocket, test: (f: { t: string; e?: string; d?: unknown }) => boolean) {
  return new Promise<{ t: string; e?: string; d?: unknown; id?: string }>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no frame in 10 s')), 10_000)
    ws.addEventListener('message', (e) => {
      const f = JSON.parse(String(e.data))
      if (test(f)) {
        clearTimeout(timer)
        resolve(f)
      }
    })
  })
}

/**
 * Channels on the channels Durable Object (Cloudflare): two connections in one room's object
 * see each other's messages over WebSocket (hibernation API). Who closes without a code is answered.
 */
async function checkChannels(origin: string): Promise<boolean> {
  const url = `${origin.replace('http', 'ws')}/_fyrqo/ch/chat?room=lobby`
  const open = async () => {
    const ws = new WebSocket(url)
    const hello = nextFrame(ws, (f) => f.t === 'hello')
    return { ws, id: (await hello).id as string }
  }
  let ok = false
  try {
    const a = await open()
    const b = await open()
    const got = nextFrame(b.ws, (f) => f.t === 'emit' && f.e === 'message')
    a.ws.send(JSON.stringify({ t: 'emit', e: 'send', d: { room: 'lobby', text: 'via the DO' } }))
    const message = (await got).d as { from: string; text: string }
    ok = message.from === a.id && message.text === 'via the DO'
    const end = new Promise<number>((resolve) => {
      b.ws.addEventListener('close', (e) => resolve(e.code))
    })
    a.ws.close()
    b.ws.close()
    const code = await Promise.race([end, Bun.sleep(5_000)])
    if (code !== 1005) console.log(`  who leaves gets ${code ?? 'no answer in 5 s'}`)
    ok &&= code === 1005
  } catch (e) {
    console.error(e)
  }
  console.log(`${ok ? '✓' : '✗'} channels on the FyrqoChannels Durable Object (WebSocket)`)
  return ok
}

/**
 * `ctx.channels` of examples/basic (`/api/desk`) from the Worker to the objects of two rooms of the channel `desk`:
 * `to(room)` reaches one, `broadcast` both, and `close` ends the connections of one with the reason: nothing comes after
 * it. (The host sends the socket's close frame at once, and ends the network connection when the object is idle.)
 */
async function checkSenders(origin: string): Promise<boolean> {
  const url = `${origin.replace('http', 'ws')}/_fyrqo/ch/desk?room=`
  const open = async (room: string) => {
    const ws = new WebSocket(url + room)
    const heard: string[] = []
    ws.addEventListener('message', (e) => void heard.push(String(e.data)))
    await nextFrame(ws, (f) => f.t === 'hello')
    return { ws, heard }
  }
  const ask = (query: string) => fetch(`${origin}/api/desk?${query}`, { method: 'POST' })
  let ok = false
  try {
    const [desk, other] = [await open('desk'), await open('other')]
    const until = async ({ heard }: typeof desk, n: number) => {
      for (let t = 0; t < 100 && heard.length < n; t++) await Bun.sleep(50)
    }
    await ask('text=one')
    await until(desk, 2)
    await ask('do=all&text=two')
    await until(desk, 3)
    await until(other, 2)
    await ask('do=close&text=Closed')
    await until(desk, 4)
    await ask('do=all&text=three')
    await until(other, 3)
    const note = (d: string) => JSON.stringify({ t: 'emit', e: 'note', d })
    const problem = { type: 'about:blank', title: 'Forbidden', status: 403, detail: 'Closed' }
    const end = JSON.stringify({ t: 'error', problem, end: true })
    const got = JSON.stringify([desk.heard.slice(1), other.heard.slice(1)])
    ok =
      got ===
      JSON.stringify([
        [note('one'), note('two'), end],
        [note('two'), note('three')],
      ])
    if (!ok) console.log(`  ${got}`)
    other.ws.close()
  } catch (e) {
    console.error(e)
  }
  console.log(`${ok ? '✓' : '✗'} ctx.channels reaches the FyrqoChannels Durable Objects`)
  return ok
}

/** The limits of the channel `quota`, counted in its Durable Object. */
async function checkQuota(origin: string): Promise<boolean> {
  const past = (detail: string, retryAfter: number) => ({
    type: 'about:blank',
    title: 'Too Many Requests',
    status: 429,
    detail,
    retryAfter,
  })
  const answer = (id: number) => ({ t: 'rpc', id, d: `You asked: question ${id}` })
  const refusal = (id: number) => ({ t: 'error', id, problem: past('Too many messages', 0) })
  const event = { t: 'error', problem: past('Too many messages', 0) }
  const want = [
    204,
    [429, '5', JSON.stringify(past('Too many open connections', 5))],
    [
      [refusal(4), event, { t: 'pong' }, answer(1), answer(2), answer(3)],
      [refusal(1)],
      [refusal(2)],
    ].map((frames) => frames.map((frame) => JSON.stringify(frame)).sort()),
  ]
  const got = await quotaScript((path, init) => fetch(origin + path, init)).catch(String)
  const ok = JSON.stringify(got) === JSON.stringify(want)
  console.log(`${ok ? '✓' : '✗'} the limits of a channel count in its Durable Object`)
  if (!ok) console.log(`  ${JSON.stringify(got)}`)
  return ok
}

/**
 * The same channel over SSE. Who opens it gets two frames at once (`hello`, and who is there) and then nothing but
 * heartbeats: they go on, however many reads of the stream came before.
 */
async function checkStream(origin: string): Promise<boolean> {
  let got = ''
  try {
    const r = await fetch(`${origin}/_fyrqo/ch/chat`, {
      headers: { accept: 'text/event-stream' },
      signal: AbortSignal.timeout(5_000),
    })
    const text = new TextDecoder()
    for await (const piece of r.body ?? []) {
      got += text.decode(piece, { stream: true })
      if (got.split(': ping').length > 3) break
    }
  } catch (e) {
    console.error(e)
  }
  const ok = /"t":"hello".*\n\ndata: .*"presence".*(\n\n: ping){3}/.test(got)
  console.log(`${ok ? '✓' : '✗'} an SSE channel goes on with its heartbeats after a message`)
  if (!ok) console.log(got)
  return ok
}

/** Runs the Worker's cron, as Wrangler does locally. */
const CRON = `/cdn-cgi/handler/scheduled?cron=${encodeURIComponent('0 3 * * *')}`

/**
 * Whom `ctx` names in a Rust function on the Worker (`worker/src/lib.rs`): its own visitor in requests that overlap and
 * in the work they leave behind, and nobody in the Worker's cron and queue handlers and in a task the app spawns, also
 * after a request that panicked. Each has the Worker's variables, and what it hands to `wait_until` finishes.
 */
async function checkVisitors(origin: string): Promise<boolean> {
  const get = (path: string, visitor = '10.0.0.9') =>
    fetch(`${origin}/worker/${path}`, { headers: { 'cf-connecting-ip': visitor } })
  // The cron was this isolate's first event, before the app was built.
  const want = ['cron: nobody', 'cron, later: nobody']
  const visit = async (visitor: string): Promise<boolean> => {
    want.push(`request of ${visitor}: ${visitor}`, `request of ${visitor}, later: ${visitor}`)
    want.push(`task of ${visitor}: nobody`, `task of ${visitor}, later: nobody`)
    return (await (await get('visit', visitor)).json()) === `${visitor} in the Worker`
  }
  const read = async () => ((await (await get('notes')).json()) as string[]).sort()
  const noted = async (): Promise<boolean> => {
    await until(read, (notes) => notes.length >= want.length)
    const notes = await read()
    const all = want.map((line) => `${line} in the Worker`).sort()
    if (Bun.deepEquals(notes, all)) return true
    console.log({ missing: all.filter((n) => !notes.includes(n)), notes })
    return false
  }
  const answers = await Promise.all(['10.0.0.1', '10.0.0.2', '10.0.0.3'].map(visit))
  await get('send')
  want.push('queue: nobody', 'queue, later: nobody')
  const own = !answers.includes(false) && (await noted())
  console.log(`${own ? '✓' : '✗'} the platform of a Rust function: its own request's, or nobody's`)
  const panicked = (await get('panic', '10.0.0.66')).status === 500
  const after = panicked && (await visit('10.0.0.4')) && (await noted())
  console.log(`${after ? '✓' : '✗'} the same after a request that panicked`)
  return own && after
}

/**
 * Requests that come at once and wait for the same work: one run of an endpoint kept for everyone, another one when the
 * first panics, turns in KV.
 */
async function checkShared(origin: string): Promise<boolean> {
  const at = async (path: string, read: (r: Response) => unknown): Promise<unknown[]> => {
    const six = Array.from({ length: 6 }, () => fetch(`${origin}/worker/${path}`))
    return (await Promise.all((await Promise.all(six)).map(read))).sort()
  }
  const got = {
    copy: await at('copy', (r) => r.text()),
    broken: await at('broken', (r) => (r.ok ? r.text() : r.status)),
    limited: await at('limited', (r) => r.status),
  }
  const ok = Bun.deepEquals(got, {
    copy: Array(6).fill('1'),
    broken: [...Array(5).fill('2'), 500],
    limited: [...Array(5).fill(200), 429],
  })
  console.log(`${ok ? '✓' : '✗'} requests that wait for the same work are all answered`)
  if (!ok) console.log(got)
  return ok
}

/** examples/cloudflare: letters outside ASCII in the bytes of a header, of a cookie and of an answer's header. */
async function checkWords(origin: string): Promise<boolean> {
  // In a header, JavaScript has a character for each byte.
  const bytes = (text: string): string => Buffer.from(text).toString('latin1')
  const r = await fetch(`${origin}/api/words`, {
    headers: { 'x-city': bytes('Zürich'), cookie: bytes('city=Zürich') },
  })
  const got = [r.status, await r.text(), r.headers.get('content-disposition')]
  const ok = Bun.deepEquals(got, [
    200,
    '{"header":"Zürich","cookie":"Zürich"}',
    bytes('attachment; filename="café.pdf"'),
  ])
  console.log(`${ok ? '✓' : '✗'} letters outside ASCII in headers and cookies`)
  if (!ok) console.log(got)
  return ok
}

const targets: Record<string, Target> = {
  node: {
    port: 5101,
    start: async () => {
      const out = await buildWith('node')
      return Bun.spawn(['node', join(out, 'node', 'index.js')], {
        env: { ...process.env, PORT: '5101', FYRQO_WORKERS: '1' },
        stdout: 'ignore',
        stderr: 'ignore',
      })
    },
  },
  'aws-lambda': {
    port: 5102,
    start: async () => {
      const out = join(await buildWith('aws-lambda'), 'lambda')
      return Bun.spawn(
        [
          'node',
          join(here, 'platform.mjs'),
          'lambda',
          join(out, 'index.mjs'),
          join(out, 'client'),
          '5102',
        ],
        { stdout: 'ignore', stderr: 'ignore' },
      )
    },
  },
  netlify: {
    port: 5103,
    start: async () => {
      const out = await buildWith('netlify')
      const fn = join(example, '.netlify', 'functions-internal', 'fyrqo-server.mjs')
      return Bun.spawn(
        ['node', join(here, 'platform.mjs'), 'netlify', fn, join(out, 'client'), '5103'],
        { stdout: 'ignore', stderr: 'ignore' },
      )
    },
  },
  deno: {
    port: 5104,
    start: async () => {
      await buildWith('deno')
      // As the adapter says to, with a thread for each core.
      const command = /\(run: (.+)\)$/.exec(printed.get('deno') ?? '')?.[1] ?? ''
      return Bun.spawn(command.split(' '), {
        env: { ...process.env, PORT: '5104', DENO_NO_UPDATE_CHECK: '1' },
        stdout: 'ignore',
        stderr: 'ignore',
      })
    },
  },
  cloudflare: {
    port: 5105,
    data: true,
    channels: true,
    start: async () => {
      ensureTools()
      const out = await buildWith('cloudflare')
      return Bun.spawn(wranglerDev(out, 5105), {
        cwd: out,
        env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' },
        stdout: 'ignore',
        stderr: 'ignore',
      })
    },
  },
  vercel: {
    port: 5106,
    start: async () => {
      ensureTools()
      await buildWith('vercel')
      const output = join(example, '.vercel', 'output')
      // The edge runtime runs scripts, not modules: expose the function as a global.
      const entry = join(tools, 'vercel-entry.js')
      writeFileSync(
        entry,
        `import fn from ${JSON.stringify(join(output, 'functions', 'render.func', 'index.js'))}\nglobalThis.__vercel = fn\n`,
      )
      const r = await Bun.build({
        entrypoints: [entry],
        format: 'iife',
        target: 'browser',
        outdir: tools,
        naming: 'vercel-fn.js',
      })
      if (!r.success) throw new Error('wrapping the Vercel function failed')
      // Next to its node_modules, so `import 'edge-runtime'` resolves.
      cpSync(join(here, 'edge.mjs'), join(tools, 'edge.mjs'))
      return Bun.spawn(
        [
          'node',
          join(tools, 'edge.mjs'),
          join(tools, 'vercel-fn.js'),
          join(output, 'static'),
          '5106',
        ],
        {
          cwd: tools,
          stdout: 'ignore',
          stderr: 'ignore',
        },
      )
    },
  },
  'rust-native': {
    port: 5107,
    start: async () => {
      const out = await buildRustWith('rust')
      return Bun.spawn([join(out, 'server', 'app'), '--port', '5107', '--host', 'localhost'], {
        env: { ...process.env, FYRQO_DIST: out },
        stdout: 'ignore',
        stderr: 'ignore',
      })
    },
  },
  'cloudflare-app': {
    port: 5109,
    bindings: true,
    channels: true,
    start: async () => {
      ensureTools()
      const out = await buildFixture('ts')
      return Bun.spawn(wranglerFixture(out, 5109), {
        cwd: out,
        env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' },
        stdout: 'ignore',
        stderr: 'inherit',
      })
    },
  },
  'rust-cloudflare-app': {
    port: 5110,
    bindings: true,
    channels: true,
    start: async () => {
      ensureTools()
      const out = await buildFixture('rust')
      return Bun.spawn(wranglerFixture(out, 5110), {
        cwd: out,
        env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' },
        stdout: 'ignore',
        stderr: 'inherit',
      })
    },
  },
  'rust-cloudflare': {
    port: 5108,
    data: true,
    channels: true,
    visitors: true,
    start: async () => {
      ensureTools()
      const out = await buildRustWith('cloudflare')
      return Bun.spawn(wranglerDev(out, 5108), {
        cwd: out,
        env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' },
        stdout: 'ignore',
        stderr: 'inherit',
      })
    },
  },
}

const wanted = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(targets)
const failed: string[] = []
for (const name of wanted) {
  const target = targets[name]
  if (!target) throw new Error(`Unknown target ${name}`)
  console.log(`\n== ${name}`)
  let proc: Subprocess | undefined
  try {
    proc = await target.start()
    const origin = `http://localhost:${target.port}`
    await waitFor(target.visitors ? origin + CRON : origin, proc)
    if (target.bindings) {
      homes.set(name, await (await fetch(origin, { headers: { accept: 'text/html' } })).text())
      if (
        !(await checkBindings(origin)) ||
        !(await checkWords(origin)) ||
        (target.channels && !(await checkChannels(origin)))
      )
        failed.push(name)
      continue
    }
    const smoke = Bun.spawnSync(['bun', join(here, 'smoke.ts'), origin], {
      stdout: 'inherit',
      stderr: 'inherit',
    })
    if (
      smoke.exitCode !== 0 ||
      (target.data && !(await checkData(origin))) ||
      (target.channels &&
        [
          await checkChannels(origin),
          await checkSenders(origin),
          await checkQuota(origin),
          await checkStream(origin),
        ].includes(false)) ||
      (target.visitors && !((await checkVisitors(origin)) && (await checkShared(origin))))
    )
      failed.push(name)
  } catch (e) {
    console.error(e instanceof Error ? e.message : e)
    failed.push(name)
  } finally {
    proc?.kill()
    await proc?.exited
  }
}
const ts = homes.get('cloudflare-app')
const rust = homes.get('rust-cloudflare-app')
if (ts !== undefined && rust !== undefined) {
  const same = ts === rust
  console.log(`${same ? '✓' : '✗'} examples/cloudflare: the same HTML from both runtimes`)
  if (!same) failed.push('cloudflare-app parity')
}
console.log(failed.length ? `\nFAILED: ${failed.join(', ')}` : '\nAll runtimes pass.')
process.exit(failed.length ? 1 : 0)
