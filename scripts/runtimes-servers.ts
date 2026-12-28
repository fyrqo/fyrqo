/**
 * The servers of the runtime comparison (`scripts/bench-runtimes.ts`): builds the app of `benchmarks/runtimes/app` in
 * each of its forms and the bare server of each language, starts them, and compares what they answer.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { family } from './process-usage.ts'
import { type Kind, ROUTES, type Route, type Runtime } from './runtimes-data.ts'

const ROOT = join(import.meta.dir, '..')
const HERE = join(ROOT, 'benchmarks', 'runtimes')
const APP = join(HERE, 'app')
const BARE = join(HERE, 'bare')
const NOTES = join(APP, 'public', 'notes.txt')
/** What the comparison builds and keeps, out of git. */
const WORK = join(HERE, '.fyrqo')

/** The body of `/orders`: what a small shop sends. */
export const ORDER = JSON.stringify({
  customer: 'Ada',
  lines: Array.from({ length: 5 }, (_, i) => ({ sku: `a${i}`, count: 2, price: 1.5 })),
})

/** The path of each route, and the body where it is a POST. */
export const REQUESTS: Record<Route, { path: string; body?: string }> = {
  hello: { path: '/hello' },
  orders: { path: '/orders', body: ORDER },
  rows: { path: '/rows' },
  notes: { path: '/notes.txt' },
  upstream: { path: '/upstream' },
  script: { path: '/script' },
}

export interface Server {
  runtime: Runtime
  kind: Kind
  command: string[]
  cwd: string
  env: Record<string, string>
}

export const nameOf = ({ runtime, kind }: Pick<Server, 'runtime' | 'kind'>): string =>
  `${runtime} (${kind})`

