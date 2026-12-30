/**
 * A server in Duoryn, with the app's JavaScript beside it (RFC 0046). This process starts both and looks after them: the
 * compiled program has the public port and answers its own routes, and one Bun process or several answer the others, each
 * on a socket in a folder that only this user can open. What stops in the JavaScript stops no route of the program.
 */
import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import cluster from 'node:cluster'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { availableParallelism, tmpdir, totalmem } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import {
  CAPACITY_INTERVAL,
  CAPACITY_NEAR,
  CAPACITY_RETRY_AFTER,
  ENV_HOST,
  ENV_PORT,
  ENV_ROUTES_EXCLUDE,
  ENV_ROUTES_INCLUDE,
  METRICS_BUCKETS,
  SERVER_QUEUE_TIME,
  SERVER_RESERVE,
} from '#config/defaults'
import {
  DUORYN_ALL_BEHIND,
  DUORYN_BEGUN,
  DUORYN_BEHIND,
  DUORYN_BEHIND_COUNT,
  DUORYN_COPIES,
  DUORYN_FILE_TABLE,
  DUORYN_FILES,
  DUORYN_FILES_KEPT_ENV,
  DUORYN_FILES_PART,
  DUORYN_GATE,
  DUORYN_GATE_INTERVAL,
  DUORYN_LISTENS,
  DUORYN_LOG,
  DUORYN_METRICS,
  DUORYN_MOST_WORKERS,
  DUORYN_OWN_SOCKET,
  DUORYN_SLOW,
  DUORYN_SOCKET_ENV,
  DUORYN_TRACES,
  DUORYN_WAITING_BYTES,
  DUORYN_WAITING_ENV,
  DUORYN_WAITING_LEAST,
  DUORYN_WAITING_MOST,
  DUORYN_WAITING_PART,
  DUORYN_WAITING_PROCESSES,
  DUORYN_WORKERS_ENV,
  DUORYN_WORKERS_LEAST,
  DUORYN_ZONE,
} from '#config/defaults-duoryn'
import { type Deployed, withDeployArgs } from '../args.ts'
import { fileTable } from '../duoryn-files.ts'
import { feature, internalPaths, profileOf, stageOf } from '../features.ts'
import { type Address, addressText } from '../listen.ts'
import { redactNames, writeBytes } from '../log.ts'
import { type Running, shutdownTimeout } from '../shutdown.ts'
import type { AppLike, CompressionOptions, ServeOptions } from '../types.ts'
import { restartDelay } from '../workers.ts'
import { availableCpu, availableMemory, availableProcesses } from './allowance.ts'
import { serveBun, serveOn } from './bun.ts'
import { asideSocket, type InFront, plan, supervise } from './cluster.ts'
import { frontCounts } from './duoryn-counts.ts'
import { tellGiven } from './duoryn-given.ts'
import { clearShelf, duorynShelf } from './duoryn-shelf.ts'
import { frontTelemetry } from './duoryn-traces.ts'
import { keepFiles } from './kept-files.ts'

/** The one address of the program. It throws for what a server in Duoryn can't do yet. */
function publicAddress(opts: Deployed): Address {
  const not = (what: string, instead: string): Error =>
    new Error(`[fyrqo] A server in Duoryn has no ${what} yet: ${instead}.`)
  const proxy = 'let a proxy in front do it, or build with `--runtime ts`'
  if (opts.tls) throw not('`server.tls`', proxy)
  if (opts.proxyProtocol) throw not('`server.proxyProtocol`', proxy)
  const [address, second] = opts.addresses
  if (!address || second) throw not('second address', 'give it one in `server.listen`')
  if (address.kind === 'unix') return address
  const host = address.host === 'localhost' ? '127.0.0.1' : address.host
  if (host.includes(':'))
    throw not('IPv6 address', `use \`0.0.0.0\` or an IPv4 address for ${host}`)
  return { ...address, host }
}

/**
 * Whether this start serves only some routes (`--include`, `--exclude`). The program has all of the build, so it leaves
 * the choice to the JavaScript.
 */
const listed = ({ env }: Deployed): boolean =>
  [ENV_ROUTES_INCLUDE, ENV_ROUTES_EXCLUDE].some((name) => env?.[name] || process.env[name])

