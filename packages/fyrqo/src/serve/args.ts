import { readEnv } from '@fyrqo/config'
import { ENV_HOST, ENV_MODE, ENV_PORT, SERVER_HOST, SERVER_PORT } from '@fyrqo/config/defaults'
import type { ServeOptions } from './types.ts'

/** Command line flags a built server understands: `--port`, `--host`, `--mode`. */
export function parseArgs(argv: readonly string[]): {
  port?: number
  host?: string
  mode?: 'app' | 'api'
} {
  const out: { port?: number; host?: string; mode?: 'app' | 'api' } = {}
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
    else if (name === '--mode') {
      const mode = value()
      if (mode !== 'app' && mode !== 'api')
        throw new Error(`[fyrqo] --mode must be app or api, got "${mode}"`)
      out.mode = mode
    }
  }
  return out
}

/** Options with flags, then environment variables, then the given options, then defaults applied. */
export function withDeployArgs(
  options: ServeOptions,
  argv: readonly string[] = [],
): ServeOptions & { port: number; host: string } {
  const args = parseArgs(argv)
  const envPort = readEnv(ENV_PORT)
  const port = args.port ?? (envPort ? Number(envPort) : undefined) ?? options.port ?? SERVER_PORT
  const host = args.host ?? readEnv(ENV_HOST) ?? options.host ?? SERVER_HOST
  const env = args.mode ? { ...options.env, [ENV_MODE]: args.mode } : options.env
  return { ...options, port, host, ...(env ? { env } : {}) }
}
