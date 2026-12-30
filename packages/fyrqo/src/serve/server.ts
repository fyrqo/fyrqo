import { processEnv, readEnv, traceFor } from '#config'
import { answersAtOnce } from '#config/at-once'
import {
  BODY_LIMIT,
  CACHE_STATE_HEADER,
  CAPACITY_RETRY_AFTER,
  CHANNEL_PREFIX,
  COMPRESSION,
  FORWARDED_HEADERS,
  FORWARDED_HOST,
  HEALTH_PATH,
  HEALTH_TIMEOUT,
  JOBS_MODE,
  METRICS_PATH,
  METRICS_TOKEN_ENV,
  OTLP_STOP_TIMEOUT,
  PROFILE_TOKEN_ENV,
  READY_PATH,
  REQUEST_ID_HEADER,
  SHUTDOWN_TIMEOUT,
  START_RETRY_AFTER,
  TELEMETRY_SAMPLE,
} from '#config/defaults'
import { ASSETS_PREFIX } from '#config/defaults-assets'
import { isRequestId, methodRefusal } from '#config/http'
import { PLAIN_KEY } from '#config/keys-server'
import { isLeft } from '#config/left'
import { logError } from '#config/log'
import { type Maybe, unlessFailed, whenHere } from '#config/maybe'
import type { PageFile } from '#config/paths'
import { sameSecret } from '#config/text'
import { startTimer } from '#config/timer'
import type { TlsPeer } from '#spec'
import { Arrival } from './arrival.ts'
import { AsideError, type Asides, type Handed, LongRoutes, takeOver } from './aside.ts'
import { type LimitedBody, limitBody } from './body-limit.ts'
import { busy, type Capacity, clientLeft } from './capacity.ts'
import { compressor } from './compress.ts'
import { addCounts, type Counts } from './counts.ts'
import { assertEnv } from './env.ts'
import { compressorOf, feature, profileOf, stageOf } from './features.ts'
import { type Files, listed, nodeFiles } from './files.ts'
import { notFound, spanOf, withHeaders } from './finishing.ts'
import { Init } from './init.ts'
import { JobMetrics } from './job-metrics.ts'
import { type CpuClocks, gateOf } from './load.ts'
import { redactNames, redactQuery, writeLine } from './log.ts'
import { Metrics } from './metrics.ts'
import { type SlowEntry, slowEntry, timingAllowed, told, withServerTiming } from './observe.ts'
import { nowNanos } from './otlp.ts'
import { type HostPart, RequestPlatform } from './platform.ts'
import { type CpuProfiler, type Memory, profileResponse } from './profile.ts'
import { clientAddress, readdressed, readForwarded, validHost } from './proxy.ts'
import { Readiness } from './readiness.ts'
import type { ServerLine } from './relay.ts'
import { within } from './shutdown.ts'
import { answerFile } from './static.ts'
import { exporterOf, type Telemetry } from './telemetry.ts'
import type { AppLike, JobsRunner, LogEntry, Platform, ServeOptions } from './types.ts'
import { isUpgraded, type UpgradeWebSocket } from './websocket.ts'
import { restartDelay } from './workers.ts'

/** The server, independent of any host: a fetch function plus drain state. Hosts wire it to sockets. */
export interface FyrqoServer {
  /** Handles one request. `remoteAddress` is the socket's peer, from the host. */
  fetch(request: Request, connection?: Connection): Promise<Response>
  /** The same for hosts that take an answer without a promise: one that waited for nothing is here at once. */
  answer(request: Request, connection?: Connection): Maybe<Response>
  /**
   * Stops taking new work: health turns 503 and responses ask clients to close the connection. Running jobs have
   * `grace` milliseconds to finish (default: `shutdown.timeout`), then they go back to the queue.
   */
  drain(grace?: number): void
  /** Ends the connections to the channels of the app. A server that drains does so itself. */
  closeChannels(): void
  readonly draining: boolean
  /** Requests being handled right now. */
  readonly inflight: number
  /** Resolves when no request is in flight and every `waitUntil` task has settled. */
  idle(): Promise<void>
  /**
   * Runs the app's `onStart` (RFC 0031 §5): hosts await it once every listener is open, and readiness says `starting`
   * meanwhile; it rejects when one throws.
   */
  start(): Promise<void>
  /**
   * The last steps, at most `ms` milliseconds in all: the jobs that were cut off go back to the queue, the app's
   * `onStop` runs, and the telemetry that is left is sent.
   */
  stop(ms: number): Promise<void>
  /**
   * Tells the app of an error that reached the server in its place, and what it was (for the log). `false`: the app
   * does not know which request it came from.
   */
  failed(error: unknown, where: 'stream' | 'background', what: string): boolean
  /** Writes an error to the log, as this server writes it. */
  log(error: unknown, what: string): void
}

