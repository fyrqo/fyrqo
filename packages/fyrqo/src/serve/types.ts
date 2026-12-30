import type { Env, TraceContext } from '#config'
import type { WriteLine } from '#config/log'
import type { PageFile } from '#config/paths'
import type { Observe } from '#config/timing'
import type * as Spec from '#spec'

/** A WinterTC (Ecma-429) fetch handler: what Cloudflare, Deno and Bun call, and what Fyrqo apps export. */
export interface FetchApp {
  fetch(
    request: Request,
    env: Record<string, unknown>,
    ctx: ExecutionContext,
  ): Response | Promise<Response>
}

/** How a run of a job ended: it is gone, a dead letter, or queued again. */
export type JobResult = 'done' | 'failed' | 'retry'

/** What runs an app's jobs. */
export interface JobsRunner {
  stop(grace: number): Promise<void>
  /** Whether the queue answers nothing: the server is not ready then. */
  away?(): boolean
}

/**
 * What an app may run before it answers requests: `init` in `src/hooks.ts`. Readiness waits for it, and the server calls
 * it again after a failure.
 */
export interface Starts {
  /** `bindings` of the config, which join the server's `env`. */
  bindings?: Readonly<Record<string, unknown>>
  init?(env: Record<string, unknown>): unknown
  /** `ready` in `src/hooks.ts`: rejects while the app is not ready. The readiness check asks it. */
  ready?(env: Record<string, unknown>): Promise<void>
  /**
   * `onStart` of the plugins and `src/hooks.ts` (RFC 0031 §5): awaited once every listener is open, before any request
   * is answered (one that comes meanwhile waits); a throw closes the listeners and stops the start.
   */
  start?(env: Record<string, unknown>): Promise<void>
  /**
   * `onStop`, last first: run once the server has stopped accepting and is idle, before the connections still open
   * are closed, within `shutdown.timeout`.
   */
  stop?(): Promise<void>
  /** Whether this deployment serves the page at `path` (its route lists): a prerendered page it doesn't is no file. */
  served?(path: string, platform: unknown): boolean
  /** What the app knows of the prerendered page at `address`, in place of `served`; `null`: the app answers. */
  page?(request: Request, address: string, platform: unknown): PageFile | null
  /** With several workers on one machine: the app's line to the others, awaited before this one listens. */
  workers?(line: WorkerLine): Promise<void>
  /** With a program in front of the app that gives out fresh copies of routes with `revalidate`: where they go. */
  shelf?(shelf: CopyShelf): void
  /** Background jobs (`src/jobs`): the server starts their runner once `init` has run, and stops it on shutdown. */
  jobs?: {
    readonly driver: string
    start(platform: unknown): JobsRunner
    queueOnly(): void
    /** The jobs of the build. */
    readonly names?: readonly string[]
    /** Whether other processes have the same queue. */
    shared?(): boolean
    /** How many jobs are due and have not ended, and how many are dead letters; `undefined`: the queue can't say. */
    counts?(): Promise<{ waiting: number; dead: number } | undefined>
  }
  /** Ends the connections to the app's channels (`src/channels`), each with its `leave`: a stop begins with it. */
  closeChannels?(): Promise<void>
  /**
   * Tells the app of an error that reached the server in its place. `false`: it does not know which request it came
   * from, so the server writes the error to its log itself.
   */
  failed?(error: unknown, where: 'stream' | 'background', what: string): boolean
  /** The pattern of the route that answers at `path`; `undefined` for none that this deployment serves. */
  route?(path: string, env: Record<string, unknown>): string | undefined
}

/** A copy of an answer, for a program in front of the app. */
export interface ShelvedCopy {
  /** The route that made it. */
  readonly route: string
  readonly status: number
  readonly headers: readonly (readonly [name: string, value: string])[]
  readonly body: string
  /** When it was made, and until when it is fresh: milliseconds since 1970. */
  readonly time: number
  readonly until: number
  readonly tags: readonly string[]
  /** How many copies the app keeps. */
  readonly most: number
}

/** The copies that a program in front of the app gives out. A key is the address: host, path, query and language. */
export interface CopyShelf {
  put(key: string, copy: ShelvedCopy): void
  /** One that is there no longer, whichever worker has put it there. */
  take(key: string): void
  /** Takes away all that this worker has put there and that `is` one of those meant. */
  drop(is: (key: string, tags: readonly string[]) => boolean): void
}

/** What a worker tells the other workers of its machine (`server.workers`), through the main process. */
export interface WorkerLine {
  /** Tells every other worker. Done once each has taken it in, after a second at the latest. */
  tell(topic: string, text: string): Promise<void>
  /** Asks the worker that joined first: its answer, `''` where there is no other. */
  ask(topic: string): Promise<string>
  /** Joins the others: what this worker does with what they tell or ask. What it returns is the answer. */
  hear(handler: (topic: string, text: string) => unknown): void
}

/** A plain handler is accepted too: `(request, platform) => Response`. */
export type AppLike =
  | (FetchApp & Starts)
  | (((request: Request, platform: Platform) => Response | Promise<Response>) & Starts)

/** The WinterTC execution context, as Cloudflare defines it. */
export interface ExecutionContext {
  /** Keeps work running after the response is sent (ISR regeneration, logging). */
  waitUntil(promise: Promise<unknown>): void
  passThroughOnException(): void
  /** Upgrades the request to a WebSocket, where the host can (@fyrqo/serve hosts). */
  upgradeWebSocket?: import('./websocket.ts').UpgradeWebSocket
}

