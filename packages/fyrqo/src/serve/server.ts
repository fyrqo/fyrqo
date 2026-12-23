import { processEnv, readEnv, resolveEnv, type Stage, type TraceContext, traceFor } from '#config'
import {
  BODY_LIMIT,
  CACHE_STATE_HEADER,
  CAPACITY_INTERVAL,
  CAPACITY_RETRY_AFTER,
  COMPRESSION,
  ENV_STAGE,
  FORWARDED_HEADERS,
  HEALTH_PATH,
  JOBS_MODE,
  METRICS_PATH,
  METRICS_TOKEN_ENV,
  OTEL_ENDPOINT_ENV,
  OTEL_HEADERS_ENV,
  OTEL_SERVICE_NAME_ENV,
  OTLP_BATCH,
  OTLP_ENDPOINT,
  OTLP_INTERVAL,
  OTLP_QUEUE,
  PROFILE_CPU_MAX_SECONDS,
  PROFILE_PATH,
  PROFILE_TOKEN_ENV,
  READY_PATH,
  REQUEST_ID_HEADER,
  SERVER_QUEUE,
  SERVER_RESERVE,
  SHUTDOWN_TIMEOUT,
  TELEMETRY_SAMPLE,
  TELEMETRY_SERVICE_NAME,
} from '#config/defaults'
import { ASSETS_PREFIX } from '#config/defaults-assets'
import { isRequestId } from '#config/http'
import { sameSecret } from '#config/text'
import type { Observe } from '#config/timing'
import type { TlsPeer } from '#spec'
import { busy, Capacity, type CpuClock, watchCpu } from './capacity.ts'
import { type Compressor, compressor } from './compress.ts'
import { assertEnv } from './env.ts'
import { type Files, nodeFiles } from './files.ts'
import { redactNames, redactQuery } from './log.ts'
import { Metrics } from './metrics.ts'
import { type SlowEntry, slowEntry, timingAllowed, told, withServerTiming } from './observe.ts'
import { Exporter, nowNanos } from './otlp.ts'
import { type CpuProfiler, type Memory, type Profile, profileResponse } from './profile.ts'
import { clientAddress, readForwarded, validHost } from './proxy.ts'
import { serveStatic } from './static.ts'
import type {
  AppLike,
  CompressionOptions,
  ExecutionContext,
  LogEntry,
  Platform,
  ServeOptions,
} from './types.ts'
import { isUpgraded, type UpgradeWebSocket } from './websocket.ts'

/** The server, independent of any host: a fetch function plus drain state. Hosts wire it to sockets. */
export interface FyrqoServer {
  /** Handles one request. `remoteAddress` is the socket's peer, from the host. */
  fetch(request: Request, connection?: Connection): Promise<Response>
  /** Stops taking new work: health turns 503 and responses ask clients to close the connection. */
  drain(): void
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
  /** Runs the app's `onStop`, waiting at most `ms` milliseconds for it. */
  stop(ms: number): Promise<void>
}

/** What the host knows of a request's connection. */
export interface Connection {
  /** The client's address: the socket's peer, or what its PROXY protocol header named. */
  remoteAddress?: string | undefined
  /** The client certificate of a mutual-TLS connection, verified against `server.tls.clientCa`. */
  peer?: TlsPeer | undefined
  /** The request came to the admin listener (`server.admin`): only the internal endpoints answer there. */
  admin?: boolean | undefined
  upgradeWebSocket?: UpgradeWebSocket | undefined
  /** Lifts the host's idle timeout for this request, for a response that takes long to start (a CPU profile). */
  untimed?: (() => void) | undefined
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
  /** How the host reads its process's CPU time, for `reserve`; without it the reserve is off. */
  cpu?: CpuClock | undefined
  /** The cores this process may use: the machine's, over the number of workers. */
  cores?: number | undefined
  /** The admission state (tests set its limit by hand); made from `reserve` and `queue` by default. */
  capacity?: Capacity
  /** Where slow-request lines go (`profile.slow`): one JSON line on stderr by default. */
  slow?: (entry: SlowEntry) => void
}

class BodyTooLarge extends Error {}

function stageOf(): Stage {
  const s = readEnv(ENV_STAGE)
  return s === 'dev' || s === 'preview' ? s : 'production'
}

