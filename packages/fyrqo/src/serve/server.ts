import { readEnv, resolveEnv, type Stage } from '#config'
import {
  ASSETS_PREFIX,
  BODY_LIMIT,
  ENV_STAGE,
  HEALTH_PATH,
  REQUEST_ID_HEADER,
} from '#config/defaults'
import { type Compressor, compressor } from './compress.ts'
import { assertEnv } from './env.ts'
import { type Files, nodeFiles } from './files.ts'
import { redactNames, redactQuery } from './log.ts'
import { clientAddress, readForwarded, validHost } from './proxy.ts'
import { serveStatic } from './static.ts'
import type { AppLike, ExecutionContext, LogEntry, Platform, ServeOptions } from './types.ts'
import { isUpgraded, type UpgradeWebSocket } from './websocket.ts'

/** The server, independent of any host: a fetch function plus drain state. Hosts wire it to sockets. */
export interface FyrqoServer {
  /** Handles one request. `remoteAddress` is the socket's peer, from the host. */
  fetch(
    request: Request,
    connection?: {
      remoteAddress?: string | undefined
      upgradeWebSocket?: UpgradeWebSocket | undefined
    },
  ): Promise<Response>
  /** Stops taking new work: health turns 503 and responses ask clients to close the connection. */
  drain(): void
  readonly draining: boolean
  /** Requests being handled right now. */
  readonly inflight: number
  /** Resolves when no request is in flight and every `waitUntil` task has settled. */
  idle(): Promise<void>
}

export interface ServerInternals {
  /** How files are read: `node:fs` by default; the Bun host uses `Bun.file`. */
  files?: Files
  /** `bun`, `node`, `deno` or `fetch`. */
  host?: string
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

/** Normalizes a Fyrqo app, a WinterTC `{ fetch }` object or a plain handler into one call shape. */
export function toHandler(
  app: AppLike,
): (request: Request, platform: Platform) => Promise<Response> {
  if (typeof app === 'function') return async (r, p) => app(r, p)
  return async (r, p) => app.fetch(r, p.env, p.ctx)
}

export function createServer(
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
  const env = options.env ?? {}
  const limit = options.limits?.bodyBytes ?? BODY_LIMIT
  const trust = options.trustProxy ?? false
  const compression: Compressor | null =
    options.compression === false || options.compression?.enabled === false
      ? null
      : compressor(options.compression || {})
  const immutablePrefix = options.static?.immutablePrefix ?? ASSETS_PREFIX
  const idOption = options.requestId
  const idHeader = idOption
    ? ((typeof idOption === 'object' ? idOption.header : undefined) ?? REQUEST_ID_HEADER)
    : null
  const health = feature<{ path?: string }>(options.health, stage)
  const healthPath = health ? (health.path ?? HEALTH_PATH) : null
  const logs = feature<{
    format?: 'json' | 'text'
    redact?: string[]
    write?: (e: LogEntry) => void
  }>(options.logs, stage)
  const redacted = redactNames(logs?.redact)
  const write =
    logs?.write ??
    (logs?.format === 'text'
      ? (e: LogEntry) =>
          console.log(`${e.method} ${e.path} ${e.status} ${e.ms}ms${e.id ? ` ${e.id}` : ''}`)
      : (e: LogEntry) => console.log(JSON.stringify(e)))

  let draining = false
  let inflight = 0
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
    remote: string | undefined,
    upgrade?: UpgradeWebSocket,
  ): Promise<{ response: Response; id: string | undefined; ip: string | undefined }> {
    const url = new URL(request.url)
    let ip = remote
    let id: string | undefined
    if (trust !== false) {
      const fwd = readForwarded(request.headers)
      ip = clientAddress(fwd, remote, trust)
      if (fwd.proto === 'http' || fwd.proto === 'https') url.protocol = `${fwd.proto}:`
      if (fwd.host && validHost(fwd.host)) {
        url.host = fwd.host
        // The URL host setter keeps the old port when the new host has none.
        if (!/:\d+$/.test(fwd.host)) url.port = ''
      }
      if (url.href !== request.url) request = new Request(url, request)
    }
    if (idHeader) {
      const incoming = trust !== false ? request.headers.get(idHeader) : null
      id = incoming && /^[\w.:-]{1,128}$/.test(incoming) ? incoming : crypto.randomUUID()
    }
    if (
      healthPath &&
      url.pathname === healthPath &&
      (request.method === 'GET' || request.method === 'HEAD')
    )
      return {
        response: Response.json(
          { status: draining ? 'draining' : 'ok' },
          { status: draining ? 503 : 200, headers: { 'cache-control': 'no-store' } },
        ),
        id,
        ip,
      }

    // Body size: refuse declared oversize bodies up front; count streamed ones as they are read.
    const declared = request.headers.get('content-length')
    if (declared !== null && Number(declared) > limit) return { response: tooLarge(limit), id, ip }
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
      const file = await serveStatic(request, options.static, files)
      if (file) return { response: file, id, ip }
    }
    const ctx = ctxFor(upgrade)
    const platform: Platform = {
      ...(upgrade ? { upgradeWebSocket: upgrade } : {}),
      env,
      ctx,
      waitUntil: (p) => ctx.waitUntil(p),
      clientAddress: ip,
      requestId: id,
      host,
    }
    let response: Response
    try {
      response = await handler(request, platform)
    } catch (e) {
      if (exceeded || e instanceof BodyTooLarge) return { response: tooLarge(limit), id, ip }
      console.error('[fyrqo] unhandled error:', e)
      response = new Response('Internal Server Error', {
        status: 500,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      })
    }
    if (exceeded) return { response: tooLarge(limit), id, ip }
    return { response, id, ip }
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
    },
    idle() {
      return new Promise<void>((resolve) => {
        waiters.push(resolve)
        settle()
      })
    },
    async fetch(request, connection) {
      const started = performance.now()
      inflight++
      try {
        // Hosts build the URL from `Host`; one that is not a host leaves no URL to serve.
        if (!URL.canParse(request.url))
          return new Response('Bad Request: invalid Host header', {
            status: 400,
            headers: { 'content-type': 'text/plain; charset=utf-8' },
          })
        const {
          response: raw,
          id,
          ip,
        } = await handle(request, connection?.remoteAddress, connection?.upgradeWebSocket)
        // An upgraded WebSocket: the host binding finishes the handshake with this object.
        if (isUpgraded(raw)) return raw
        let response = compression ? await compression.compress(request, raw, immutablePrefix) : raw
        if (id || draining)
          response = withHeaders(response, id && idHeader ? [[idHeader, id]] : [], draining)
        if (logs) {
          const url = new URL(request.url)
          write({
            time: new Date().toISOString(),
            id,
            method: request.method,
            path: redactQuery(url.pathname + url.search, redacted),
            status: response.status,
            ms: Math.round((performance.now() - started) * 10) / 10,
            ip,
            runtime: 'js',
          })
        }
        return response
      } finally {
        inflight--
        settle()
      }
    },
  }
}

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
