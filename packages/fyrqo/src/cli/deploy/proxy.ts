import { chmodSync, existsSync, lstatSync, readFileSync, unlinkSync } from 'node:fs'
import { createConnection, createServer, isIP, type Socket } from 'node:net'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import * as d from '#config/all-defaults'
import { isRecord } from '#config/guards'
import type { ProxyEndpoint, ServiceProxy } from '../resource-options.ts'
import type { Change, Plan, Slot } from './engine.ts'
import { persist } from './files.ts'

function endpoint(value: ProxyEndpoint | undefined) {
  const host = typeof value === 'object' ? (value.host ?? d.PROXY_HOST) : d.PROXY_HOST
  const port = typeof value === 'object' ? value.port : value
  if (!port || !Number.isSafeInteger(port) || port < 1 || port > 65535 || !isIP(host))
    throw new Error('Proxy endpoints require an IP address and a valid port')
  return { host, port }
}

export function proxyOptions(value: ServiceProxy) {
  const listen = endpoint(value.listen),
    blue = endpoint(value.blue),
    green = endpoint(value.green)
  if (
    listen.port === blue.port ||
    listen.port === green.port ||
    (blue.port === green.port && blue.host === green.host)
  )
    throw new Error('Use a distinct proxy listen port and two different backend endpoints')
  if ([blue, green].some((e) => e.host === '0.0.0.0' || e.host === '::'))
    throw new Error('Proxy backends need a specific address')
  return { ...value, listen, blue, green }
}

interface Route {
  slot: Slot
  revision: string
  generation: number
}

export function parseRoute(value: unknown): Route {
  if (
    !isRecord(value) ||
    (value.slot !== 'blue' && value.slot !== 'green') ||
    typeof value.revision !== 'string' ||
    !/^([a-f0-9]{40}|[a-f0-9]{64})$/.test(value.revision) ||
    typeof value.generation !== 'number' ||
    !Number.isSafeInteger(value.generation) ||
    value.generation < 0
  )
    throw new Error('Invalid proxy state')
  return { slot: value.slot, revision: value.revision, generation: value.generation }
}

function matches(a: Route, b: Route) {
  return a.slot === b.slot && a.generation === b.generation && a.revision === b.revision
}

type Options = ReturnType<typeof proxyOptions>

// Pin a connection only once. Pipe applies backpressure in both directions and passes TLS unchanged.
function forward(
  client: Socket,
  slot: Slot,
  counts: Record<Slot, number>,
  options: Options,
  plan: Pick<Plan, 'timeout' | 'drainTimeout'>,
) {
  counts[slot]++
  client.setNoDelay(true).setKeepAlive(true)
  const backend = createConnection({ ...options[slot], allowHalfOpen: true })
  backend.setNoDelay(true).setKeepAlive(true)
  const close = () => {
    backend.destroy()
    client.destroy()
  }
  let timer = setTimeout(close, options.connectTimeout ?? plan.timeout)
  // A peer can leave its write half open indefinitely after receiving the complete reply.
  backend.once('end', () => {
    clearTimeout(timer)
    timer = setTimeout(close, plan.drainTimeout)
    client.once('finish', close)
  })
  backend.once('connect', () => {
    clearTimeout(timer)
    if (options.idleTimeout) backend.setTimeout(options.idleTimeout, close)
  })
  client.once('error', close)
  backend.once('error', close)
  client.once('close', () => {
    clearTimeout(timer)
    backend.destroy()
    counts[slot]--
  })
  backend.once('close', () => {
    if (!backend.readableEnded) close()
  })
  client.pipe(backend)
  backend.pipe(client)
}

function proxyPath(dir: string) {
  if (process.platform === 'win32' || (lstatSync(dir).mode & 0o077) !== 0)
    throw new Error('The proxy requires a private operator directory (mode 0700) and Unix sockets')
  const socket = join(dir, 'proxy.sock')
  if (Buffer.byteLength(socket) > 100)
    throw new Error('Choose a shorter operator path for the proxy socket')
  return socket
}

/** One foreground proxy per app. Only the private local control socket can change its active route. */
// Reclaim only the same dead socket we probed. An occupied path or an ambiguous result
// can belong to a running operator and must never be unlinked.
async function checkControlSocket(path: string, timeout: number) {
  const before = lstatSync(path, { throwIfNoEntry: false })
  if (!before) return
  const occupied = new Error('Proxy socket already exists. Verify its owner before restarting.')
  if (!before.isSocket()) throw occupied
  const stale = await new Promise<boolean>((resolve) => {
    const probe = createConnection(path)
    const done = (unused: boolean) => {
      clearTimeout(timer)
      probe.destroy()
      resolve(unused)
    }
    const timer = setTimeout(() => done(false), timeout)
    probe.once('connect', () => done(false))
    probe.once('error', (error) => done('code' in error && error.code === 'ECONNREFUSED'))
  })
  const current = lstatSync(path, { throwIfNoEntry: false })
  if (!current) return
  if (!stale || !current.isSocket() || before.ino !== current.ino || before.dev !== current.dev)
    throw occupied
  unlinkSync(path)
}

function drain(server: ReturnType<typeof createServer>, clients: Set<Socket>, timeout: number) {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      for (const client of clients) client.destroy()
    }, timeout)
    server.close(() => {
      clearTimeout(timer)
      resolve()
    })
  })
}