/** What the program keeps new requests waiting by. The paths that are always answered follow in lines of their own. */
export function frontGate(opts: ServeOptions): Record<string, string> {
  const { reserve = SERVER_RESERVE, queue = 0 } = opts
  const { healthPath, readyPath, metricsPath, profilePath } = internalPaths(opts, stageOf())
  const lines = [
    Math.max(1, Math.round((1 - reserve) * 1000)),
    opts.queueTime ?? SERVER_QUEUE_TIME,
    queue,
    opts.retryAfter ?? CAPACITY_RETRY_AFTER,
    ...[healthPath, readyPath, metricsPath, profilePath].filter((path) => path !== null),
  ]
  // Near the limit is where it matters how soon it looks again, and one look costs a program next to nothing.
  const interval = (opts.reserveInterval ?? CAPACITY_INTERVAL) / CAPACITY_NEAR
  return {
    [DUORYN_GATE]: reserve > 0 ? lines.join('\n') : '',
    [DUORYN_GATE_INTERVAL]: String(Math.max(1, Math.round(interval))),
  }
}

/** What the program is told of `server.logs`: the format, and the names of parameters that it hides. "": there is no log. */
export function frontLog(opts: ServeOptions): string {
  const on = feature<{ format?: 'json' | 'text'; redact?: string[] }>(opts.logs, stageOf())
  if (!on && !frontSlow(opts)) return ''
  return [on ? (on.format ?? 'json') : '', ...redactNames(on?.redact)].join('\n')
}

/**
 * What it is told of `server.metrics`: whether it counts, whether somebody reads that at any time, the path where a scraper
 * asks, and the bounds of the histogram in nanoseconds. "": it counts nothing.
 */
export function frontMetrics(opts: ServeOptions): string {
  const stage = stageOf()
  const on = feature<{ buckets?: readonly number[] }>(opts.metrics, stage)
  const sent = feature(opts.telemetry, stage)
  if (!on && !sent) return ''
  const path = opts.admin === undefined ? internalPaths(opts, stage).metricsPath : null
  const bounds = (on?.buckets ?? METRICS_BUCKETS).map((bound) => Math.round(bound * 1e9))
  return ['1', sent || (on && !path) ? '1' : '', path ?? '', ...bounds].join('\n')
}

/** The time zone of the machine for the local dates of the program. A name of UTC is `UTC`, for which it needs no file. */
export const zoneOf = (name: string): string =>
  /^(Etc\/)?(UTC|UCT|GMT|Universal|Zulu|Greenwich)$/.test(name) ? 'UTC' : name

/** `profile.slow` in nanoseconds, 0 where this stage has none. */
export const frontSlow = (opts: ServeOptions): number =>
  Math.round((profileOf(opts.profile, stageOf(), undefined)?.slow ?? 0) * 1e6)

/**
 * What starts the program so that it ends when this process is killed: nobody would start it again or stop it, and it
 * would keep the port. Not every system has a `setpriv` that can do that.
 */
function endsWithThis(): string[] {
  const setpriv = tool('setpriv')
  if (!setpriv) return []
  const ends = [setpriv, '--pdeathsig', 'TERM']
  return spawnSync(setpriv, [...ends.slice(1), setpriv, '--version']).status === 0 ? ends : []
}

/** A program that most systems have. */
const tool = (name: string): string | undefined =>
  ['/usr/bin', '/bin'].map((dir) => join(dir, name)).find((file) => existsSync(file))

/** How many requests the program computes at once on `cores`, where the config does not say it. */
export const frontWorkers = (cores: number): number =>
  Math.min(DUORYN_MOST_WORKERS, Math.max(DUORYN_WORKERS_LEAST, Math.ceil(cores)))

/** How many requests may wait in it at once with so much memory and so many processes, where the config does not say it. */
export const frontWaiting = (memory: number, processes: number): number =>
  Math.max(
    DUORYN_WAITING_LEAST,
    Math.floor(
      Math.min(
        DUORYN_WAITING_MOST,
        memory / DUORYN_WAITING_PART / DUORYN_WAITING_BYTES,
        processes / DUORYN_WAITING_PROCESSES,
      ),
    ),
  )

/** The program with the public port. */
class Program implements InFront {
  private child: ChildProcess | undefined
  private stopping = false
  private later: ReturnType<typeof setTimeout> | undefined
  /** The folder of the sockets: `mkdtemp` makes it for this user alone. */
  private readonly folder = mkdtempSync(join(tmpdir(), 'fyrqo-'))
  private readonly cleaned = keepFiles(this.folder)

  private readonly telemetry: ReturnType<typeof frontTelemetry>
  private address: Address

