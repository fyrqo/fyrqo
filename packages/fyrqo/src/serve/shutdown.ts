import { SHUTDOWN_SIGNALS, SHUTDOWN_TIMEOUT } from '#config/defaults'
import type { FyrqoServer } from './server.ts'
import type { ServeOptions } from './types.ts'

/** A running server, on any host. */
export interface Running {
  /** `http://host:port/`: the first TCP address. */
  url: URL
  port: number
  /** Every address it listens on, with the port each got (`[::]:3000`, `unix:/run/app.sock`). */
  addresses?: string[]
  /** The admin listener (`server.admin`), when there is one. */
  admin?: URL
  /** Graceful stop: stop accepting, let in-flight requests and `waitUntil` tasks finish (up to the timeout), then close. */
  stop(): Promise<void>
}

/**
 * Drains then closes. `closeListener` stops new connections and resolves once the host has
 * finished writing every open response; together with the server's own `idle()` (in-flight
 * requests, `waitUntil` tasks and jobs) that is a clean stop. `onStop` (RFC 0031 §5) runs once the
 * server is idle, before the connections still open (keep-alive, WebSocket, a stream) are closed, with
 * what is left of `timeout`. Past `timeout`, `closeAll` drops the rest.
 */
export async function drainAndClose(
  server: FyrqoServer,
  timeout: number,
  closeListener: () => Promise<void>,
  closeAll: () => void | Promise<void>,
): Promise<void> {
  const deadline = Date.now() + timeout
  const left = (): number => Math.max(0, deadline - Date.now())
  server.drain()
  const closed = closeListener()
  // A rejection waits for the end, as it did in the one race over both.
  closed.catch(() => {})
  await within(server.idle(), left())
  await server.stop(left())
  if (!(await within(closed, left()))) await closeAll()
}

/** Whether `work` settled within `ms` milliseconds; a rejection is thrown. */
async function within(work: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work.then(() => true),
      new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), ms)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * `onStart` (RFC 0031 §5), once every listener is open (the listen addresses and the admin port): a request that
 * comes meanwhile waits for it, and readiness says `starting`. A throw closes the listeners and fails the start.
 */
export async function startOrClose(
  server: FyrqoServer,
  close: () => void | Promise<void>,
): Promise<void> {
  try {
    await server.start()
  } catch (e) {
    server.drain()
    await close()
    throw e
  }
}

/** Installs signal handlers that stop the server gracefully, then exit. Returns a remover. */
export function onSignals(options: ServeOptions, stop: () => Promise<void>): () => void {
  const signals =
    options.shutdown?.signals === false ? [] : (options.shutdown?.signals ?? SHUTDOWN_SIGNALS)
  const proc = (globalThis as { process?: NodeJS.Process }).process
  const deno = (
    globalThis as {
      Deno?: {
        addSignalListener?(s: string, f: () => void): void
        removeSignalListener?(s: string, f: () => void): void
        exit(code: number): never
      }
    }
  ).Deno
  let stopping = false
  const handler = (): void => {
    if (stopping) return
    stopping = true
    void stop().finally(() => (deno ? deno.exit(0) : proc?.exit(0)))
  }
  for (const s of signals) {
    if (deno?.addSignalListener) deno.addSignalListener(s, handler)
    else proc?.once(s, handler)
  }
  return () => {
    for (const s of signals) {
      if (deno?.removeSignalListener) deno.removeSignalListener(s, handler)
      else proc?.off(s, handler)
    }
  }
}

export const shutdownTimeout = (options: ServeOptions): number =>
  options.shutdown?.timeout ?? SHUTDOWN_TIMEOUT