export async function serveProxy(dir: string, plan: Plan, initial: Route, pending?: Route) {
  const options = plan.proxy
  if (!options) throw new Error('Set deploy.proxy with listen, blue and green endpoints')
  const socket = proxyPath(dir)
  await checkControlSocket(socket, plan.timeout)
  const file = join(dir, 'route.json')
  let current = parseRoute(initial)
  if (existsSync(file)) {
    const saved = parseRoute(JSON.parse(readFileSync(file, 'utf8')))
    if (!matches(saved, current) && !(pending && matches(saved, pending)))
      throw new Error('Stored proxy route disagrees with operator')
    current = saved
  } else persist(file, JSON.stringify(current))
  const counts = { blue: 0, green: 0 }
  const clients = new Set<Socket>()
  const server = createServer({ allowHalfOpen: true }, (client) => {
    clients.add(client)
    client.once('close', () => clients.delete(client))
    forward(client, current.slot, counts, options, plan)
  })
  if (options.maxConnections) server.maxConnections = options.maxConnections
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(options.listen, () => {
      server.off('error', reject)
      resolve()
    })
  })
  let stopping: Promise<void> | undefined
  let uncertain = false
  function status() {
    if (uncertain || stopping) throw new Error('Proxy unavailable')
    return Response.json({
      ...current,
      counts,
      service: plan.service,
      target: plan.target,
      proxy: options,
    })
  }
  function startAdmin() {
    const admin = Bun.serve({
      unix: socket,
      maxRequestBodySize: 4096,
      async fetch(req) {
        try {
          if (req.method === 'GET') return status()
          if (req.method !== 'POST') return new Response(null, { status: 405 })
          const data: unknown = await req.json()
          if (
            !isRecord(data) ||
            data.service !== plan.service ||
            data.target !== plan.target ||
            !isDeepStrictEqual(data.proxy, options)
          )
            throw new Error()
          const before = parseRoute(data.before),
            next = parseRoute(data.next)
          if (
            stopping ||
            uncertain ||
            !matches(before, current) ||
            next.generation !== before.generation + 1 ||
            next.slot === before.slot ||
            next.revision === before.revision ||
            counts[next.slot] !== 0
          )
            throw new Error()
          // A failed fsync may mean the route is already durable. Hold both slots until reconciliation.
          uncertain = true
          persist(file, JSON.stringify(next))
          current = next
          uncertain = false
          return status()
        } catch {
          return new Response(null, { status: 409 })
        }
      },
    })
    try {
      chmodSync(socket, 0o600)
    } catch (error) {
      void admin.stop(true)
      throw error
    }
    return admin
  }
  try {
    const admin = startAdmin()
    return {
      async stop() {
        stopping ??= Promise.all([
          admin.stop(true),
          drain(server, clients, plan.drainTimeout),
        ]).then(() => {})
        return stopping
      },
    }
  } catch (error) {
    await drain(server, clients, 0)
    throw error
  }
}

/** Control operations run outside the data path. Reject replies from another deployment or generation. */
export async function proxyRequest(
  dir: string,
  plan: Plan,
  change?: Change,
  timeout = plan.timeout,
) {
  const unix = proxyPath(dir)
  const res = await fetch('http://localhost/', {
    unix,
    signal: AbortSignal.timeout(timeout),
    redirect: 'error',
    keepalive: false,
    ...(change
      ? {
          method: 'POST',
          body: JSON.stringify({
            service: plan.service,
            target: plan.target,
            proxy: plan.proxy,
            before: {
              slot: change.from,
              revision: change.previous,
              generation: change.generation - 1,
            },
            next: { slot: change.to, revision: change.revision, generation: change.generation },
          }),
        }
      : {}),
  })
  if (!res.ok) throw new Error('Proxy refused the operation. Check the active slot and generation.')
  const data: unknown = await res.json()
  if (
    !isRecord(data) ||
    data.service !== plan.service ||
    data.target !== plan.target ||
    !isDeepStrictEqual(data.proxy, plan.proxy) ||
    !isRecord(data.counts)
  )
    throw new Error('Mismatched proxy service, target or configuration')
  const { blue, green } = data.counts
  if (
    typeof blue !== 'number' ||
    typeof green !== 'number' ||
    !Number.isSafeInteger(blue) ||
    !Number.isSafeInteger(green) ||
    blue < 0 ||
    green < 0
  )
    throw new Error('Invalid proxy connection counts')
  return { ...parseRoute(data), counts: { blue, green } }
}

export function checkRoute(route: Route, change: Change) {
  const promoted = route.slot === change.to
  if (
    route.generation !== (promoted ? change.generation : change.generation - 1) ||
    route.revision !== (promoted ? change.revision : change.previous)
  )
    throw new Error('Proxy generation or revision changed')
  return promoted
}

export async function waitForDrain(dir: string, change: Change) {
  const deadline = performance.now() + change.drainTimeout
  while (performance.now() < deadline) {
    const remaining = Math.ceil(deadline - performance.now())
    const route = await proxyRequest(dir, change, undefined, Math.max(1, remaining))
    if (!checkRoute(route, change)) throw new Error('Proxy no longer serves the promoted release')
    if (!route.counts[change.from]) return
    await delay(Math.min(100, Math.max(0, deadline - performance.now())))
  }
  throw new Error('Old connections remain open. Resume with deploy recover after draining.')
}
