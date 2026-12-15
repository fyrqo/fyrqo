import { PORT_ATTEMPTS } from '#config/defaults'

export interface ListenOptions {
  /** Fail instead of trying the next port when `port` is taken. */
  strict?: boolean
  /** How many ports to try. Default `PORT_ATTEMPTS` (the `portAttempts` option). */
  attempts?: number
}

const inUse = (e: unknown): boolean =>
  (e as { code?: string })?.code === 'EADDRINUSE' ||
  /in use/i.test(String((e as Error)?.message ?? e))

/**
 * Calls `serve(port)` on `port`, then on the following ports while they are taken.
 * Returns the server and the port it got; `moved` is true when that is not the one asked for.
 */
export function listen<T>(
  serve: (port: number) => T,
  port: number,
  options: ListenOptions = {},
): { server: T; port: number; moved: boolean } {
  const attempts = options.strict ? 1 : (options.attempts ?? PORT_ATTEMPTS)
  let last: unknown
  for (let i = 0; i < attempts; i++) {
    try {
      return { server: serve(port + i), port: port + i, moved: i > 0 }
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
  const attempts = options.strict ? 1 : (options.attempts ?? PORT_ATTEMPTS)
  let last: unknown
  for (let i = 0; i < attempts; i++) {
    try {
      return { server: await serve(port + i), port: port + i, moved: i > 0 }
    } catch (e) {
      if (!inUse(e)) throw e
      last = e
    }
  }
  throw allTaken(port, attempts, options, last)
}

function allTaken(port: number, attempts: number, options: ListenOptions, last: unknown): Error {
  return new Error(
    options.strict
      ? `Port ${port} is in use. Pick another with --port, or drop --strict-port to use the next free one.`
      : `Ports ${port}–${port + attempts - 1} are all in use. Pick another with --port.`,
    { cause: last },
  )
}

/** The line printed when the preferred port was taken. */
export function movedNote(wanted: number, got: number): string {
  return `  \x1b[33mport ${wanted} is in use, using ${got}\x1b[0m`
}
