import { isatty } from 'node:tty'
import {
  SHUTDOWN_AGAIN,
  SHUTDOWN_LOOK,
  SHUTDOWN_RESERVE,
  SHUTDOWN_SIGNALS,
  SHUTDOWN_TIMEOUT,
} from '#config/defaults'
import { hearFailures } from './failures.ts'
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

/** Whether an answer may never end, so that nothing waits for its end. */
export const isEventStream = (response: Response): boolean =>
  response.headers.get('content-type')?.startsWith('text/event-stream') ?? false

/** The requests of a host that work, and their answers that still go out. */
export class Answers {
  count = 0
  /** A request has come. Gives back what to call at the end of its answer; a second call does nothing. */
  begin(): () => void {
    this.count++
    let open = true
    return () => {
      if (open) this.count--
      open = false
    }
  }
}

/** Each server's stop, once it has begun. */
const stops = new WeakMap<FyrqoServer, Promise<void>>()

/**
 * Drains then closes. `closeListener` stops new connections and resolves once the host has
 * finished writing every open response; together with the server's own `idle()` (in-flight
 * requests, `waitUntil` tasks and jobs) that is a clean stop. `onStop` (RFC 0031 §5) runs once the
 * server is idle and `sending` is 0: the answers that still go out, without the event streams. The
 * connections still open (keep-alive, WebSocket, an event stream) are closed after it. What
 * works for too long leaves it `SHUTDOWN_RESERVE` of `timeout`, past which `closeAll` drops the rest. A
 * server stops once: asked again (a signal, then the end of the command that started it), it is the same stop.
 */
export function drainAndClose(
  server: FyrqoServer,
  timeout: number,
  closeListener: () => Promise<void>,
  closeAll: () => void | Promise<void>,
  sending: () => number = () => 0,
): Promise<void> {
  const begun = stops.get(server) ?? drained(server, timeout, closeListener, closeAll, sending)
  stops.set(server, begun)
  return begun
}

async function drained(
  server: FyrqoServer,
  timeout: number,
  closeListener: () => Promise<void>,
  closeAll: () => void | Promise<void>,
  sending: () => number,
): Promise<void> {
  const deadline = Date.now() + timeout
  const left = (): number => Math.max(0, deadline - Date.now())
  const grace = timeout - Math.min(SHUTDOWN_RESERVE, timeout / 2)
  server.drain(grace)
  const closed = closeListener()
  // A rejection waits for the end, as it did in the one race over both.
  closed.catch(() => {})
  let waiting = true
  const quiet = async (): Promise<void> => {
    await server.idle()
    while (waiting && sending() > 0) {
      await new Promise((resolve) => setTimeout(resolve, SHUTDOWN_LOOK))
      // The end of an answer may have handed over work of its own.
      await server.idle()
    }
  }
  await within(quiet(), grace)
  waiting = false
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
 * comes meanwhile waits for it, and readiness says `starting`. A throw closes the listeners and fails the start. With
 * `options`, a stop signal ends the process without waiting for it, once what has started had its `onStop`.
 */
export async function startOrClose(
  server: FyrqoServer,
  options: ServeOptions | undefined,
  close: () => void | Promise<void>,
): Promise<void> {
  const stop = (): Promise<void> => {
    server.drain()
    return server.stop(shutdownTimeout(options ?? {}))
  }
  // The system would do so by itself, but not to the first process of a container.
  const deafen = options && hearSignals(options, thenExit(stop))
  try {
    await server.start()
  } catch (e) {
    server.drain()
    await close()
    throw e
  } finally {
    deafen?.()
  }
}

/** What the supervisor of several workers sends one to stop it (`hosts/cluster.ts`). */
export const STOP_WORKER = 'fyrqo:stop'
/** The same before that: a server in front stops, and waits for the channels, which only their worker can end. */
export const CLOSE_CHANNELS = 'fyrqo:close-channels'

/** Whether somebody sits at this process's terminal: any of its standard streams is one. */
const atTerminal = (): boolean => [0, 1, 2].some((fd) => isatty(fd))

/** What hears signals on Deno, and ends the process. */
interface DenoProcess {
  addSignalListener?(s: string, f: () => void): void
  removeSignalListener?(s: string, f: () => void): void
  exit(code: number): never
}

const thisProcess = (): { proc?: NodeJS.Process; deno?: DenoProcess } => {
  const { process: proc, Deno: deno } = globalThis as {
    process?: NodeJS.Process
    Deno?: DenoProcess
  }
  return { ...(proc && { proc }), ...(deno && { deno }) }
}

function exit(code: number): void {
  const { proc, deno } = thisProcess()
  if (deno) deno.exit(code)
  else proc?.exit(code)
}

/** Runs `stop`, then ends the process. Called again, it changes nothing. */
function thenExit(stop: () => Promise<void>): () => void {
  let begun = false
  return () => {
    if (begun) return
    begun = true
    void stop().finally(() => exit(0))
  }
}

/**
 * Calls `begin` for each signal that stops the server. Only a second Ctrl+C at a terminal ends the process at once,
 * `end` first. Returns what takes the handlers away.
 */
function hearSignals(options: ServeOptions, begin: () => void, end?: () => void): () => void {
  const { proc, deno } = thisProcess()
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
  const handlers = stopSignals(options).map((s) => [s, s === 'SIGINT' ? interrupt : begin] as const)
  for (const [s, handler] of handlers) {
    if (deno?.addSignalListener) deno.addSignalListener(s, handler)
    else proc?.on(s, handler)
  }
  return () => {
    for (const [s, handler] of handlers) {
      if (deno?.removeSignalListener) deno.removeSignalListener(s, handler)
      else proc?.off(s, handler)
    }
  }
}

/**
 * Stops the server gracefully on a signal, or when the supervisor of several workers asks, then exits. A signal that
 * comes again changes nothing: a service manager sends it to every process of the group, and the supervisor asks its
 * workers as well. An error that nobody caught stops it like a signal, with exit code 1; `server` tells its app of it.
 *
 * Returns what a stop calls as it begins. The handlers stay until it has ended: without them a signal that comes
 * meanwhile would end the process, with requests in flight.
 */
export function onSignals(
  options: ServeOptions,
  stop: () => Promise<void>,
  { server, end }: { server?: FyrqoServer; end?: () => void } = {},
): () => void {
  const begin = thenExit(stop)
  const deafen = hearSignals(options, begin, end)
  const { proc } = thisProcess()
  const asked = (message: unknown): void => {
    if (message === STOP_WORKER) begin()
    if (message === CLOSE_CHANNELS) server?.closeChannels()
  }
  // Only a process started with a channel to its parent has `send`.
  if (proc?.send) proc.on('message', asked)
  // An app that handles the signals has the process to itself, these errors too.
  const deaf =
    options.shutdown?.signals === false
      ? undefined
      : hearFailures({ server, end: () => stop().finally(() => exit(1)) })
  const remove = (): void => {
    deaf?.()
    deafen()
    proc?.off('message', asked)
  }
  // `stop()` again is the stop that has just begun: a microtask later, so that it is known.
  return () => void Promise.resolve().then(stop).then(remove, remove)
}

export const shutdownTimeout = (options: ServeOptions): number =>
  options.shutdown?.timeout ?? SHUTDOWN_TIMEOUT

/** The signals that stop the server (`server.shutdown.signals`). */
export const stopSignals = (options: ServeOptions): readonly string[] =>
  options.shutdown?.signals === false ? [] : (options.shutdown?.signals ?? SHUTDOWN_SIGNALS)