/** What the host knows of a request's connection. */
export interface Connection {
  /**
   * The client's address: the socket's peer, or what its PROXY protocol header named. A host may look for it when it is
   * read; once the answer is there, it is no longer known.
   */
  readonly remoteAddress?: string | undefined
  /** The client certificate of a mutual-TLS connection, verified against `server.tls.clientCa`. */
  peer?: TlsPeer | undefined
  /** The request came to the admin listener (`server.admin`): only the internal endpoints answer there. */
  admin?: boolean | undefined
  /** It is above `limits.connections`: only the internal endpoints answer, and the connection closes after it. */
  over?: boolean | undefined
  /**
   * The client has reset it: nobody knows its address any more, and nothing runs for it. A host that looks for the
   * address when it is read says so from then on.
   */
  readonly gone?: boolean | undefined
  /** What a server of ours in front has counted for each rate limit of the request. */
  readonly counted?: readonly number[] | undefined
  /** What the action of the page came to, as JSON, when such a server has run it. */
  readonly acted?: (() => Promise<unknown>) | undefined
  upgradeWebSocket?: UpgradeWebSocket | undefined
  /** A worker of this server has handed the request on (RFC 0052), and knows this of it. */
  readonly handed?: Handed | undefined
}

export interface ServerInternals {
  /** How files are read: `node:fs` by default; the Bun host uses `Bun.file`. */
  files?: Files
  /** `bun`, `node`, `deno` or `fetch`. */
  host?: string
  /** How telemetry is sent (tests); the global `fetch` by default. */
  fetch?: typeof fetch
  /** How the host reads its memory, for `profile`. */
  memory?: Memory
  /** The host's CPU profiler, for `profile`'s `?cpu`; without it the endpoint answers 501. */
  profiler?: CpuProfiler | undefined
  /** How the host reads the CPU time it uses, for `reserve`; without it the reserve is off. */
  cpu?: CpuClocks | undefined
  /** The admission state (tests set its limit by hand); made from `reserve` and `queue` by default. */
  capacity?: Capacity
  /** Where slow-request lines go (`profile.slow`): one JSON line on stderr by default. */
  slow?: (entry: SlowEntry) => void
  /** How the host learns of an answer that breaks half-way. */
  watchBody?: Platform['watchBody']
  /** The host answers a request with several `Host` lines itself, so a plain address has the one there is. */
  oneHost?: boolean
  /** This server is one of several workers: its number, and its line to the others. */
  worker?: (ServerLine & { id: number }) | undefined
  /** What a server of ours in front has counted: the requests that it answers itself. */
  front?: (() => Counts) | undefined
  /** The processes that do long calculations for this worker. */
  asides?: Asides | undefined
}

/** Two lines of `Host` (RFC 9112 §3.2) are one with a comma here. */
const severalHosts = (request: Request): boolean =>
  request.headers.get('host')?.includes(',') === true

/** Normalizes a Fyrqo app, a WinterTC `{ fetch }` object or a plain handler into one call shape. */
export function toHandler(app: AppLike): (request: Request, platform: Platform) => Maybe<Response> {
  if (typeof app !== 'function') return async (r, p) => app.fetch(r, p.env, p.ctx)
  // Fyrqo's own handler has its answer at once, when nothing on the way had to wait.
  return answersAtOnce.get(app) ?? (async (r, p) => app(r, p))
}

/** The production server for `app`, with the `compression()` plugin's code (for tests and `fyrqo preview`). */
export function createServer(
  app: AppLike,
  options: ServeOptions = {},
  internals: ServerInternals = {},
): FyrqoServer {
  return serverWith(app, { compress: compressor, ...options }, internals)
}