/** Runs a command and gives its output; what it printed is the error when it fails. */
export function run(command: string[], cwd = ROOT, env: Record<string, string> = {}): string {
  const done = Bun.spawnSync(command, {
    cwd,
    env: { ...process.env, ...env },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const out = `${done.stdout}${done.stderr}`
  if (done.exitCode !== 0) throw new Error(`${command.join(' ')} failed:\n${out}`)
  return out
}

/** The Duoryn compiler as Fyrqo finds it: `FYRQO_DUORYN`, else `duoryn` on the PATH. */
export function duoryn(): string[] {
  const set = process.env.FYRQO_DUORYN
  if (!set) return ['duoryn']
  return set.endsWith('.mjs') ? ['bun', set] : [set]
}

/** Where Cargo puts the bare server, the upstream and the load tool. */
const target = (): string => process.env.CARGO_TARGET_DIR ?? join(WORK, 'target')
export const tool = (name: string): string => join(target(), 'release', name)

/** Builds the app's forms and the bare servers of these runtimes, and the load tool. */
export function build(runtimes: Runtime[]): void {
  mkdirSync(WORK, { recursive: true })
  const manifest = join(HERE, 'rust', 'Cargo.toml')
  run(['cargo', 'build', '--release', '--locked', '--manifest-path', manifest], ROOT, {
    CARGO_TARGET_DIR: target(),
  })
  if (runtimes.includes('duoryn'))
    run([...duoryn(), 'build', join(BARE, 'server.duo'), '-o', join(WORK, 'bare-duoryn')])
  const cli = join(ROOT, 'packages', 'fyrqo', 'bin', 'fyrqo.ts')
  for (const runtime of runtimes) {
    console.log(`building the app for ${runtime}`)
    const said = run(['bun', cli, 'build', runtime], APP, { NODE_ENV: 'production' })
    writeFileSync(join(WORK, `build-${runtime}.log`), said)
    // `/script` stands for code that stays JavaScript, and nothing else may: when a compiler learns it, or no longer
    // takes one of the others, the numbers would be about something else.
    const kept =
      runtime === 'rust' ? keptByRust(said) : runtime === 'duoryn' ? keptByDuoryn(said) : KEPT
    if (kept.join() !== KEPT.join())
      throw new Error(
        `In the build for ${runtime} ${kept.join(', ') || 'nothing'} stays JavaScript:\n${said}`,
      )
  }
}

const KEPT = ['script']
const inOrder = (found: IterableIterator<RegExpExecArray>): string[] =>
  [...new Set([...found].map(([, route = '']) => route))].sort()

/** The routes with code that a Rust build leaves to JavaScript, from what it prints. */
export const keptByRust = (output: string): string[] =>
  inOrder(output.matchAll(/^\s*rust:\s+src\/routes\/(\w+)\/\+\w+\.tsx?:\d+ /gm))

/** The endpoints that a Duoryn build leaves to JavaScript, but for `/upstream`: `fetch()` always stays there. */
export const keptByDuoryn = (output: string): string[] =>
  inOrder(output.matchAll(/^\s+\/(\w+): (?!a page$)/gm)).filter((route) => route !== 'upstream')

/** The servers of these runtimes, Fyrqo's and the bare one beside each other. `cpus`: how many processors each has. */
export function servers(runtimes: Runtime[], cpus: number, upstream: string): Server[] {
  const dist = (...path: string[]): string => join(APP, 'dist', ...path)
  const deno = ['deno', 'run', '-A', '--unstable-net']
  const fyrqo: Record<Runtime, string[]> = {
    bun: ['bun', dist('bun', 'index.js')],
    node: ['node', dist('node', 'node', 'index.js')],
    deno: [...deno, dist('deno', 'deno', 'server.js')],
    rust: [dist('rust', 'server', 'app')],
    duoryn: ['bun', dist('duoryn', 'index.js')],
  }
  const bare: Record<Runtime, string[]> = {
    bun: ['bun', join(BARE, 'bun.ts')],
    node: ['node', join(BARE, 'node.ts')],
    deno: [
      'deno',
      'serve',
      '--quiet',
      '--parallel',
      '-A',
      '--host',
      '127.0.0.1',
      join(BARE, 'deno.ts'),
    ],
    rust: [tool('benchmark-runtimes')],
    duoryn: [join(WORK, 'bare-duoryn')],
  }
  const shared = { NODE_ENV: 'production', HOST: '127.0.0.1', UPSTREAM_URL: upstream }
  const settings = {
    ...shared,
    WORKERS: String(cpus),
    DENO_JOBS: String(cpus),
    NOTES,
    ROWS_HEAD: join(BARE, 'rows-head.txt'),
  }
  return runtimes.flatMap((runtime): Server[] => [
    { runtime, kind: 'fyrqo', command: fyrqo[runtime], cwd: APP, env: shared },
    { runtime, kind: 'bare', command: bare[runtime], cwd: BARE, env: settings },
  ])
}

/** `server` listening on `port`, on these processors only. */
export function start(server: Server, port: number, cpus: string): Bun.Subprocess {
  const [program = '', ...args] = server.command
  // `deno serve` takes its port as an option, everything else from `PORT`.
  const more = args[0] === 'serve' ? ['serve', '--port', String(port), ...args.slice(1)] : args
  return Bun.spawn(['taskset', '-c', cpus, program, ...more], {
    cwd: server.cwd,
    env: { ...process.env, ...server.env, PORT: String(port) },
    stdout: 'ignore',
    stderr: 'inherit',
  })
}

/** Ends a server with everything it started. */
export async function stop(proc: Bun.Subprocess): Promise<void> {
  const all = family(proc.pid)
  proc.kill()
  await Promise.race([proc.exited, Bun.sleep(5000)])
  for (const pid of all) {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      // It has ended by itself.
    }
  }
  await proc.exited
}

/** What a visitor sees of an answer, as far as the servers have to agree. */
export interface Answer {
  status: number
  type: string
  body: string
}

export async function ask(origin: string, route: Route, body?: string): Promise<Answer> {
  const { path, body: own } = REQUESTS[route]
  const sent = body ?? own
  const answer = await fetch(`${origin}${path}`, {
    keepalive: false,
    ...(sent === undefined
      ? {}
      : { method: 'POST', body: sent, headers: { 'content-type': 'application/json' } }),
  })
  return {
    status: answer.status,
    type: answer.headers.get('content-type') ?? '',
    body: await answer.text(),
  }
}

/** Every answer of one server: each route, and the status for a body that is no order. */
export async function answers(origin: string): Promise<Map<string, Answer>> {
  const all = new Map<string, Answer>()
  for (const route of ROUTES) all.set(route, await ask(origin, route))
  const refused = await ask(origin, 'orders', '{"customer":"","lines":[]}')
  // How an error looks is Fyrqo's own; that the body is refused is not.
  all.set('orders, refused', { status: refused.status, type: '', body: '' })
  return all
}

const shorten = (text: string): string => (text.length > 60 ? `${text.slice(0, 60)}…` : text)

/** Where `found` differs from `expected`, one line for each answer. */
export function differences(
  expected: Map<string, Answer>,
  found: Map<string, Answer>,
  name: string,
): string[] {
  return [...expected].flatMap(([route, want]) => {
    const got = found.get(route)
    if (!got) return `${name}, ${route}: no answer`
    if (got.status !== want.status)
      return `${name}, ${route}: status ${got.status}, not ${want.status}`
    if (got.type !== want.type) return `${name}, ${route}: type "${got.type}", not "${want.type}"`
    if (got.body === want.body) return []
    let at = 0
    while (got.body[at] === want.body[at]) at++
    const from = Math.max(0, at - 10)
    return `${name}, ${route}: at character ${at} "${shorten(got.body.slice(from))}", not "${shorten(want.body.slice(from))}"`
  })
}
