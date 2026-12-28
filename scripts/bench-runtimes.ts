/**
 * Compares Fyrqo's runtimes with each other and with the bare server of each language, on this machine:
 *
 *   bun run bench:runtimes                        everything, about an hour; writes benchmarks/runtimes.json
 *   bun run bench:runtimes --quick                one short round, about two minutes, to see that all works
 *   bun run bench:runtimes --runtimes bun,rust --routes hello,rows --rounds 3
 *
 * --rounds 5 --seconds 4 --warm-up 5 --connections 64   how it measures
 * --server-cpus 0-3 --upstream-cpus 4,5 --load-cpus 6-11   which processors each part has (default: a third for the
 *                                               server, a sixth for the upstream, the rest for the load tool)
 * --machine "a virtual machine"                 what the page calls this machine
 * --no-build                                    takes what the last run built
 * --out <file>                                  where the results go. A run of a part writes nothing without it
 *
 * It builds the app and the bare servers (benchmarks/runtimes), compares all their answers and stops when one differs,
 * then measures. Each measurement has a server of its own, and every other round goes through the servers backwards, so
 * that a machine that gets slower with time slows nobody more than the others. Linux only: it reads `/proc`.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { availableParallelism, cpus, totalmem } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { s } from '../packages/fyrqo/src/openapi/schema.ts'
import { freePort, startLocal } from './local-server.ts'
import { cpuMicros, memoryMiB } from './process-usage.ts'
import {
  type Comparison,
  DATA_FILE,
  parseComparison,
  type Result,
  ROUTES,
  type Round,
  type Route,
  RUNTIMES,
  type Runtime,
  summary,
} from './runtimes-data.ts'
import {
  type Answer,
  answers,
  build,
  differences,
  duoryn,
  nameOf,
  REQUESTS,
  run,
  type Server,
  servers,
  start,
  stop,
  tool,
} from './runtimes-servers.ts'

const ROOT = join(import.meta.dir, '..')
const EXPECTED = join(ROOT, 'benchmarks', 'runtimes', '.fyrqo', 'expected')
/** All workers of a server listen after the first one answers. */
const SETTLE_MS = 400
/** So many connections ask for `/upstream` for each one elsewhere: these requests mostly wait. */
const UPSTREAM_TIMES = 4
const UPSTREAM_DELAY_MS = 5

interface Options {
  runtimes: Runtime[]
  routes: Route[]
  rounds: number
  seconds: number
  warmUp: number
  connections: number
  cpus: { server: string; upstream: string; load: string }
  machine: string
  build: boolean
  /** Where the results go, if anywhere. */
  out: string | undefined
}

/** `0-3,6` as the numbers it stands for. */
export function cpuList(text: string): number[] {
  return text.split(',').flatMap((part) => {
    const [, first = '', last = first] = /^(\d+)(?:-(\d+))?$/.exec(part) ?? []
    if (!first || Number(last) < Number(first))
      throw new Error(`"${text}" is no list of processors`)
    return Array.from({ length: Number(last) - Number(first) + 1 }, (_, i) => Number(first) + i)
  })
}

/** A machine's processors in three parts: server, upstream, load tool. */
export function split(count: number): Options['cpus'] {
  if (count < 4)
    throw new Error(
      `${count} processors are too few to keep the server and the load tool apart: name them with --server-cpus, --upstream-cpus and --load-cpus`,
    )
  const server = Math.floor(count / 3)
  const upstream = Math.max(1, Math.floor(count / 6))
  const list = (from: number, to: number): string => (from === to ? `${from}` : `${from}-${to}`)
  return {
    server: list(0, server - 1),
    upstream: list(server, server + upstream - 1),
    load: list(server + upstream, count - 1),
  }
}

/** The names in `text` that are in `known`, in the order of `known`. */
function chosen<T extends string>(text: string | undefined, known: readonly T[]): T[] {
  if (text === undefined) return [...known]
  const names = text.split(',')
  const wrong = names.find((name) => !known.some((one) => one === name))
  if (wrong !== undefined) throw new Error(`"${wrong}" is none of ${known.join(', ')}`)
  return known.filter((name) => names.includes(name))
}

function positive(text: string, name: string): number {
  const value = Number(text)
  if (!(value > 0)) throw new Error(`--${name} takes a number above 0, not "${text}"`)
  return value
}