/**
 * `createServer` with the built-in plugins' code its options bring (RFC 0031 §1): `compress`, the `compression()`
 * plugin's, which the build passes when compression is on. The hosts run this, so a server without compression
 * bundles none of it.
 */
export function serverWith(
  app: AppLike,
  options: ServeOptions = {},
  internals: ServerInternals = {},
): FyrqoServer {
  // Before anything listens: a server that lacks a variable it needs must not take requests.
  assertEnv(options)
  const handler = toHandler(app)
  const reader = internals.files ?? nodeFiles
  // A reader that says itself what there is may have other names than the folder.
  const files = options.static?.dir && !reader.has ? listed(reader, options.static.dir) : reader
  const host = internals.host ?? 'fetch'
  const stage = stageOf()
  // What hooks, jobs and `ctx.platform.env` read: the options' bindings over the process environment, as on Rust, and
  // over both those of the app's config (RFC 0051).
  const env = { ...processEnv(), ...options.env, ...app.bindings }
  const limit = options.limits?.bodyBytes ?? BODY_LIMIT
  const trust = options.trustProxy ?? false
  let toldHost = false
  // `server.compression`: off unless `true` or settings (whose `enabled` is on unless `false`).
  const compressing = options.compression ?? COMPRESSION
  const compression =
    compressing === false || (compressing !== true && compressing.enabled === false)
      ? null
      : compressorOf(options, compressing === true ? {} : compressing)
  const immutablePrefix = options.static?.immutablePrefix ?? ASSETS_PREFIX
  const idOption = import.meta.fyrqoHostRequestId !== false && options.requestId
  const idHeader = idOption
    ? ((typeof idOption === 'object' ? idOption.header : undefined) ?? REQUEST_ID_HEADER)
    : null
  const health =
    import.meta.fyrqoHostHealth !== false
      ? feature<{ path?: string; readyPath?: string; timeout?: number }>(options.health, stage)
      : null
  const healthPath = health ? (health.path ?? HEALTH_PATH) : null
  const readyPath = health ? (health.readyPath ?? READY_PATH) : null
  const metricsOption =
    import.meta.fyrqoHostMetrics !== false
      ? feature<{ path?: string; buckets?: number[] }>(options.metrics, stage)
      : null
  const telemetry =
    import.meta.fyrqoHostTelemetry !== false ? feature<Telemetry>(options.telemetry, stage) : null
  // Telemetry sends the metrics too, whether or not they are also served to a scraper.
  const metrics =
    (import.meta.fyrqoHostMetrics !== false || import.meta.fyrqoHostTelemetry !== false) &&
    (metricsOption || telemetry)
      ? new Metrics(metricsOption?.buckets)
      : null
  const metricsSince = import.meta.fyrqoHostTelemetry !== false && telemetry ? nowNanos() : ''
  const sample = telemetry?.sample ?? TELEMETRY_SAMPLE
  const metricsPath = metricsOption ? (metricsOption.path ?? METRICS_PATH) : null
  /** `FYRQO_METRICS_TOKEN`: when set, a scrape must carry it as a bearer token. */
  const metricsToken = metrics ? (env[METRICS_TOKEN_ENV] ?? readEnv(METRICS_TOKEN_ENV) ?? '') : ''
  const profile =
    import.meta.fyrqoHostProfile !== false
      ? profileOf(options.profile, stage, env[PROFILE_TOKEN_ENV] ?? readEnv(PROFILE_TOKEN_ENV))
      : null
  const logs =
    import.meta.fyrqoHostLogs !== false
      ? feature<{
          format?: 'json' | 'text'
          redact?: string[]
          write?: (e: LogEntry) => void
        }>(options.logs, stage)
      : null
  const redacted =
    (import.meta.fyrqoHostLogs !== false || import.meta.fyrqoHostProfile !== false) &&
    (logs || profile?.slow !== undefined)
      ? redactNames(logs?.redact)
      : null
  const slow = profile?.slow
  /** Whether anything asks how long a request took. */
  const clocked = metrics !== null || profile !== null || logs !== null
  const writeSlow =
    internals.slow ?? ((e: SlowEntry) => writeLine(JSON.stringify({ slow: e }), 'stderr'))
  // The route is asked for only where it is used: nothing extra on a response nobody counts or logs.
  const wantsRoute = metrics !== null || telemetry !== null || logs !== null || slow !== undefined
  const write =
    logs?.write ??
    (logs?.format === 'text'
      ? (e: LogEntry) =>
          writeLine(`${e.method} ${e.path} ${e.status} ${e.ms}ms${e.id ? ` ${e.id}` : ''}`)
      : (e: LogEntry) => writeLine(JSON.stringify(e)))
  const log = { writeLine, jsonLog: logs !== null && !logs.write && logs.format !== 'text' }

  const jobMetrics =
    metrics && app.jobs
      ? new JobMetrics(app.jobs, (what, error) => logError(log, what, error))
      : undefined
  /** Whether the server itself goes by the visitor's address. */
  const proxied = trust !== false && trust !== 0
  const wantsAddress = proxied || logs !== null || telemetry !== null
  /** Whether an answer may get headers of the server's own, or is counted or logged. */
  const marks = idHeader !== null || clocked || telemetry !== null
  /** `server.admin`: the internal endpoints move to the admin listener. */
  const admin = options.admin !== undefined
  const long =
    internals.asides &&
    app.route &&
    new LongRoutes((path) => app.route?.(path, env), internals.asides)
  const { capacity, unwatch } = gateOf(options, { ...internals, looked: long?.looked })
  const retryAfter = options.retryAfter ?? CAPACITY_RETRY_AFTER

  let draining = false
  let inflight = 0
  /** The response cache's timers (`revalidate.every`) and the next try of `init`: cleared when the server drains. */
  const timers = new Set<() => void>()
  const timer = (ms: number, run: () => void): (() => void) => {
    if (draining) return () => {}
    // Never what keeps the process running.
    const stop = startTimer(
      ms,
      () => {
        timers.delete(stop)
        run()
      },
      false,
    )
    timers.add(stop)
    return () => {
      stop()
      timers.delete(stop)
    }
  }
  const setting = (name: string): string | undefined => {
    const v = env[name] ?? readEnv(name)
    return typeof v === 'string' && v !== '' ? v : undefined
  }
  const exporter =
    import.meta.fyrqoHostTelemetry !== false && telemetry
      ? exporterOf(
          telemetry,
          setting,
          {
            fetch: internals.fetch ?? fetch,
            metrics: metrics
              ? async () => {
                  const jobs = await jobMetrics?.snapshot()
                  return { snapshot: metrics.snapshot(), inflight, start: metricsSince, jobs }
                }
              : undefined,
          },
          internals.worker?.id,
        )
      : null
  /** What this worker has counted. */
  const counts = (own = inflight): Counts => ({
    ...metrics?.counts(own, exporter?.dropped),
    ...jobMetrics?.runs(),
  })
  if (metricsPath)
    internals.worker?.counting(async () => ({ ...(await jobMetrics?.length(false)), ...counts() }))
  // `init` in `src/hooks.ts`: run now; readiness and every request wait for it. One that fails keeps the instance out
  // of rotation (503) instead of serving half started, until a later try works.
  const init = new Init(app.init && (() => app.init?.(env)), restartDelay(options), timer, () =>
    startJobs(),
  )
  // `onStart` (RFC 0031 §5) running: the listeners are open, readiness says `starting` until it is done.
  let starting = false
  // Background jobs (`src/jobs`): their runner starts once `init` has run, unless this server is HTTP only
  // (`--jobs off`), and stops when the server drains: running jobs get the shutdown timeout, then go back to the queue.
  let jobs: JobsRunner | undefined
  let jobsStopped: Promise<void> | undefined
  let channelsClosed: Promise<void> | undefined
  // They wait for `onStart` too (RFC 0031 §5), when the app has one: a job may use what it opened.
  let waitingFor = app.start ? 2 : 1
  const startJobs = (): void => {
    waitingFor--
    if (waitingFor > 0 || !app.jobs || draining) return
    jobMetrics?.start()
    if ((options.jobs ?? JOBS_MODE) === 'off') {
      app.jobs.queueOnly()
      if (app.jobs.driver === 'memory')
        console.warn(
          "[fyrqo] --jobs off with jobs.driver 'memory': what this server queues stays in its memory and never runs (jobs.driver 'database' lets another process run it)",
        )
      return
    }
    jobs = app.jobs.start({
      env,
      host,
      waitUntil: (p: Promise<unknown>) => waitUntil(p),
      timer,
      writeLine,
      jobRan: jobMetrics && ((job, result, ms) => jobMetrics.ran(job, result, ms)),
    } satisfies Partial<Platform>)
  }
  const readiness = new Readiness(
    () => {
      const status = draining ? 'draining' : starting ? 'starting' : init.state
      // The jobs of this server wait, and what a request sends is lost.
      return status === 'ready' && jobs?.away?.() ? 'no queue' : status
    },
    readyPath && app.ready ? async () => app.ready?.(env) : undefined,
    health?.timeout ?? HEALTH_TIMEOUT,
    (what, error) => logError(log, what, error),
  )
  const tasks = new Set<Promise<unknown>>()
  let waiters: (() => void)[] = []
  const settle = (): void => {
    if (waiters.length > 0 && inflight === 0 && tasks.size === 0) {
      for (const w of waiters) w()
      waiters = []
    }
  }
  /** Resolves once no request is in flight and every `waitUntil` task has settled. */
  const settled = (): Promise<void> =>
    new Promise((resolve) => {
      waiters.push(resolve)
      settle()
    })

  const waitUntil = (promise: Promise<unknown>): void => {
    const p = Promise.resolve(promise)
      .catch((e) => logError(log, 'a waitUntil task failed', e))
      .finally(() => {
        tasks.delete(p)
        settle()
      })
    tasks.add(p)
  }
  /** How many answers said that they are not whole yet. */
  let watched = 0
  const { watchBody: watch } = internals
  const watchBody: Platform['watchBody'] =
    watch &&
    ((body, failed) => {
      watched++
      watch(body, failed)
    })

  /** Fyrqo's own handler, not one that an app has put around it. */
  const ownApp = answersAtOnce.has(app)
  const hostPart: HostPart = {
    env,
    waitUntil,
    timer,
    host,
    watchBody,
    writeLine: log.writeLine,
    jsonLog: log.jsonLog,
  }

  /** What a trusted proxy says of the visitor: their address, and the one they asked for. */
  function forwarded(a: Arrival, refused: boolean): void {
    const { request, connection, url } = a
    const family = options.forwardedHeaders ?? FORWARDED_HEADERS
    const fwd = readForwarded(request.headers, trust, family)
    a.ip = clientAddress(fwd, connection?.remoteAddress, trust)
    if (fwd.proto === 'http' || fwd.proto === 'https') url.protocol = `${fwd.proto}:`
    // An entry of `Forwarded` is the proxy's as a whole. `X-Forwarded-Host` passes through one that does not know it.
    const named = fwd.host && validHost(fwd.host) ? fwd.host : undefined
    if (named && family !== 'forwarded' && !(options.forwardedHost ?? FORWARDED_HOST)) {
      if (!toldHost && options.forwardedHost === undefined && named !== url.host) {
        toldHost = true
        console.warn(
          `[fyrqo] X-Forwarded-Host is ${named} and Host is ${url.host}: the server goes by Host, as a visitor can send the other one too. Set \`server.forwardedHost: true\` when your proxy writes it, or \`false\` to end this message.`,
        )
      }
    } else if (named) {
      url.host = named
      // The URL host setter keeps the old port when the new host has none.
      if (!/:\d+$/.test(named)) url.port = ''
    }
    // One with such a method cannot be made again.
    if (!refused && url.href !== request.url) a.seen = readdressed(request, url)
  }

  function handle(a: Arrival): Maybe<Response> {
    const { connection, path } = a
    if (connection?.handed) {
      takeOver(a, connection.handed)
      return admitted(a)
    }
    const refusal = methodRefusal(a.request.method)
    if (wantsAddress) void connection?.remoteAddress
    if (connection?.gone) return clientLeft()
    if (proxied) forwarded(a, refusal !== undefined)
    const request = a.seen
    if (import.meta.fyrqoHostRequestId !== false && idHeader) {
      const incoming = proxied ? request.headers.get(idHeader) : null
      a.id = incoming && isRequestId(incoming) ? incoming : crypto.randomUUID()
    }
    if (refusal) return new Response(null, { status: refusal })
    const read = request.method === 'GET' || request.method === 'HEAD'
    // With an admin listener, the internal endpoints answer there only, and nothing else does.
    const internal = !admin || connection?.admin === true
    if (internal) {
      const answer = internalEndpoint(a, read)
      if (answer) return answer
    }
    if (connection?.admin) return notFound()
    if (connection?.over) return busy(retryAfter)

    // Its channels are closed. The client tries again, and another server answers.
    if (draining && request.method === 'GET' && path.startsWith(CHANNEL_PREFIX))
      return busy(START_RETRY_AFTER)

    // Past the internal endpoints, which answer at once: the reserve (RFC 0026) and `limits.requests`. A place is held
    // until the answer is there, not until the client has it: one who reads slowly keeps nobody waiting.
    return admitted(a)
  }
  const admitted = (a: Arrival): Maybe<Response> => {
    if (!capacity) return run(a)
    const place = capacity.admit(a.seen)
    return place instanceof Promise
      ? place.then((runs) => admittedTo(runs, a))
      : admittedTo(place, a)
  }
  const admittedTo = (runs: boolean, a: Arrival): Maybe<Response> => {
    if (!runs) return a.seen.signal.aborted ? clientLeft() : busy(retryAfter)
    let answered: Maybe<Response>
    try {
      answered = run(a)
    } catch (e) {
      released()
      throw e
    }
    if (answered instanceof Promise) return answered.finally(released)
    released()
    return answered
  }
  const released = (): void => capacity?.release()

  /** Health, readiness, the profile and the metrics: `undefined` when the request is for none of them. */
  function internalEndpoint(a: Arrival, read: boolean): Maybe<Response> | undefined {
    const { seen: request, path } = a
    if (import.meta.fyrqoHostHealth !== false && healthPath && path === healthPath && read)
      return Response.json(
        { status: draining ? 'draining' : 'ok' },
        { status: draining ? 503 : 200, headers: { 'cache-control': 'no-store' } },
      )
    if (import.meta.fyrqoHostHealth !== false && readyPath && path === readyPath && read)
      return readiness.answer()
    if (import.meta.fyrqoHostProfile !== false && profile && path === profile.path && read)
      return profileResponse(request, a.url, profile, {
        runtime: host,
        memory: internals.memory,
        cpu: internals.profiler,
      })
    if (import.meta.fyrqoHostMetrics !== false && metrics && path === metricsPath && read) {
      const auth = request.headers.get('authorization') ?? ''
      // Not found rather than unauthorized: the endpoint does not say it is there.
      if (metricsToken && !sameSecret(auth, `Bearer ${metricsToken}`)) return notFound()
      return scrape(metrics)
    }
    return undefined
  }

  /** The metrics: of this server, or of all workers together. */
  async function scrape(metrics: Metrics): Promise<Response> {
    // Without the scrape itself, which the other counts leave out as well.
    const shared = await jobMetrics?.length(true)
    const own = { ...(await jobMetrics?.length(false)), ...counts(inflight - 1) }
    const all = internals.worker ? await internals.worker.counted(own) : own
    // Those of one worker would look like counters that went back.
    if (!all) return busy(retryAfter)
    if (internals.front) addCounts(all, internals.front())
    return new Response(metrics.text({ ...all, ...shared }), {
      headers: {
        'content-type': 'text/plain; version=0.0.4; charset=utf-8',
        'cache-control': 'no-store',
      },
    })
  }

  /** What the app knows of a file, before it is sent. */
  const pageOf =
    (request: Request) =>
    (path: string): PageFile | null => {
      if (app.page) return app.page(request, path, { env })
      return !app.served || app.served(path, { env }) ? { path } : null
    }

  /** Body limits, static files, then the app. */
  function run(a: Arrival): Maybe<Response> {
    // Declared oversize bodies are refused up front; streamed ones are counted as they are read.
    const body = limitBody(a.seen, limit)
    if (body instanceof Response) return body
    const { request } = body
    const file = options.static ? answerFile(request, options.static, files, pageOf(request)) : null
    // One that can't be read, or became shorter meanwhile, is an error and no half answer.
    const sent = file && unlessFailed(() => file, unhandled)
    if (sent) return whenHere(sent, (found) => found ?? started(a, body))
    return started(a, body)
  }

  /** The app's answer, once `init` has worked. */
  function started(a: Arrival, body: LimitedBody): Maybe<Response> {
    if (init.state === 'ready') return asked(a, body)
    return init.ready().then((ready) =>
      // Closed: the next connection may reach a worker whose `init` has worked.
      ready ? asked(a, body) : withHeaders(busy(START_RETRY_AFTER), [], true),
    )
  }

  /** The app's answer, of a process beside this one when its route calculates for long. */
  function asked(a: Arrival, body: LimitedBody): Maybe<Response> {
    const away = long && !long.calm ? long.answer(a, body.request) : undefined
    if (!away) return askedHere(a, body)
    return away.then(
      (made) => body.refused() ?? made ?? askedHere(a, body),
      (e) => {
        const refused = body.refused()
        if (refused) return refused
        // Some hosts end the request with a reason of their own.
        if (body.request.signal.aborted) return clientLeft()
        return e instanceof AsideError ? busy(retryAfter) : unhandled(e)
      },
    )
  }

  function askedHere(a: Arrival, body: LimitedBody): Maybe<Response> {
    try {
      // A client that has left has no address any more, which the plain one asks for at once.
      const lazy = new RequestPlatform(hostPart, a)
      const platform = ownApp ? lazy : lazy[PLAIN_KEY]()
      const response = handler(body.request, platform)
      return response instanceof Promise
        ? response
            .then((made) => body.refused() ?? made)
            .catch((e) => body.refused() ?? unhandled(e))
        : (body.refused() ?? response)
    } catch (e) {
      return body.refused() ?? unhandled(e)
    }
  }

  /** The answer in place of an error that the app did not catch. */
  function unhandled(e: unknown): Response {
    if (isLeft(e)) return clientLeft()
    logError(log, 'unhandled error', e)
    return new Response('Internal Server Error', {
      status: 500,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    })
  }

  /** A request from its arrival to the answer that goes out. */
  function serve(request: Request, connection: Connection | undefined): Maybe<Response> {
    const a = new Arrival(request, connection, clocked ? performance.now() : 0)
    if (import.meta.fyrqoHostTelemetry !== false && exporter) {
      a.trace = traceFor(request.headers.get('traceparent'), sample)
      a.startedAt = nowNanos()
    }
    // Hosts build the URL from `Host`; one that is not a host leaves no URL to serve. Two lines of it (RFC 9112 §3.2)
    // are one with a comma here, and Node and older versions of Bun took the first for the URL.
    if (!a.addressed || (!(internals.oneHost && a.plain) && severalHosts(request)))
      return new Response('Bad Request: invalid Host header', {
        status: 400,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      })
    // `Server-Timing` for this request; the phases are measured for it, and for every request with `slow`.
    a.timed = import.meta.fyrqoHostProfile !== false && timingAllowed(profile, request)
    if (wantsRoute || a.timed)
      a.observe = { route: wantsRoute, timing: a.timed || slow !== undefined }
    return connection?.handed ? handle(a) : whenHere(handle(a), finished, a)
  }

  /** Counts the answer, compresses it and writes the server's own headers on it. */
  function finished(answered: Response, a: Arrival): Maybe<Response> {
    // An upgraded WebSocket: the host binding finishes the handshake with this object.
    if (isUpgraded(answered)) return answered
    const { request } = a
    const said = told(answered)
    const raw = said?.response ?? answered
    if (!marks && !compression && !draining && !a.timed && !a.connection?.over) return raw
    const { route, entries } = said ?? { route: '', entries: '' }
    if (
      (import.meta.fyrqoHostMetrics !== false || import.meta.fyrqoHostTelemetry !== false) &&
      metrics
    ) {
      const { path } = a
      // The checks themselves are not traffic.
      if (
        path !== metricsPath &&
        path !== healthPath &&
        path !== readyPath &&
        path !== profile?.path
      )
        metrics.observe(
          request.method,
          route,
          raw.status,
          (performance.now() - a.started) / 1000,
          raw.headers.get(CACHE_STATE_HEADER),
        )
    }
    const out = (compressed: Response): Response => {
      let response = compressed
      const last = draining || a.connection?.over === true
      if (a.id || last)
        response = withHeaders(response, a.id && idHeader ? [[idHeader, a.id]] : [], last)
      const ms = clocked ? performance.now() - a.started : 0
      if (import.meta.fyrqoHostProfile !== false && a.timed)
        response = withServerTiming(response, entries, ms)
      if (import.meta.fyrqoHostTelemetry !== false && exporter && a.trace)
        exporter.record(spanOf(a, a.trace, route, raw.status))
      if (
        (import.meta.fyrqoHostProfile !== false || import.meta.fyrqoHostLogs !== false) &&
        redacted &&
        (logs || (slow !== undefined && ms > slow))
      )
        writeLog(a, redacted, { route, entries, ms, status: response.status })
      return response
    }
    return compression ? whenHere(compression(request, raw, immutablePrefix), out) : out(raw)
  }

  /** The line of the access log, and that of the slow requests. */
  function writeLog(
    { request, id, ip, trace }: Arrival,
    names: ReadonlySet<string>,
    { route, entries, ms, status }: { route: string; entries: string; ms: number; status: number },
  ): void {
    const url = new URL(request.url)
    const path = redactQuery(url.pathname + url.search, names)
    if (import.meta.fyrqoHostLogs !== false && logs)
      write({
        time: new Date().toISOString(),
        id,
        method: request.method,
        path,
        ...(route ? { route } : {}),
        status,
        ms: Math.round(ms * 10) / 10,
        ip,
        runtime: 'js',
        ...(trace ? { traceId: trace.traceId, spanId: trace.spanId } : {}),
      })
    if (import.meta.fyrqoHostProfile !== false && slow !== undefined && ms > slow)
      writeSlow(slowEntry({ id, method: request.method, path, status }, route, entries, ms))
  }

  const answer = (request: Request, connection?: Connection): Maybe<Response> => {
    inflight++
    const before = watched + tasks.size
    let answered: Maybe<Response>
    try {
      answered = serve(request, connection)
    } catch (e) {
      over()
      throw e
    }
    // Something of it goes on after this turn (the answer, its body, a task). It may ask for the visitor's address once
    // the host no longer has it.
    if (answered instanceof Promise || watched + tasks.size !== before)
      void connection?.remoteAddress
    if (answered instanceof Promise) return answered.finally(over)
    over()
    return answered
  }
  const closeChannels = (): void => {
    channelsClosed ??= app.closeChannels?.()
  }
  const over = (): void => {
    inflight--
    settle()
  }

  return {
    get draining() {
      return draining
    },
    get inflight() {
      return inflight
    },
    drain(grace = options.shutdown?.timeout ?? SHUTDOWN_TIMEOUT) {
      draining = true
      for (const stop of timers) stop()
      timers.clear()
      readiness.end()
      jobMetrics?.end()
      jobsStopped ??= jobs?.stop(grace)
      closeChannels()
    },
    closeChannels,
    async start() {
      if (!app.start) return
      starting = true
      try {
        await app.start(env)
      } finally {
        starting = false
      }
      startJobs()
    },
    async stop(ms) {
      const deadline = performance.now() + ms
      const left = (): number => Math.max(0, deadline - performance.now())
      // The requests that still run may never end. Who waits for their place hears it, and asks another server.
      capacity?.close()
      // Before `onStop`, which may close their database. A queue that is away leaves it half of the time.
      if (jobsStopped) await within(jobsStopped, ms / 2)
      if (app.stop && !(await within(app.stop(), left())))
        console.error('[fyrqo] shutdown timeout: onStop did not finish in time')
      if (metricsPath) internals.worker?.ended(counts())
      // After `onStop`: a collector that is away never takes the time the app needs.
      await exporter?.stop(Math.min(left(), telemetry?.stopTimeout ?? OTLP_STOP_TIMEOUT))
    },
    failed: (error, where, what) => app.failed?.(error, where, what) ?? false,
    log: (error, what) => logError(log, what, error),
    async idle() {
      await settled()
      if (channelsClosed) {
        await channelsClosed
        // Once more, for a connection whose request was at work when the stop began.
        await app.closeChannels?.()
      }
      await jobsStopped
      // `leave`, and a job that failed for good (`handleError`), may have handed over work of their own.
      await settled()
      unwatch?.()
    },
    answer,
    fetch: async (request, connection) => answer(request, connection),
  }
}