/** What a plain handler receives as its second argument. */
export interface Platform {
  env: Record<string, unknown>
  ctx: ExecutionContext
  waitUntil: (promise: Promise<unknown>) => void
  /**
   * Runs `run` after `ms`, without keeping the process alive, and gives back how to cancel it: the timed refresh
   * of `revalidate: { every }`. Cleared when the server drains. Serverless hosts have none.
   */
  timer: (ms: number, run: () => void) => () => void
  /** The client's address (its PROXY protocol header's, then through trusted proxies when `trustProxy` is set). */
  clientAddress: string | undefined
  /** Between Fyrqo's own parts: what a server of ours in front has counted for each rate limit of the request. */
  counted?: readonly number[] | undefined
  /** The same of what the action of the page came to, when it has run that. */
  acted?: (() => Promise<unknown>) | undefined
  /** A mutual-TLS connection's verified client certificate: what `ctx.tls.peer` is. */
  tls?: { peer: Spec.TlsPeer } | undefined
  /** This request's id, when `requestId` is enabled. */
  requestId: string | undefined
  /** The request's trace, when `telemetry` is on: `trace.traceparent` goes on calls to other services. */
  trace?: TraceContext | undefined
  /** `bun`, `node`, `deno`, or `fetch` (no host: you call the server's `fetch` yourself). */
  host: string
  /** Upgrades the request to a WebSocket (Bun, Deno, Node). */
  upgradeWebSocket?: import('./websocket.ts').UpgradeWebSocket | undefined
  /**
   * Between Fyrqo's own parts: what the server wants told of this request (the matched route, the phases), which a
   * Fyrqo app answers in headers the server removes. Set when the metrics, telemetry, logs or `profile` need it.
   */
  observe?: Observe | undefined
  /**
   * Between Fyrqo's own parts: writes a line of the app's log (an audit event, a job's run) to a standard stream. One
   * that can't be written is lost and counted (`fyrqo_log_lines_lost_total`), and the server goes on.
   */
  writeLine?: WriteLine | undefined
  /** Between Fyrqo's own parts: told of each run of a job that ended, for the metrics. */
  jobRan?: ((job: string, result: JobResult, ms: number) => void) | undefined
  /** Between Fyrqo's own parts: the server writes its log as JSON (`logs()`), so an error is one line of it as well. */
  jsonLog?: boolean
  /**
   * Between Fyrqo's own parts: calls `failed` when the body of an answer breaks half-way. Its status has gone out by
   * then, and the runtime closes the connection without a word to the app. (Deno has a word for the server.)
   */
  watchBody?: ((body: ReadableStream, failed: (error: unknown) => void) => void) | undefined
}

// The JSON shapes (`serve.json`, read by fyrqo-server too) come from `@fyrqo/spec`. Only what
// can't be JSON is added here: a `RegExp` for compressible types, a log writer, any env value.
export type { LimitOptions, StaticOptions } from '#spec'

export interface CompressionOptions extends Omit<Spec.CompressionOptions, 'types'> {
  /** Media type pattern worth compressing (a RegExp, or its source as a string). */
  types?: RegExp | string
}

/** Compresses one answer (`Compressor` of `./compress.ts`). */
type Compress = (
  request: Request,
  response: Response,
  immutablePrefix?: string,
) => Promise<Response>

export interface LogEntry {
  time: string
  id: string | undefined
  method: string
  path: string
  /** The matched route's pattern (`/blog/[slug]`), when one matched. */
  route?: string
  status: number
  ms: number
  ip: string | undefined
  /** Which server wrote it: `js` here, `rust` from `fyrqo-server`. */
  runtime: 'js' | 'rust'
  /** With `telemetry` on: the request's trace and its server span, to find the log line from a trace. */
  traceId?: string
  spanId?: string
}

export interface ServeOptions extends Omit<Spec.ServeOptions, 'compression' | 'logs' | 'env'> {
  /** Compression of text responses: `true` or settings turn it on. Off by default. */
  compression?: CompressionOptions | boolean
  /**
   * The `compression()` plugin's code (RFC 0031 §1): the server entry passes it when compression is on, so a server
   * without compression bundles none of it. `createServer` has it already. `folder`: where it puts the copies of files
   * for a server in Duoryn in front.
   */
  compress?: ((options: CompressionOptions, folder?: string) => { compress: Compress }) | undefined
  /** Access logs. Off by default. */
  logs?:
    | Env<boolean>
    | {
        format?: 'json' | 'text'
        /** More query parameters whose values are never written (`token`, `code`, `password`… already are). */
        redact?: string[]
        write?: (entry: LogEntry) => void
      }
  /**
   * Bindings passed to the app as `env` (WinterTC), over the variables of the process, e.g.
   * `{ FYRQO_ROUTES_INCLUDE: '/api' }`.
   */
  env?: Record<string, unknown>
}

// Adapters replace these import.meta properties in the final host bundle. An undefined flag
// (preview, a custom server or tests) keeps that feature available for run-time configuration.
export const HOST_FEATURES = [
  'health',
  'metrics',
  'telemetry',
  'profile',
  'logs',
  'requestId',
] as const satisfies readonly (keyof ServeOptions)[]
type HostFlags = {
  readonly [K in (typeof HOST_FEATURES)[number] as `fyrqoHost${Capitalize<K>}`]?: boolean
}
declare global {
  interface ImportMeta extends HostFlags {}
}

export type { Files } from './files.ts'