  /** Without an `address` it has a socket in its folder. */
  constructor(
    private readonly file: string,
    private readonly count: number,
    address: Address | undefined,
    private readonly opts: Deployed,
    /** Those whose pages have a file beside that of the source. */
    private readonly languages: readonly string[],
    private readonly variables: Readonly<Record<string, string | undefined>> = process.env,
  ) {
    this.address = address ?? { kind: 'unix', path: join(this.folder, DUORYN_OWN_SOCKET) }
    this.telemetry = frontTelemetry(opts, this.folder)
  }

  env(place: number): Record<string, string> {
    return { [DUORYN_SOCKET_ENV]: join(this.folder, String(place)) }
  }

  /** Where it answers, when that is a socket. */
  get socket(): string {
    return this.address.kind === 'unix' ? this.address.path : ''
  }

  /** What the worker let the program give out goes with it: nobody else would take it back. */
  lost(): void {
    clearShelf(this.folder)
  }

  /** Says that `init` of the app has run. */
  begun(): void {
    writeFileSync(join(this.folder, DUORYN_BEGUN), '')
  }

  /** Tells it which files of the app it can send. */
  async list(): Promise<void> {
    const { static: files } = this.opts
    if (files?.dir && existsSync(files.dir))
      writeFileSync(join(this.folder, DUORYN_FILE_TABLE), await fileTable(files, this.languages))
  }