export function options(args: string[], processors: number): Options {
  const { values } = parseArgs({
    args,
    options: {
      runtimes: { type: 'string' },
      routes: { type: 'string' },
      quick: { type: 'boolean', default: false },
      rounds: { type: 'string' },
      seconds: { type: 'string' },
      'warm-up': { type: 'string' },
      connections: { type: 'string', default: '64' },
      'server-cpus': { type: 'string' },
      'upstream-cpus': { type: 'string' },
      'load-cpus': { type: 'string' },
      machine: { type: 'string', default: 'a computer' },
      'no-build': { type: 'boolean', default: false },
      out: { type: 'string' },
    },
  })
  const { quick } = values
  const whole = !quick && values.runtimes === undefined && values.routes === undefined
  const { 'server-cpus': server, 'upstream-cpus': upstream, 'load-cpus': load } = values
  const named = server && upstream && load ? { server, upstream, load } : undefined
  const parts = named ?? split(processors)
  return {
    runtimes: chosen(values.runtimes, RUNTIMES),
    routes: chosen(values.routes, ROUTES),
    rounds: Math.ceil(positive(values.rounds ?? (quick ? '1' : '5'), 'rounds')),
    seconds: positive(values.seconds ?? (quick ? '0.5' : '4'), 'seconds'),
    warmUp: positive(values['warm-up'] ?? (quick ? '0.3' : '5'), 'warm-up'),
    connections: Math.ceil(positive(values.connections, 'connections')),
    cpus: {
      server: server ?? parts.server,
      upstream: upstream ?? parts.upstream,
      load: load ?? parts.load,
    },
    machine: values.machine,
    build: !values['no-build'],
    out: values.out ? resolve(values.out) : whole ? join(ROOT, DATA_FILE) : undefined,
  }
}

/** Starts `server`, waits for all of its workers, runs `work` and ends it. */
async function during<T>(
  server: Server,
  cpus: string,
  work: (at: { origin: string; port: number; pid: number }) => Promise<T>,
): Promise<T> {
  const local = await startLocal(nameOf(server), (port) => start(server, port, cpus), '/hello')
  try {
    await Bun.sleep(SETTLE_MS)
    return await work({ origin: local.origin, port: local.port, pid: local.proc.pid })
  } finally {
    await stop(local.proc)
  }
}

/** Every server's answers, compared with those of the first. They are what the load tool expects. */
async function sameAnswers(all: Server[], cpus: string): Promise<Map<string, Answer>> {
  let expected: Map<string, Answer> | undefined
  const wrong: string[] = []
  for (const server of all) {
    const found = await during(server, cpus, ({ origin }) => answers(origin))
    expected ??= found
    wrong.push(...differences(expected, found, nameOf(server)))
  }
  if (!expected) throw new Error('No server to compare')
  for (const [route, { status }] of expected)
    if (status !== (route === 'orders, refused' ? 400 : 200))
      wrong.push(`${route}: status ${status}`)
  if (wrong.length > 0) throw new Error(`The servers do not answer the same:\n${wrong.join('\n')}`)
  return expected
}

const Loaded = s.object({
  rps: s.number(),
  p50: s.number(),
  p99: s.number(),
  p999: s.number(),
  errors: s.integer(),
})

const rounded = (value: number, digits: number): number => Number(value.toFixed(digits))

/** One run of the load tool against a server that listens, with what the server used meanwhile. */
async function load(route: Route, port: number, pid: number, o: Options): Promise<Round> {
  const { path, body } = REQUESTS[route]
  const connections = o.connections * (route === 'upstream' ? UPSTREAM_TIMES : 1)
  const threads = cpuList(o.cpus.load).length
  const numbers = [connections, o.warmUp, o.seconds, threads].map(String)
  const proc = Bun.spawn(
    [
      'taskset',
      '-c',
      o.cpus.load,
      tool('load'),
      String(port),
      path,
      ...numbers,
      join(EXPECTED, route),
    ],
    { env: { ...process.env, ...(body ? { BODY: body } : {}) }, stdout: 'pipe', stderr: 'inherit' },
  )
  const serverCpus = cpuList(o.cpus.server)
  let cpu = 0
  let memory = 0
  let text = ''
  let line = ''
  for await (const part of proc.stdout.pipeThrough(new TextDecoderStream())) {
    text += part
    while (text.includes('\n')) {
      line = text.slice(0, text.indexOf('\n'))
      text = text.slice(line.length + 1)
      if (line === 'measuring') cpu = -cpuMicros(serverCpus)
      if (line === 'measured') {
        cpu += cpuMicros(serverCpus)
        memory = memoryMiB(pid)
      }
    }
  }
  if ((await proc.exited) !== 0) throw new Error(`The load tool failed for ${path}`)
  const seen = Loaded.parse(JSON.parse(line))
  const requests = Math.max(1, seen.rps * o.seconds)
  return { ...seen, cpu: rounded(cpu / requests, 2), memory: rounded(memory, 1) }
}

