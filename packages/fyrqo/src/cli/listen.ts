import { PORT_ATTEMPTS } from '#config/defaults'
import { colour } from './colour.ts'

export interface ListenOptions {
  /** Fail instead of trying the next port when `port` is taken. */
  strict?: boolean
  /** How many ports to try. Default `PORT_ATTEMPTS` (the `portAttempts` option). */
  attempts?: number
}

const inUse = (e: unknown): boolean =>
  (e as { code?: string })?.code === 'EADDRINUSE' ||
  /in use/i.test(String((e as Error)?.message ?? e))

/** Bound the search to real TCP ports. Above 65535 continue below the preferred port. */
export function portAttempts(port: number, options: ListenOptions): number {
  const count = options.strict ? 1 : (options.attempts ?? PORT_ATTEMPTS)
  if (!Number.isInteger(count) || count < 1 || count > 65535)
    throw new Error('portAttempts must be an integer from 1 through 65535.')
  return port === 0 ? 1 : count
}

/** Pick an adjacent TCP port without turning an ephemeral bind into a privileged port. */
export function candidate(port: number, offset: number): number {
  if (port === 0) return 0
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error('Invalid port. Choose 0 through 65535.')
  return port + offset <= 65535 ? port + offset : 65535 - offset
}

/**
 * Calls `serve(port)` on `port`, then on the following ports while they are taken.
 * Returns the server and the port it got; `moved` is true when that is not the one asked for.
 */
export function listen<T>(
  serve: (port: number) => T,
  port: number,
  options: ListenOptions = {},
): { server: T; port: number; moved: boolean } {
  const attempts = portAttempts(port, options)
  let last: unknown
  for (let i = 0; i < attempts; i++) {
    const next = candidate(port, i)
    try {
      return { server: serve(next), port: next, moved: i > 0 }
    } catch (e) {
      if (!inUse(e)) throw e
      last = e
    }
  }
  throw allTaken(port, attempts, options, last)
}

/** `listen` for a server that starts asynchronously (one that may make its TLS certificate first). */
export async function listenAsync<T>(
  serve: (port: number) => Promise<T>,
  port: number,
  options: ListenOptions = {},
): Promise<{ server: T; port: number; moved: boolean }> {
  const attempts = portAttempts(port, options)
  let last: unknown
  for (let i = 0; i < attempts; i++) {
    const next = candidate(port, i)
    try {
      return { server: await serve(next), port: next, moved: i > 0 }
    } catch (e) {
      if (!inUse(e)) throw e
      last = e
    }
  }
  throw allTaken(port, attempts, options, last)
}

function allTaken(port: number, attempts: number, options: ListenOptions, last: unknown): Error {
  const end = port + attempts - 1
  const low = end > 65535 ? 65536 - attempts : port
  return new Error(
    options.strict
      ? `Port ${port} is in use. Pick another with --port, or drop --strict-port to use the next free one.`
      : `Ports ${low}–${Math.min(65535, end)} are all in use. Pick another with --port.`,
    { cause: last },
  )
}

/** The line printed when the preferred port was taken. */
export function movedNote(wanted: number, got: number): string {
  return `  ${colour('yellow', `port ${wanted} is in use, using ${got}`)}`
}
