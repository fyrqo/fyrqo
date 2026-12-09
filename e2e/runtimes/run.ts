/**
 * Builds examples/basic with each adapter and runs the same smoke test (smoke.ts) against it on
 * the real runtime: Node, Deno, Cloudflare's workerd, Vercel's Edge Runtime. One at a time,
 * so it fits in little memory. Needs `node` and `deno` on PATH; wrangler and edge-runtime are
 * installed on first run into .fyrqo/runtimes.
 *
 *   bun run e2e:runtimes            # all
 *   bun run e2e:runtimes deno node  # some
 */
import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Subprocess } from 'bun'
import { build } from '../../packages/cli/src/build.ts'
import { loadConfig } from '../../packages/cli/src/config.ts'
import { prerenderPages } from '../../packages/cli/src/prerender.ts'

const root = join(import.meta.dir, '..', '..')
const example = join(root, 'examples', 'basic')
const tools = join(root, '.fyrqo', 'runtimes')
const here = import.meta.dir

/** Cloudflare targets use Workers KV and D1 (local bindings from `wrangler dev`, declared in wrangler.jsonc here). */
const WORKERS_DATA = {
  kv: { driver: 'cloudflare-kv', binding: 'KV' },
  db: { driver: 'd1', binding: 'DB' },
} as const
const workersData = <T extends { app: object }>(config: T, name: string): T =>
  name === 'cloudflare' ? { ...config, app: { ...config.app, data: WORKERS_DATA } } : config
/** Adapter options per target: Cloudflare reads this folder's wrangler.jsonc. */
const adapterOptions = (name: string): Record<string, unknown> | undefined =>
  name === 'cloudflare' ? { config: join(here, 'wrangler.jsonc') } : undefined

/** `wrangler dev` for a build: its generated config, under Node when installed (else Bun). */
function wranglerDev(out: string, port: number): string[] {
  const config = join(out, 'cloudflare', 'wrangler.json')
  const args = ['dev', '-c', config, '--port', String(port)]
  return Bun.which('node')
    ? [join(tools, 'node_modules', '.bin', 'wrangler'), ...args]
    : [process.execPath, join(tools, 'node_modules', 'wrangler', 'bin', 'wrangler.js'), ...args]
}

async function buildWith(name: string): Promise<string> {
  const mod = await import(`../../packages/adapters/${name}/src/index.ts`)
  const factory = Object.values(mod).find(
    (v) => typeof v === 'function' && /Adapter$/.test((v as { name: string }).name),
  ) as (options?: Record<string, unknown>) => { build: (ctx: unknown) => Promise<void> }
  const adapter = factory(adapterOptions(name))
  const outDir = join(example, '.fyrqo', `runtime-${name}`)
  const config = workersData(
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
    log: () => {},
  })
  return outDir
}

/** examples/basic built with `--runtime rust`: the native binary, plus the adapter's output. */
async function buildRustWith(name: string): Promise<string> {
  const { buildRust, buildWorker } = await import('../../packages/cli/src/rust.ts')
  const mod = await import(`../../packages/adapters/${name}/src/index.ts`)
  const factory = Object.values(mod).find(
    (v) => typeof v === 'function' && /Adapter$/.test((v as { name: string }).name),
  ) as (options?: Record<string, unknown>) => { build: (ctx: unknown) => Promise<void> }
  const adapter = factory(adapterOptions(name))
  const outDir = join(example, '.fyrqo', `runtime-rust-${name}`)
  const loaded = await loadConfig(example, 'production', { runtime: 'rust' })
  const config = workersData({ ...loaded, adapter: adapter as never, outDir }, name)
  const result = await build(config)
  const log = (m: string): void => console.log(`  ${m}`)
  const native = await buildRust(config, log)
  await adapter.build({
    root: example,
    outDir,
    clientDir: result.clientDir,
    serverEntry: result.serverEntry,
    prerendered: native.prerendered,
    backend: { runtime: 'rust', mode: config.backend.mode },
    rust: { binary: native.binary, worker: (out: string) => buildWorker(config, out, log) },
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

type Target = { port: number; start: () => Promise<Subprocess>; data?: true; channels?: true }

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
 * see each other's messages over WebSocket (hibernation API).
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
    a.ws.close()
    b.ws.close()
  } catch (e) {
    console.error(e)
  }
  console.log(`${ok ? '✓' : '✗'} channels on the FyrqoChannels Durable Object (WebSocket)`)
  return ok
}

const targets: Record<string, Target> = {
  node: {
    port: 5101,
    start: async () => {
      const out = await buildWith('node')
      return Bun.spawn(['node', join(out, 'node', 'index.js')], {
        env: { ...process.env, PORT: '5101' },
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
      const out = await buildWith('deno')
      return Bun.spawn(['deno', 'run', '-A', join(out, 'deno', 'server.js')], {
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
  'rust-cloudflare': {
    port: 5108,
    data: true,
    channels: true,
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
    await waitFor(origin, proc)
    const smoke = Bun.spawnSync(['bun', join(here, 'smoke.ts'), origin], {
      stdout: 'inherit',
      stderr: 'inherit',
    })
    if (
      smoke.exitCode !== 0 ||
      (target.data && !(await checkData(origin))) ||
      (target.channels && !(await checkChannels(origin)))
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
console.log(failed.length ? `\nFAILED: ${failed.join(', ')}` : '\nAll runtimes pass.')
process.exit(failed.length ? 1 : 0)
