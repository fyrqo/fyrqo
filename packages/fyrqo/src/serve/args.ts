import { checkOwnArgs, readEnv, reserveFor } from '#config'
import {
  ENV_HOST,
  ENV_JOBS,
  ENV_PORT,
  ENV_ROUTES_EXCLUDE,
  ENV_ROUTES_INCLUDE,
  ENV_TLS_CERT,
  ENV_TLS_KEY,
  ENV_WORKERS,
  JOBS_MODE,
  SERVER_HOST,
  SERVER_PORT,
  SERVER_WORKERS,
} from '#config/defaults'
import { listOf } from '#config/paths'
import type { TlsOptions } from '#spec'
import { type Address, addresses } from './listen.ts'
import type { ServeOptions } from './types.ts'
import { parseWorkers, type Workers } from './workers.ts'

/** Where jobs run in a server: next to HTTP, not at all, or alone. */
export type JobsMode = 'on' | 'off' | 'only'

const JOBS_MODES: readonly string[] = ['on', 'off', 'only']
const isJobsMode = (v: string): v is JobsMode => JOBS_MODES.includes(v)

/** The flags a built server was started with. */
export interface Args {
  port?: number
  host?: string
  include?: string
  exclude?: string
  workers?: Workers
  reserve?: number
  jobs?: JobsMode
}

const OPTIONS = ['--port', '--host', '--include', '--exclude', '--workers', '--usage', '--jobs']
const FLAGS = OPTIONS.join(', ').replace(/, (?=\S+$)/, ' and ')

/** A port as it is written in `name`, an option or a variable: a number in digits, as the Rust server reads it. */
function portOf(name: string, text: string): number {
  const port = /^\d+$/.test(text.trim()) ? Number(text) : Number.NaN
  if (port <= 65_535) return port
  throw new Error(`[fyrqo] invalid ${name} "${text}": a port is a whole number from 0 to 65535`)
}

/**
 * Command line flags a built server understands: `--port`, `--host`, `--workers`, `--jobs on|off|only`, and
 * `--include` / `--exclude` (comma-separated paths: they narrow the build's route lists; given twice, both count).
 * Any other stops it, since `--exlude /admin` would serve what it should leave out. What follows `--` is the app's.
 */
export function parseArgs(argv: readonly string[]): Args {
  checkOwnArgs(argv, OPTIONS)
  const out: Args = {}
  for (let i = 0; i < argv.length && argv[i] !== '--'; i++) {
    const [, name, inline] = /^(--?[a-z][^=]*)(?:=(.*))?$/is.exec(argv[i] ?? '') ?? []
    if (!name) continue
    const value = (): string => {
      const v = inline ?? argv[++i]
      if (!v || (inline === undefined && v.startsWith('--')))
        throw new Error(`[fyrqo] ${name} needs a value`)
      return v
    }
    const paths = (before: string | undefined): string => {
      const list = value()
      if (!listOf(list)) throw new Error(`[fyrqo] ${name} needs a value`)
      return before ? `${before},${list}` : list
    }
    if (name === '--port') out.port = portOf(name, value())
    else if (name === '--host') out.host = value()
    else if (name === '--include') out.include = paths(out.include)
    else if (name === '--exclude') out.exclude = paths(out.exclude)
    else if (name === '--mode')
      throw new Error(
        '[fyrqo] --mode is gone: --include <paths> or --exclude <paths> narrow the routes this server serves',
      )
    else if (name === '--usage') {
      const reserve = reserveFor(value())
      if (reserve === undefined) delete out.reserve
      else out.reserve = reserve
    } else if (name === '--workers') {
      const workers = parseWorkers(value())
      if (workers === undefined)
        throw new Error('[fyrqo] --workers must be auto or a whole number from 1')
      out.workers = workers
    } else if (name === '--jobs') {
      const mode = value()
      if (!isJobsMode(mode)) throw new Error('[fyrqo] --jobs must be on, off or only')
      out.jobs = mode
    } else
      throw new Error(
        `[fyrqo] unknown option ${name}: a server reads ${FLAGS}. What follows \`--\` is the app's own.`,
      )
  }
  return out
}

/** `--jobs`, then `FYRQO_JOBS`, then `server.jobs`, then `on`. A variable that is not a mode is said, and skipped. */
function jobsOf(flag: JobsMode | undefined, option: JobsMode | undefined): JobsMode {
  if (flag !== undefined) return flag
  const raw = readEnv(ENV_JOBS)
  if (raw && isJobsMode(raw)) return raw
  if (raw) console.warn(`[fyrqo] ${ENV_JOBS}="${raw}" is not on, off or only: ignored`)
  return option ?? JOBS_MODE
}

/** `--workers`, then `FYRQO_WORKERS`, then `server.workers`, then `'auto'`. A variable that is not a count is said, and skipped. */
function workersOf(flag: Workers | undefined, option: Workers | undefined): Workers {
  if (flag !== undefined) return flag
  const raw = readEnv(ENV_WORKERS)
  const fromEnv = raw ? parseWorkers(raw) : undefined
  if (raw && fromEnv === undefined)
    console.warn(`[fyrqo] ${ENV_WORKERS}="${raw}" is not auto or a whole number from 1: ignored`)
  return fromEnv ?? option ?? SERVER_WORKERS
}