  /** Starts it and gives its port, 0 for a socket. */
  start(): Promise<number> {
    const { address } = this
    const tcp = address.kind === 'tcp'
    const [command, ...args] = [...endsWithThis(), this.file]
    const child = spawn(command, args, {
      env: {
        ...this.variables,
        [ENV_PORT]: tcp ? String(address.port) : '0',
        [ENV_HOST]: tcp ? address.host : addressText(address),
        [DUORYN_BEHIND]: this.folder,
        [DUORYN_BEHIND_COUNT]: String(this.count),
        [DUORYN_WORKERS_ENV]: String(frontWorkers(availableCpu(availableParallelism()))),
        [DUORYN_WAITING_ENV]: String(
          frontWaiting(availableMemory(totalmem()), availableProcesses()),
        ),
        [DUORYN_ALL_BEHIND]: listed(this.opts) ? '1' : '',
        [DUORYN_FILES]: this.opts.static?.dir ?? '',
        [DUORYN_FILES_KEPT_ENV]: String(
          Math.floor(availableMemory(totalmem()) / DUORYN_FILES_PART),
        ),
        ...frontGate(this.opts),
        [DUORYN_LOG]: frontLog(this.opts),
        [DUORYN_METRICS]: frontMetrics(this.opts),
        [DUORYN_ZONE]: zoneOf(new Intl.DateTimeFormat().resolvedOptions().timeZone),
        [DUORYN_SLOW]: String(frontSlow(this.opts)),
        [DUORYN_TRACES]: this.telemetry?.told ?? '',
      },
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    this.child = child
    return new Promise((resolve, reject) => {
      let up = false
      let said = ''
      const lines = this.telemetry?.lines()
      const write = (data: Buffer): void => (lines ? lines.write(data) : writeBytes(data, 'stdout'))
      child.stdout.once('end', () => lines?.end())
      child.stdout.on('data', (data: Buffer) => {
        if (up) return write(data)
        said += data
        const end = said.indexOf('\n')
        if (end < 0 || !said.startsWith(DUORYN_LISTENS)) return
        up = true
        const port = Number(said.slice(DUORYN_LISTENS.length, end))
        // One that starts again has the port of the one before.
        if (tcp) this.address = { ...address, port }
        if (end + 1 < said.length) write(Buffer.from(said.slice(end + 1)))
        resolve(port)
      })
      const ended = (how: string): void => {
        if (this.child !== child) return
        this.child = undefined
        if (up && !this.stopping) this.again(how)
        if (!up)
          reject(new Error(`[fyrqo] The server in Duoryn stopped (${how}) before it listened`))
      }
      child.once('error', (error) => ended(error.message))
      child.once('exit', (code, signal) => ended(String(signal ?? code)))
    })
  }

  private again(how: string): void {
    console.error(`[fyrqo] the server in Duoryn stopped (${how}): starting another`)
    this.later = setTimeout(() => {
      this.start().catch((error: unknown) => {
        if (!this.stopping) this.again(error instanceof Error ? error.message : String(error))
      })
    }, restartDelay(this.opts))
  }

  async stop(): Promise<void> {
    const deadline = performance.now() + shutdownTimeout(this.opts)
    await this.ended()
    await this.telemetry?.stop(Math.max(0, deadline - performance.now()))
  }

  private ended(): Promise<void> {
    this.stopping = true
    clearTimeout(this.later)
    const { child } = this
    if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve()
    return new Promise((resolve) => {
      const late = setTimeout(() => child.kill('SIGKILL'), shutdownTimeout(this.opts))
      // Its last lines come after its end.
      child.once('close', () => {
        clearTimeout(late)
        resolve()
      })
      child.kill('SIGTERM')
    })
  }

  kill(): void {
    this.child?.kill('SIGKILL')
  }

  done = (): void => {
    this.cleaned()
    rmSync(this.folder, { recursive: true, force: true })
  }
}

/** Once `init` of the app has run, the program may answer too: `mark` is there then. */
function tellBegun(app: AppLike, mark: string): void {
  const { init } = app
  if (!init) return
  app.init = async (env) => {
    await init(env)
    writeFileSync(mark, '')
  }
}

/** Runs the compiled server `file` with `app` beside it. */
export async function serveDuoryn(
  app: AppLike,
  options: ServeOptions,
  argv: readonly string[],
  file: string,
  languages: readonly string[] = [],
  /** The program answers every route, so one process has room for what is left: the pages of errors. */
  whole = false,
): Promise<Running> {
  const deployed = withDeployArgs(options, argv)
  const isSpare = whole && deployed.workers === 'auto' && !listed(deployed)
  const opts = isSpare ? { ...deployed, workers: 1 } : deployed
  const path = process.env[DUORYN_SOCKET_ENV]
  if (cluster.isWorker && path) {
    const folder = dirname(path)
    tellBegun(app, join(folder, DUORYN_BEGUN))
    // One beside the workers starts late: the program has these values by then, and keeps them.
    const isAside = asideSocket() !== undefined
    if (!isAside) tellGiven(folder)
    app.shelf?.(duorynShelf(folder))
    const { compress } = opts
    const copies = join(folder, DUORYN_COPIES)
    const packs = compress && {
      compress: (settings: CompressionOptions) => compress(settings, copies),
    }
    const addresses: Address[] = isAside ? [] : [{ kind: 'unix', path }]
    return serveOn(app, { ...opts, ...packs, addresses }, () => frontCounts(folder))
  }
  if (opts.jobs === 'only') return serveBun(app, options, argv)
  const address = publicAddress(opts)
  if (listed(opts))
    console.warn(
      '[fyrqo] The JavaScript answers all routes, as this start has a list of those to serve: with `backend.routes` in the config the build leaves the others out, and Duoryn answers its own.',
    )
  // Each process has a socket of its own, so any number of them can share the work, whatever the port is.
  const { count } = plan({ ...opts, addresses: [], port: 1 }, null)
  const program = new Program(file, count, address, opts, languages)
  const { running, ready } = supervise(count, opts, program)
  try {
    await program.list()
    await ready
    const port = await program.start()
    const url = new URL(running.url)
    url.port = String(port)
    return { ...running, url, port }
  } catch (error) {
    await running.stop()
    throw error
  }
}

/** A server in Duoryn whose JavaScript is in this process: that of `fyrqo dev`. */
export interface BesideThis {
  /** The socket where it answers. */
  readonly socket: string
  stop(): Promise<void>
}

/**
 * Runs the compiled server `file` for this process, where `app` answers what it leaves to JavaScript. The app has begun.
 * Nothing waits for a free processor: a machine that somebody works at is not a server. `variables`: its environment.
 */
export async function serveBesideThis(
  app: AppLike,
  options: Pick<ServeOptions, 'limits'>,
  file: string,
  variables: Readonly<Record<string, string | undefined>>,
): Promise<BesideThis> {
  const opts = withDeployArgs({ ...options, reserve: 0, shutdown: { signals: false } }, [])
  const program = new Program(file, 1, undefined, opts, [], variables)
  const path = program.env(0)[DUORYN_SOCKET_ENV] ?? ''
  let behind: Running | undefined
  const stop = async (): Promise<void> => {
    await program.stop()
    await behind?.stop()
    program.done()
  }
  try {
    behind = await serveOn(app, { ...opts, addresses: [{ kind: 'unix', path }] }, () => ({}))
    program.begun()
    await program.start()
  } catch (error) {
    await stop()
    throw error
  }
  return { socket: program.socket, stop }
}