/** Measures every route on every server, round by round. */
async function measure(all: Server[], o: Options): Promise<Result[]> {
  const results = new Map<string, Result>()
  for (let round = 0; round < o.rounds; round++)
    for (const route of o.routes)
      for (const server of round % 2 ? [...all].reverse() : all) {
        const { runtime, kind } = server
        const seen = await during(server, o.cpus.server, ({ port, pid }) =>
          load(route, port, pid, o),
        )
        const key = `${route} ${nameOf(server)}`
        const result: Result = results.get(key) ?? { runtime, route, kind, rounds: [] }
        result.rounds.push(seen)
        results.set(key, result)
        console.log(
          `${round + 1}/${o.rounds} ${key.padEnd(24)} ${String(seen.rps).padStart(7)}/s  p50 ${seen.p50}  p99 ${seen.p99}  p99.9 ${seen.p999} ms  ${seen.cpu} us  ${seen.memory} MiB  errors ${seen.errors}`,
        )
      }
  // By place and not by the order of the rounds, so that two files can be compared.
  const place = ({ route, runtime, kind }: Result): number =>
    ROUTES.indexOf(route) * 100 + RUNTIMES.indexOf(runtime) * 10 + (kind === 'bare' ? 1 : 0)
  return [...results.values()].sort((a, b) => place(a) - place(b))
}

/** The measured code: the last commit that changed the framework, and how far it is from its release. */
function measuredCode(): Comparison['fyrqo'] {
  const sources = ['packages', 'crates', 'Cargo.lock', 'bun.lock']
  const changed = run(['git', 'status', '--porcelain', '--', ...sources]).trim()
  if (changed) throw new Error(`The framework has changes that are in no commit:\n${changed}`)
  const manifest: unknown = JSON.parse(run(['cat', 'packages/fyrqo/package.json']))
  const { version } = s.object({ version: s.string() }).parse(manifest)
  const commit = run(['git', 'log', '-1', '--format=%H', '--', ...sources]).trim()
  const ahead = run(['git', 'rev-list', '--count', `fyrqo@${version}..${commit}`]).trim()
  return { version, commit, ahead: Number(ahead) }
}

const versionIn = (text: string): string => /\d+\.\d+\.\d+/.exec(text)?.[0] ?? text.trim()

function tools(runtimes: Runtime[]): Record<string, string> {
  const commands: Record<Runtime, string[]> = {
    bun: ['bun', '--version'],
    node: ['node', '--version'],
    deno: ['deno', '--version'],
    rust: ['rustc', '--version'],
    duoryn: [...duoryn(), '--version'],
  }
  return Object.fromEntries(runtimes.map((name) => [name, versionIn(run(commands[name]))]))
}

async function main(): Promise<void> {
  const o = options(process.argv.slice(2), availableParallelism())
  const fyrqo = measuredCode()
  const versions = tools(o.runtimes)
  if (o.build) build(o.runtimes)

  const upstreamPort = freePort()
  const upstream = Bun.spawn(['taskset', '-c', o.cpus.upstream, tool('upstream')], {
    env: {
      ...process.env,
      PORT: String(upstreamPort),
      WORKERS: String(cpuList(o.cpus.upstream).length),
      DELAY_MS: String(UPSTREAM_DELAY_MS),
    },
    stdout: 'ignore',
    stderr: 'inherit',
  })
  try {
    const serverCpus = cpuList(o.cpus.server).length
    const all = servers(o.runtimes, serverCpus, `http://127.0.0.1:${upstreamPort}/`)
    mkdirSync(EXPECTED, { recursive: true })
    for (const [route, { body }] of await sameAnswers(all, o.cpus.server))
      writeFileSync(join(EXPECTED, route), body)
    console.log(`${all.length} servers answer the same`)
    const results = await measure(all, o)
    const data: Comparison = {
      schema: 1,
      fyrqo,
      date: new Date().toISOString().slice(0, 10),
      machine: {
        name: o.machine,
        processor: cpus()[0]?.model.trim() ?? 'unknown',
        system: `${process.platform}-${process.arch}`,
        cpus: availableParallelism(),
        serverCpus,
        memoryMiB: Math.round(totalmem() / 1024 / 1024),
      },
      tools: versions,
      settings: {
        rounds: o.rounds,
        seconds: o.seconds,
        warmUp: o.warmUp,
        connections: o.connections,
        upstreamConnections: o.connections * UPSTREAM_TIMES,
        upstreamDelayMs: UPSTREAM_DELAY_MS,
      },
      results,
    }
    const text = `${JSON.stringify(data, null, 2)}\n`
    parseComparison(text)
    const failed = results.filter((result) => summary(result).errors > 0)
    for (const { route, runtime, kind } of failed)
      console.error(`${route}, ${nameOf({ runtime, kind })}: some requests failed`)
    if (o.out && failed.length === 0) {
      writeFileSync(o.out, text)
      console.log(`${o.out} written: now run \`bun run gen\``)
    }
    if (failed.length > 0) process.exitCode = 1
  } finally {
    upstream.kill()
  }
}

if (import.meta.main) await main()