/** Who set it to keep the pages off this server gets them served, so it must not go unsaid. */
const MODE_GONE = `[fyrqo] FYRQO_MODE is gone and does nothing: ${ENV_ROUTES_INCLUDE} or ${ENV_ROUTES_EXCLUDE} narrow the routes this server serves`

/** The options a host starts with: flags, environment variables, options and defaults applied. */
export type Deployed = Omit<ServeOptions, 'tls'> & {
  port: number
  host: string
  workers: Workers
  jobs: JobsMode
  /** Where to listen (`listen`, or `port` and `host`; `--port`/`--host` win), checked. */
  addresses: Address[]
  /** What the precedence of the addresses left out, said once at start. */
  notes: string[]
  /** `server.tls` in force (`true` is `{}`), with the deploy-time files. */
  tls?: TlsOptions
}

/**
 * `--port` / `PORT` and `--host` / `HOST`: the address given at deploy time, when one is. An empty variable is one
 * that is not set, and a `PORT` that is no port stops the start, as on the Rust server.
 */
export function deployAddress(args: Args): { port: number | undefined; host: string | undefined } {
  const port = readEnv(ENV_PORT)
  return {
    port: args.port ?? (port?.trim() ? portOf(ENV_PORT, port) : undefined),
    host: args.host ?? (readEnv(ENV_HOST) || undefined),
  }
}

/** Options with flags, then environment variables, then the given options, then defaults applied. */
export function withDeployArgs(options: ServeOptions, argv: readonly string[] = []): Deployed {
  const args = parseArgs(argv)
  const { port: deployPort, host: deployHost } = deployAddress(args)
  const { list, notes } = addresses({
    deployPort,
    deployHost,
    listen: options.listen,
    port: options.port,
    host: options.host,
    defaultPort: SERVER_PORT,
    defaultHost: SERVER_HOST,
  })
  const first = list.find((a) => a.kind === 'tcp')
  const port = deployPort ?? first?.port ?? options.port ?? SERVER_PORT
  const host = deployHost ?? first?.host ?? options.host ?? SERVER_HOST
  // The flags become the bindings the app reads, as the variables would be.
  const lists = {
    ...(args.include ? { [ENV_ROUTES_INCLUDE]: args.include } : {}),
    ...(args.exclude ? { [ENV_ROUTES_EXCLUDE]: args.exclude } : {}),
  }
  const env = Object.keys(lists).length ? { ...options.env, ...lists } : options.env
  const workers = workersOf(args.workers, options.workers)
  const jobs = jobsOf(args.jobs, options.jobs)
  const { tls: _given, ...rest } = options
  const tls = tlsOf(options)
  const ignored = tlsIgnored(options)
  if (ignored) notes.push(ignored)
  if (readEnv('FYRQO_MODE')) notes.push(MODE_GONE)
  return {
    ...rest,
    ...(args.reserve === undefined ? {} : { reserve: args.reserve }),
    port,
    host,
    workers,
    jobs,
    addresses: list,
    notes,
    ...(env ? { env } : {}),
    ...(tls ? { tls } : {}),
  }
}

/** `FYRQO_TLS_CERT` and `FYRQO_TLS_KEY`, both set (from the bindings or the process), or `undefined`. */
function deployTls(options: Pick<ServeOptions, 'env'>): { cert: string; key: string } | undefined {
  const read = (name: string): string | undefined => {
    const bound = options.env?.[name]
    return (typeof bound === 'string' && bound) || readEnv(name) || undefined
  }
  const cert = read(ENV_TLS_CERT)
  const key = read(ENV_TLS_KEY)
  return cert && key ? { cert, key } : undefined
}

/**
 * The TLS options in force, off unless asked for: `server.tls` (`true` is `{}`: a self-signed certificate), with
 * `FYRQO_TLS_CERT` and `FYRQO_TLS_KEY` (both) in place of its files. With `tls` unset, the two variables turn it on:
 * setting both is a choice made at deploy time. `tls: false` is plain HTTP whatever they say. The Rust server reads
 * them the same way.
 */
export function tlsOf(options: Pick<ServeOptions, 'tls' | 'env'>): TlsOptions | undefined {
  if (options.tls === false) return undefined
  const files = deployTls(options)
  const given = options.tls === true ? {} : options.tls
  return files ? { ...given, ...files } : given
}

/** What to say when the deploy-time certificate is set and `server.tls: false` keeps the server on plain HTTP. */
export function tlsIgnored(options: Pick<ServeOptions, 'tls' | 'env'>): string | undefined {
  return options.tls === false && deployTls(options)
    ? `[fyrqo] ${ENV_TLS_CERT} and ${ENV_TLS_KEY} are ignored: server.tls is false, so the server speaks plain HTTP`
    : undefined
}
