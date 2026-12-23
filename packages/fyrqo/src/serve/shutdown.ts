import { isatty } from 'node:tty'
import {
  SHUTDOWN_AGAIN,
  SHUTDOWN_RESERVE,
  SHUTDOWN_SIGNALS,
  SHUTDOWN_TIMEOUT,
} from '#config/defaults'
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

/** Each server's stop, once it has begun. */
const stops = new WeakMap<FyrqoServer, Promise<void>>()

/**
 * Drains then closes. `closeListener` stops new connections and resolves once the host has
 * finished writing every open response; together with the server's own `idle()` (in-flight
 * requests, `waitUntil` tasks and jobs) that is a clean stop. `onStop` (RFC 0031 §5) runs once the
 * server is idle, before the connections still open (keep-alive, WebSocket, a stream) are closed. What
 * works for too long leaves it `SHUTDOWN_RESERVE` of `timeout`, past which `closeAll` drops the rest. A
 * server stops once: asked again (a signal, then the end of the command that started it), it is the same stop.
 */
export function drainAndClose(
  server: FyrqoServer,
  timeout: number,
  closeListener: () => Promise<void>,
  closeAll: () => void | Promise<void>,
): Promise<void> {
  const begun = stops.get(server) ?? drained(server, timeout, closeListener, closeAll)
  stops.set(server, begun)
  return begun
}

async function drained(
  server: FyrqoServer,
  timeout: number,
  closeListener: () => Promise<void>,
  closeAll: () => void | Promise<void>,
): Promise<void> {
  const deadline = Date.now() + timeout
  const left = (): number => Math.max(0, deadline - Date.now())
  const grace = timeout - Math.min(SHUTDOWN_RESERVE, timeout / 2)
  server.drain(grace)
  const closed = closeListener()
  // A rejection waits for the end, as it did in the one race over both.
  closed.catch(() => {})
  await within(server.idle(), grace)
  await server.stop(left())
  if (!(await within(closed, left()))) await closeAll()
}

/** Whether `work` settled within `ms` milliseconds; a rejection is thrown. */
export async function within(work: Promise<unknown>, ms: number): Promise<boolean> {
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

/** What the supervisor of several workers sends one to stop it (`hosts/cluster.ts`). */
export const STOP_WORKER = 'fyrqo:stop'

/** Whether somebody sits at this process's terminal: any of its standard streams is one. */
const atTerminal = (): boolean => [0, 1, 2].some((fd) => isatty(fd))

/**
 * Stops the server gracefully on a signal, or when the supervisor of several workers asks, then exits. A signal that
 * comes again changes nothing: a service manager sends it to every process of the group, and the supervisor asks its
 * workers as well. Only a second Ctrl+C at a terminal ends the process at once, `end` first.
 *
 * Returns what a stop calls as it begins. The handlers stay until it has ended: without them a signal that comes
 * meanwhile would end the process, with requests in flight.
 */
export function onSignals(
  options: ServeOptions,
  stop: () => Promise<void>,
  end?: () => void,
): () => void {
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
  const exit = (code: number): void => {
    if (deno) deno.exit(code)
    else proc?.exit(code)
  }
  let stopping = false
  const begin = (): void => {
    if (stopping) return
    stopping = true
    void stop().finally(() => exit(0))
  }
  /** When Ctrl+C was first pressed. */
  let pressed: number | undefined
  const interrupt = (): void => {
    const now = performance.now()
    pressed ??= now
    if (now - pressed > SHUTDOWN_AGAIN && atTerminal()) {
      end?.()
      exit(130)
    }
    begin()
  }
  const handlers = signals.map((s) => [s, s === 'SIGINT' ? interrupt : begin] as const)
  for (const [s, handler] of handlers) {
    if (deno?.addSignalListener) deno.addSignalListener(s, handler)
    else proc?.on(s, handler)
  }
  const asked = (message: unknown): void => {
    if (message === STOP_WORKER) begin()
  }
  // Only a process started with a channel to its parent has `send`.
  if (proc?.send) proc.on('message', asked)
  const remove = (): void => {
    for (const [s, handler] of handlers) {
      if (deno?.removeSignalListener) deno.removeSignalListener(s, handler)
      else proc?.off(s, handler)
    }
    proc?.off('message', asked)
  }
  // `stop()` again is the stop that has just begun: a microtask later, so that it is known.
  return () => void Promise.resolve().then(stop).then(remove, remove)
}

export const shutdownTimeout = (options: ServeOptions): number =>
  options.shutdown?.timeout ?? SHUTDOWN_TIMEOUT