function feature<T extends object>(
  value: boolean | { dev?: boolean; preview?: boolean; production?: boolean } | T | undefined,
  stage: Stage,
): T | null {
  if (value === undefined || value === false) return null
  if (value === true) return {} as T
  const keys = Object.keys(value)
  if (keys.length && keys.every((k) => k === 'dev' || k === 'preview' || k === 'production'))
    return resolveEnv(value as { dev?: boolean }, stage, false) ? ({} as T) : null
  return value as T
}

/** `profile` as a server in `stage` runs it, with `FYRQO_PROFILE_TOKEN`'s value; null when off. */
export function profileOf(
  option: ServeOptions['profile'],
  stage: Stage,
  tokenSet: unknown,
): Profile | null {
  const on = feature<{ path?: string; heap?: boolean; cpuMaxSeconds?: number; slow?: number }>(
    option,
    stage,
  )
  if (!on) return null
  const token = typeof tokenSet === 'string' ? tokenSet : ''
  const open = token !== '' || stage === 'dev'
  return {
    path: on.path ?? PROFILE_PATH,
    token,
    heap: open,
    cpu: open,
    cpuMax: on.cpuMaxSeconds ?? PROFILE_CPU_MAX_SECONDS,
    timing: open,
    ...(typeof on.slow === 'number' ? { slow: on.slow } : {}),
  }
}

/** `server.compression`'s compressor: from the plugin's code; without it (a host made by hand), none, said once. */
function compressorOf(
  options: ServeOptions,
  settings: CompressionOptions,
): Pick<Compressor, 'compress'> | null {
  if (options.compress) return options.compress(settings)
  console.warn(
    "[fyrqo] server.compression is on, but the server was started without the compression() plugin's code: answers are not compressed",
  )
  return null
}

