import { readEnv } from '#config'
import {
  ENV_HOST,
  ENV_PORT,
  ENV_ROUTES_EXCLUDE,
  ENV_ROUTES_INCLUDE,
  ENV_TLS_CERT,
  ENV_TLS_KEY,
  ENV_WORKERS,
  SERVER_HOST,
  SERVER_PORT,
  SERVER_WORKERS,
} from '#config/defaults'
import type { ServeOptions } from './types.ts'
import { parseWorkers, type Workers } from './workers.ts'

/**
 * Command line flags a built server understands: `--port`, `--host`, `--workers`, and `--include` / `--exclude`
 * (comma-separated paths: they narrow the build's route lists).
 */
export function parseArgs(argv: readonly string[]): {
  port?: number
  host?: string
  include?: string
  exclude?: string
  workers?: Workers
} {
  const out: {
    port?: number
    host?: string
    include?: string
    exclude?: string
    workers?: Workers
  } = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string
    const [name, inline] =
      arg.startsWith('--') && arg.includes('=') ? arg.split('=', 2) : [arg, undefined]
    const value = (): string => {
      const v = inline ?? argv[++i]
      if (v === undefined) throw new Error(`[fyrqo] ${name} needs a value`)
      return v
    }
    if (name === '--port') {
      const port = Number(value())
      if (!Number.isInteger(port) || port < 0 || port > 65_535)
        throw new Error(`[fyrqo] invalid --port`)
      out.port = port
    } else if (name === '--host') out.host = value()
    else if (name === '--include') out.include = value()
    else if (name === '--exclude') out.exclude = value()
    else if (name === '--mode')
      throw new Error(
        '[fyrqo] --mode is gone: --include <paths> or --exclude <paths> narrow the routes this server serves',
      )
    else if (name === '--workers') {
      const workers = parseWorkers(value())
      if (workers === undefined)
        throw new Error('[fyrqo] --workers must be auto or a whole number from 1')
      out.workers = workers
    }
  }
  return out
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

/** Options with flags, then environment variables, then the given options, then defaults applied. */
export function withDeployArgs(
  options: ServeOptions,
  argv: readonly string[] = [],
): ServeOptions & { port: number; host: string; workers: Workers } {
  const args = parseArgs(argv)
  const envPort = readEnv(ENV_PORT)
  const port = args.port ?? (envPort ? Number(envPort) : undefined) ?? options.port ?? SERVER_PORT
  const host = args.host ?? readEnv(ENV_HOST) ?? options.host ?? SERVER_HOST
  // The flags become the bindings the app reads, as the variables would be.
  const lists = {
    ...(args.include ? { [ENV_ROUTES_INCLUDE]: args.include } : {}),
    ...(args.exclude ? { [ENV_ROUTES_EXCLUDE]: args.exclude } : {}),
  }
  const env = Object.keys(lists).length ? { ...options.env, ...lists } : options.env
  const workers = workersOf(args.workers, options.workers)
  const tls = tlsOf(options)
  return { ...options, port, host, workers, ...(env ? { env } : {}), ...(tls ? { tls } : {}) }
}

/**
 * The TLS options in force: `server.tls`, with `FYRQO_TLS_CERT` and `FYRQO_TLS_KEY` (both, from the bindings or the
 * process) in place of its files. The Rust server reads them the same way.
 */
export function tlsOf(options: ServeOptions): ServeOptions['tls'] {
  const read = (name: string): string | undefined => {
    const bound = options.env?.[name]
    return (typeof bound === 'string' && bound) || readEnv(name) || undefined
  }
  const cert = read(ENV_TLS_CERT)
  const key = read(ENV_TLS_KEY)
  return cert && key ? { ...options.tls, cert, key } : options.tls
}