/** Normalizes a Fyrqo app, a WinterTC `{ fetch }` object or a plain handler into one call shape. */
export function toHandler(
  app: AppLike,
): (request: Request, platform: Platform) => Promise<Response> {
  if (typeof app === 'function') return async (r, p) => app(r, p)
  return async (r, p) => app.fetch(r, p.env, p.ctx)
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
  const files = internals.files ?? nodeFiles
  const host = internals.host ?? 'fetch'
  const stage = stageOf()
  // What hooks, jobs and `ctx.platform.env` read: the options' bindings over the process environment, as on Rust.
  const env = { ...processEnv(), ...options.env }
  const limit = options.limits?.bodyBytes ?? BODY_LIMIT
  const trust = options.trustProxy ?? false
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
      ? feature<{ path?: string; readyPath?: string }>(options.health, stage)
      : null
  const healthPath = health ? (health.path ?? HEALTH_PATH) : null
  const readyPath = health ? (health.readyPath ?? READY_PATH) : null
  const metricsOption =
    import.meta.fyrqoHostMetrics !== false
      ? feature<{ path?: string; buckets?: number[] }>(options.metrics, stage)
      : null
  const telemetry =
    import.meta.fyrqoHostTelemetry !== false
      ? feature<{
          endpoint?: string
          serviceName?: string
          headers?: Record<string, string>
          interval?: number
          batch?: number
          queue?: number
          sample?: number
        }>(options.telemetry, stage)
      : null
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
  const writeSlow = internals.slow ?? ((e: SlowEntry) => console.warn(JSON.stringify({ slow: e })))
  // The route is asked for only where it is used: nothing extra on a response nobody counts or logs.
  const wantsRoute = metrics !== null || telemetry !== null || logs !== null || slow !== undefined
  const write =
    logs?.write ??
    (logs?.format === 'text'
      ? (e: LogEntry) =>
          console.log(`${e.method} ${e.path} ${e.status} ${e.ms}ms${e.id ? ` ${e.id}` : ''}`)
      : (e: LogEntry) => console.log(JSON.stringify(e)))

  /** `server.admin`: the internal endpoints move to the admin listener. */
  const admin = options.admin !== undefined
  const reserve = options.reserve ?? SERVER_RESERVE
  const capacity =
    internals.capacity ??
    (reserve > 0 && internals.cpu ? new Capacity(reserve, options.queue ?? SERVER_QUEUE) : null)
  const unwatch =
    capacity && internals.cpu
      ? watchCpu(
          capacity,
          internals.cpu,
          internals.cores ?? 1,
          Math.max(1, options.reserveInterval ?? CAPACITY_INTERVAL),
        )
      : null
  const retryAfter = options.retryAfter ?? CAPACITY_RETRY_AFTER

  let draining = false
  let inflight = 0
  /** The timers the app's response cache arms (`revalidate.every`): cleared when the server drains. */
  const timers = new Set<ReturnType<typeof setTimeout>>()
  const timer = (ms: number, run: () => void): (() => void) => {
    if (draining) return () => {}
    const t = setTimeout(() => {
      timers.delete(t)
      run()
    }, ms)
    // Never what keeps the process running.
    const handle: unknown = t
    if (typeof handle === 'object' && handle !== null && 'unref' in handle) {
      const unref = handle.unref
      if (typeof unref === 'function') unref.call(handle)
    }
    timers.add(t)
    return () => {
      clearTimeout(t)
      timers.delete(t)
    }
  }
  const setting = (name: string): string | undefined => {
    const v = env[name] ?? readEnv(name)
    return typeof v === 'string' && v !== '' ? v : undefined
  }
  const exporter =
    import.meta.fyrqoHostTelemetry !== false && telemetry
      ? new Exporter({
          endpoint: setting(OTEL_ENDPOINT_ENV) ?? telemetry.endpoint ?? OTLP_ENDPOINT,
          serviceName:
            setting(OTEL_SERVICE_NAME_ENV) ?? telemetry.serviceName ?? TELEMETRY_SERVICE_NAME,
          headers: { ...telemetry.headers, ...otelHeaders(setting(OTEL_HEADERS_ENV)) },
          fetch: internals.fetch ?? fetch,
          batch: Math.max(1, telemetry.batch ?? OTLP_BATCH),
          queue: Math.max(1, telemetry.queue ?? OTLP_QUEUE),
          metrics: metrics
            ? () => ({ snapshot: metrics.snapshot(), inflight, start: metricsSince })
            : undefined,
        })
      : null
  if (import.meta.fyrqoHostTelemetry !== false && exporter) {
    const timer: unknown = setInterval(
      () => void exporter.flush(),
      telemetry?.interval ?? OTLP_INTERVAL,
    )
    // The sends never keep the process alive on their own (Node, Bun and Deno have `unref`).
    const unref: unknown =
      typeof timer === 'object' && timer !== null ? Reflect.get(timer, 'unref') : undefined
    if (typeof unref === 'function') Reflect.apply(unref, timer, [])
  }
  // `init` in `src/hooks.ts`: run once, now; readiness and every request wait for it. One that fails keeps the
  // instance out of rotation (503) instead of serving half started.
  let state: 'starting' | 'ready' | 'failed' = app.init ? 'starting' : 'ready'
  // `onStart` (RFC 0031 §5) running: the listeners are open, readiness says `starting` until it is done.
  let starting = false
  const initialized: Promise<void> = app.init
    ? Promise.resolve()
        .then(() => app.init?.(env))
        .then(
          () => {
            state = 'ready'
            startJobs()
          },
          (e) => {
            state = 'failed'
            console.error('[fyrqo] init failed:', e)
          },
        )
    : Promise.resolve().then(() => startJobs())
  // Background jobs (`src/jobs`): their runner starts once `init` has run, unless this server is HTTP only
  // (`--jobs off`), and stops when the server drains: running jobs get the shutdown timeout, then go back to the queue.
  let jobs: { stop(grace: number): Promise<void> } | undefined
  let jobsStopped: Promise<void> | undefined
  // They wait for `onStart` too (RFC 0031 §5), when the app has one: a job may use what it opened.
  let waitingFor = app.start ? 2 : 1
  const startJobs = (): void => {
    waitingFor--
    if (waitingFor > 0 || !app.jobs || draining) return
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
      waitUntil: (p: Promise<unknown>) => ctxFor().waitUntil(p),
      timer,
    })
  }
  const tasks = new Set<Promise<unknown>>()
  let waiters: (() => void)[] = []
  const settle = (): void => {
    if (inflight === 0 && tasks.size === 0) {
      for (const w of waiters) w()
      waiters = []
    }
  }

  const ctxFor = (upgradeWebSocket?: UpgradeWebSocket): ExecutionContext => ({
    ...(upgradeWebSocket ? { upgradeWebSocket } : {}),
    waitUntil(promise) {
      const p = Promise.resolve(promise)
        .catch((e) => console.error('[fyrqo] waitUntil task failed:', e))
        .finally(() => {
          tasks.delete(p)
          settle()
        })
      tasks.add(p)
    },
    passThroughOnException() {},
  })

  async function handle(
    request: Request,
    connection: Connection | undefined,
    trace: TraceContext | undefined,
    observe: Observe | undefined,
  ): Promise<{ response: Response; id: string | undefined; ip: string | undefined }> {
    const url = new URL(request.url)
    const upgrade = connection?.upgradeWebSocket
    let ip = connection?.remoteAddress
    let id: string | undefined
    if (trust !== false && trust !== 0) {
      const fwd = readForwarded(
        request.headers,
        trust,
        options.forwardedHeaders ?? FORWARDED_HEADERS,
      )
      ip = clientAddress(fwd, connection?.remoteAddress, trust)
      if (fwd.proto === 'http' || fwd.proto === 'https') url.protocol = `${fwd.proto}:`
      if (fwd.host && validHost(fwd.host)) {
        url.host = fwd.host
        // The URL host setter keeps the old port when the new host has none.
        if (!/:\d+$/.test(fwd.host)) url.port = ''
      }
      if (url.href !== request.url) request = new Request(url, request)
    }
    if (import.meta.fyrqoHostRequestId !== false && idHeader) {
      const incoming = trust !== false && trust !== 0 ? request.headers.get(idHeader) : null
      id = incoming && isRequestId(incoming) ? incoming : crypto.randomUUID()
    }
    const read = request.method === 'GET' || request.method === 'HEAD'
    // With an admin listener, the internal endpoints answer there only, and nothing else does.
    const internal = !admin || connection?.admin === true
    if (internal) {
      const answer = internalEndpoint(request, url, read, connection)
      if (answer) return { response: await answer, id, ip }
    }
    if (connection?.admin) return { response: notFound(), id, ip }

    // Past the internal endpoints, which answer at once: the reserve (RFC 0026).
    const peer = connection?.peer
    if (!capacity)
      return { response: await run(request, id, ip, upgrade, trace, observe, peer), id, ip }
    let admitted = capacity.admit()
    if (typeof admitted !== 'boolean') admitted = await admitted
    if (!admitted) return { response: busy(retryAfter), id, ip }
    try {
      return { response: await run(request, id, ip, upgrade, trace, observe, peer), id, ip }
    } finally {
      capacity.release()
    }
  }

  /** Health, readiness, the profile and the metrics: `undefined` when the request is for none of them. */
  function internalEndpoint(
    request: Request,
    url: URL,
    read: boolean,
    connection: Connection | undefined,
  ): Response | Promise<Response> | undefined {
    if (import.meta.fyrqoHostHealth !== false && healthPath && url.pathname === healthPath && read)
      return Response.json(
        { status: draining ? 'draining' : 'ok' },
        { status: draining ? 503 : 200, headers: { 'cache-control': 'no-store' } },
      )
    if (import.meta.fyrqoHostHealth !== false && readyPath && url.pathname === readyPath && read) {
      const status = draining ? 'draining' : starting ? 'starting' : state
      return Response.json(
        { status },
        { status: status === 'ready' ? 200 : 503, headers: { 'cache-control': 'no-store' } },
      )
    }
    if (import.meta.fyrqoHostProfile !== false && profile && url.pathname === profile.path && read)
      return profileResponse(request, url, profile, {
        runtime: host,
        memory: internals.memory,
        cpu: internals.profiler,
        untimed: connection?.untimed,
      })
    if (import.meta.fyrqoHostMetrics !== false && metrics && url.pathname === metricsPath && read) {
      const auth = request.headers.get('authorization') ?? ''
      // Not found rather than unauthorized: the endpoint does not say it is there.
      if (metricsToken && !sameSecret(auth, `Bearer ${metricsToken}`)) return notFound()
      return new Response(metrics.text(inflight), {
        headers: {
          'content-type': 'text/plain; version=0.0.4; charset=utf-8',
          'cache-control': 'no-store',
        },
      })
    }
    return undefined
  }

  /** Body limits, static files, then the app. */
  async function run(
    request: Request,
    id: string | undefined,
    ip: string | undefined,
    upgrade: UpgradeWebSocket | undefined,
    trace: TraceContext | undefined,
    observe: Observe | undefined,
    peer: TlsPeer | undefined,
  ): Promise<Response> {
    // Body size: refuse declared oversize bodies up front; count streamed ones as they are read.
    const declared = request.headers.get('content-length')
    if (declared !== null && Number(declared) > limit) return tooLarge(limit)
    let exceeded = false
    if (request.body && declared === null) {
      let seen = 0
      // A pull-based wrapper, not pipeThrough: a pipe left running after the error rejects
      // with nobody listening, which some hosts report as an unhandled rejection.
      const reader = request.body.getReader()
      const counted = new ReadableStream<Uint8Array>({
        async pull(controller) {
          const { done, value } = await reader.read()
          if (done) return controller.close()
          seen += value.byteLength
          if (seen > limit) {
            exceeded = true
            void reader.cancel().catch(() => {})
            controller.error(new BodyTooLarge(`Request body over ${limit} bytes`))
          } else controller.enqueue(value)
        },
        cancel(reason) {
          return reader.cancel(reason)
        },
      })
      request = new Request(request, { body: counted, duplex: 'half' } as RequestInit)
    }

    if (options.static) {
      const file = await serveStatic(request, options.static, files, (path) =>
        app.served ? app.served(path, { env }) : true,
      )
      if (file) return file
    }
    if (state !== 'ready') {
      await initialized
      if (state === 'failed')
        return Response.json(
          { status: 503, message: 'Service Unavailable' },
          { status: 503, headers: { 'retry-after': '5' } },
        )
    }
    const ctx = ctxFor(upgrade)
    const platform: Platform = {
      ...(upgrade ? { upgradeWebSocket: upgrade } : {}),
      env,
      ctx,
      waitUntil: (p) => ctx.waitUntil(p),
      timer,
      clientAddress: ip,
      requestId: id,
      trace,
      host,
      observe,
      ...(peer ? { tls: { peer } } : {}),
    }
    let response: Response
    try {
      response = await handler(request, platform)
    } catch (e) {
      if (exceeded || e instanceof BodyTooLarge) return tooLarge(limit)
      console.error('[fyrqo] unhandled error:', e)
      response = new Response('Internal Server Error', {
        status: 500,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      })
    }
    return exceeded ? tooLarge(limit) : response
  }

  return {
    get draining() {
      return draining
    },
    get inflight() {
      return inflight
    },
    drain() {
      draining = true
      for (const t of timers) clearTimeout(t)
      timers.clear()
      jobsStopped ??= jobs?.stop(options.shutdown?.timeout ?? SHUTDOWN_TIMEOUT)
    },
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
      if (!app.stop) return
      let timer: ReturnType<typeof setTimeout> | undefined
      const done = await Promise.race([
        app.stop().then(() => true),
        new Promise<false>((resolve) => {
          timer = setTimeout(() => resolve(false), ms)
        }),
      ])
      clearTimeout(timer)
      if (!done) console.error('[fyrqo] shutdown timeout: onStop did not finish in time')
    },
    idle() {
      return new Promise<void>((resolve) => {
        waiters.push(resolve)
        settle()
        // What is left goes to the collector before the process ends.
      }).then(async () => {
        await jobsStopped
        unwatch?.()
        return exporter?.flush()
      })
    },
    async fetch(request, connection) {
      const started = performance.now()
      const trace =
        import.meta.fyrqoHostTelemetry !== false && exporter
          ? traceFor(request.headers.get('traceparent'), sample)
          : undefined
      const startedAt = import.meta.fyrqoHostTelemetry !== false && trace ? nowNanos() : ''
      inflight++
      try {
        // Hosts build the URL from `Host`; one that is not a host leaves no URL to serve.
        if (!URL.canParse(request.url))
          return new Response('Bad Request: invalid Host header', {
            status: 400,
            headers: { 'content-type': 'text/plain; charset=utf-8' },
          })
        // `Server-Timing` for this request; the phases are measured for it, and for every request with `slow`.
        const timed = import.meta.fyrqoHostProfile !== false && timingAllowed(profile, request)
        const observe: Observe | undefined =
          wantsRoute || timed
            ? { route: wantsRoute, timing: timed || slow !== undefined }
            : undefined
        const { response: answered, id, ip } = await handle(request, connection, trace, observe)
        // An upgraded WebSocket: the host binding finishes the handshake with this object.
        if (isUpgraded(answered)) return answered
        const { response: raw, route, entries } = told(answered)
        if (
          (import.meta.fyrqoHostMetrics !== false || import.meta.fyrqoHostTelemetry !== false) &&
          metrics
        ) {
          const path = new URL(request.url).pathname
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
              (performance.now() - started) / 1000,
              raw.headers.get(CACHE_STATE_HEADER),
            )
        }
        let response = compression ? await compression.compress(request, raw, immutablePrefix) : raw
        if (id || draining)
          response = withHeaders(response, id && idHeader ? [[idHeader, id]] : [], draining)
        const ms = performance.now() - started
        if (import.meta.fyrqoHostProfile !== false && timed)
          response = withServerTiming(response, entries, ms)
        if (import.meta.fyrqoHostTelemetry !== false && exporter && trace) {
          const url = new URL(request.url)
          exporter.record({
            trace,
            // OpenTelemetry's HTTP conventions: `{method} {route}` when a route matched.
            name: route ? `${request.method} ${route}` : request.method,
            start: startedAt,
            end: nowNanos(),
            attributes: {
              'http.request.method': request.method,
              ...(route ? { 'http.route': route } : {}),
              'url.path': url.pathname,
              'url.scheme': url.protocol.slice(0, -1),
              'server.address': url.hostname,
              'http.response.status_code': raw.status,
              ...(ip ? { 'client.address': ip } : {}),
              ...(request.headers.get('user-agent')
                ? { 'user_agent.original': request.headers.get('user-agent') ?? '' }
                : {}),
            },
            error: raw.status >= 500,
          })
        }
        if (
          (import.meta.fyrqoHostProfile !== false || import.meta.fyrqoHostLogs !== false) &&
          redacted &&
          (logs || (slow !== undefined && ms > slow))
        ) {
          const url = new URL(request.url)
          const path = redactQuery(url.pathname + url.search, redacted)
          if (import.meta.fyrqoHostLogs !== false && logs)
            write({
              time: new Date().toISOString(),
              id,
              method: request.method,
              path,
              ...(route ? { route } : {}),
              status: response.status,
              ms: Math.round(ms * 10) / 10,
              ip,
              runtime: 'js',
              ...(trace ? { traceId: trace.traceId, spanId: trace.spanId } : {}),
            })
          if (import.meta.fyrqoHostProfile !== false && slow !== undefined && ms > slow) {
            const facts = { id, method: request.method, path, status: response.status }
            writeSlow(slowEntry(facts, route, entries, ms))
          }
        }
        return response
      } finally {
        inflight--
        settle()
      }
    },
  }
}

/** `OTEL_EXPORTER_OTLP_HEADERS`: `k=v,k2=v2`, values percent-encoded, as the OpenTelemetry specification writes it. */
function otelHeaders(value: string | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  for (const pair of (value ?? '').split(',')) {
    const at = pair.indexOf('=')
    if (at <= 0) continue
    const key = pair.slice(0, at).trim()
    const raw = pair.slice(at + 1).trim()
    try {
      out[key] = decodeURIComponent(raw)
    } catch {
      out[key] = raw
    }
  }
  return out
}

/** Not found rather than unauthorized or forbidden: what isn't served here doesn't say it exists. */
const notFound = (): Response => new Response('Not Found', { status: 404 })

function tooLarge(limit: number): Response {
  return Response.json(
    { status: 413, message: `Request body is larger than ${limit} bytes` },
    { status: 413, headers: { connection: 'close' } },
  )
}

function withHeaders(response: Response, set: [string, string][], close: boolean): Response {
  let out = response
  const apply = (r: Response): void => {
    for (const [k, v] of set) r.headers.set(k, v)
    if (close) r.headers.set('connection', 'close')
  }
  try {
    apply(out)
  } catch {
    out = new Response(response.body, response)
    apply(out)
  }
  return out
}
