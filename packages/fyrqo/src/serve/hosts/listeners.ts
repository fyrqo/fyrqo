/**
 * The Node host's sockets (RFC 0031 §4): one HTTP (or HTTPS) server per listen address, a `node:net` server in front
 * of each when `proxyProtocol` reads a PROXY header first, and the admin listener. Bun runs this too when it needs
 * what `Bun.serve` can't do (client certificates, PROXY headers).
 */
import cluster from 'node:cluster'
import { lstatSync, unlinkSync } from 'node:fs'
import { createServer as createHttpServer, Server as HttpServer } from 'node:http'
import {
  constants,
  createSecureServer,
  type Http2SecureServer,
  type Http2Session,
} from 'node:http2'
import {
  createConnection,
  createServer as createNetServer,
  type Server,
  type Socket,
} from 'node:net'
import { LIMIT_UNREAD_BYTES, SHUTDOWN_LOOK } from '#config/defaults'
import { LISTEN_BACKLOG, LISTEN_SOCKETS, LISTEN_SOCKETS_NODE } from '#config/defaults-hosts'
import type { TlsPeer } from '#spec'
import type { Deployed } from '../args.ts'
import { concat } from '../der.ts'
import { type Address, addressText } from '../listen.ts'
import { parseProxyHeader } from '../proxy-protocol.ts'
import type { Connection, FyrqoServer } from '../server.ts'
import type { TlsMaterial } from '../tls.ts'
import { peerOf } from '../x509.ts'
import type { ConnectionLimit } from './connections.ts'
import type { NodeRequest, NodeResponse } from './node.ts'

type Listener = (req: NodeRequest, res: NodeResponse) => void

/** A request's socket as the listener sees it: a `node:net` socket, a TLS one, or HTTP/2's stand-in for it. */
type SocketLike = { remoteAddress?: string | undefined; localAddress?: string | undefined }

/** What a PROXY header named, by the socket it came on (the TCP socket, under any TLS one). */
const proxied = new WeakMap<object, { address: string } | null>()
/** A connection's verified client certificate, read once per connection. */
const peers = new WeakMap<object, Promise<TlsPeer | undefined>>()

/** The TCP socket under a TLS socket, or HTTP/2's stand-in for one (Node and Bun keep it as `_parent`). */
const tcpOf = (socket: object): unknown => Reflect.get(socket, '_parent')

/** The client address: the PROXY header's, else the socket's peer. */
function clientOf(socket: SocketLike): string | undefined {
  const own = proxied.get(socket)
  const under = tcpOf(socket)
  const named =
    own ?? (typeof under === 'object' && under !== null ? proxied.get(under) : undefined)
  return named?.address ?? socket.remoteAddress
}

/** The verified client certificate of this connection (mutual TLS), or `undefined`. */
function peerFor(key: object, socket: SocketLike): Promise<TlsPeer | undefined> {
  let known = peers.get(key)
  if (!known) {
    const authorized = Reflect.get(socket, 'authorized') === true
    const get: unknown = Reflect.get(socket, 'getPeerCertificate')
    const cert: unknown =
      authorized && typeof get === 'function' ? Reflect.apply(get, socket, [false]) : undefined
    const raw: unknown =
      typeof cert === 'object' && cert !== null ? Reflect.get(cert, 'raw') : undefined
    known =
      raw instanceof Uint8Array ? peerOf(raw).catch(() => undefined) : Promise.resolve(undefined)
    peers.set(key, known)
  }
  return known
}

/** A request as `node:http` and `node:http2` give it, as far as the connection goes. */
export interface ConnectionRequest {
  socket: SocketLike
  stream?: { session?: object | undefined } | undefined
}

/** How a request's connection is described to the server: its client address, and its certificate with `clientCa`. */
export function connectionOf(
  tls?: TlsMaterial | undefined,
  limit?: ConnectionLimit,
): (req: ConnectionRequest) => Connection | Promise<Connection> {
  return (req) => {
    const remoteAddress = clientOf(req.socket)
    // The peer of a Unix socket has no address either, but there is no own one then.
    if (remoteAddress === undefined && req.socket.localAddress !== undefined) return { gone: true }
    if (limit?.refuses(req.socket)) return { remoteAddress, over: true }
    if (!tls?.clientCa) return { remoteAddress }
    // HTTP/2's requests share their session; HTTP/1.1's their socket.
    const key = req.stream?.session ?? req.socket
    return peerFor(key, req.socket).then((peer) => ({ remoteAddress, peer }))
  }
}

/**
 * Reads the PROXY header off a new connection, then hands it to `http` with what came after it. A connection
 * without a valid header, or slower than `timeout` to send it, is closed.
 */
function acceptProxied(http: { emit(event: 'connection', s: Socket): boolean }, timeout: number) {
  return (socket: Socket): void => {
    socket.on('error', () => socket.destroy())
    let seen = new Uint8Array(0)
    const timer = setTimeout(() => socket.destroy(), timeout)
    const done = (): void => {
      clearTimeout(timer)
      socket.off('readable', onReadable)
    }
    const onReadable = (): void => {
      for (let chunk: unknown = socket.read(); chunk !== null; chunk = socket.read())
        if (chunk instanceof Uint8Array) seen = concat([seen, chunk])
      const header = parseProxyHeader(seen)
      if (header.state === 'incomplete') return
      done()
      if (header.state === 'invalid') return void socket.destroy()
      proxied.set(socket, header.source ? { address: header.source.address } : null)
      const rest = seen.subarray(header.length)
      if (rest.length > 0) socket.unshift(Buffer.from(rest))
      http.emit('connection', socket)
    }
    socket.on('readable', onReadable)
    socket.once('close', () => clearTimeout(timer))
  }
}

/** Whether no server answers any more on the Unix socket at `path`. */
const abandoned = (path: string): Promise<boolean> =>
  new Promise((resolve) => {
    const asking = createConnection(path, () => {
      asking.destroy()
      resolve(false)
    })
    asking.once('error', (e) => resolve(Reflect.get(e, 'code') === 'ECONNREFUSED'))
  })

/**
 * Removes the files of the Unix sockets among `addresses` that a server left when it did not stop cleanly, or the bind
 * would find the path taken. The socket of a server that still answers stays, and the bind fails as for a taken port.
 */
export async function clearSocketFiles(addresses: readonly Address[]): Promise<void> {
  for (const address of addresses) {
    if (address.kind !== 'unix') continue
    try {
      if (lstatSync(address.path).isSocket() && (await abandoned(address.path)))
        unlinkSync(address.path)
    } catch {
      // Not there: nothing to clear.
    }
  }
}

/** Whether this Node knows `reusePort`, and the system spreads connections over the sockets that share a port. */
const SHARES_PORTS =
  process.platform === 'linux' &&
  !('Bun' in globalThis) &&
  atLeast(process.versions.node, LISTEN_SOCKETS_NODE)

function atLeast(version: string, least: string): boolean {
  const [major = 0, minor = 0] = version.split('.').map(Number)
  const [leastMajor = 0, leastMinor = 0] = least.split('.').map(Number)
  return major > leastMajor || (major === leastMajor && minor >= leastMinor)
}

/**
 * Whether this process opens sockets of its own for the port, which others may share. Workers that let the system pick
 * the port get one from their supervisor, so that they all have the same.
 */
const sharesPort = (address: Address): boolean =>
  SHARES_PORTS && address.kind === 'tcp' && (address.port !== 0 || !cluster.isWorker)

/** Opens `server` on `address`; an address it can't open stops the start, naming it. */
export async function listenOn(
  server: Server,
  address: Address,
  shared = sharesPort(address),
): Promise<void> {
  await clearSocketFiles([address])
  return new Promise<void>((resolve, reject) => {
    const failed = (e: Error): void =>
      reject(new Error(`[fyrqo] can't listen on ${addressText(address)}: ${e.message}`))
    server.once('error', failed)
    const options =
      address.kind === 'unix'
        ? { path: address.path }
        : {
            port: address.port,
            host: address.host,
            ipv6Only: address.v6Only ?? false,
            reusePort: shared,
          }
    server.listen({ ...options, backlog: LISTEN_BACKLOG }, () => {
      server.off('error', failed)
      resolve()
    })
  })
}

/**
 * Asks for each port alone, before it is opened to be shared: that would share it with another server of this user as
 * well, and each of the two would get a part of the visitors. One that is taken stops the start.
 */
export async function refuseTaken({ addresses, admin, host }: Deployed): Promise<void> {
  if (!SHARES_PORTS) return
  const own: Address[] = admin ? [{ kind: 'tcp', host: admin.host ?? host, port: admin.port }] : []
  for (const address of [...addresses, ...own]) {
    if (address.kind === 'unix') continue
    const probe = createNetServer()
    await listenOn(probe, address, false)
    await new Promise((closed) => probe.close(closed))
  }
}

/** Where `server` listens now: its address with the port it got (`:0` picks one). */
export function boundText(server: Server, address: Address): string {
  const info = server.address()
  if (address.kind === 'unix' || info === null || typeof info === 'string')
    return addressText(address)
  return addressText({ ...address, port: info.port })
}

/** One HTTP server with every connection it took, so a stop can end them. */
export interface Front {
  http: HttpServer | Http2SecureServer
  /** The same server, when it is the TLS one: its certificate is replaced on a renewal. */
  secure?: Http2SecureServer
  /** The `node:net` servers in front: more sockets for its port, and those that read PROXY headers. */
  nets: Server[]
  sessions: Set<Http2Session>
  sockets: Set<Socket>
}

/** The HTTP (or HTTPS) server for one listen address, or for every PROXY one. `unread`: `limits.unreadBytes`. */
export function makeFront(
  tls: TlsMaterial | undefined,
  listener: Listener,
  unread: number = LIMIT_UNREAD_BYTES,
): Front {
  // Leave other protocols to HTTP, including requests with a body.
  const upgrades = {
    shouldUpgradeCallback: (request: { headers: { upgrade?: string | undefined } }) =>
      request.headers.upgrade?.toLowerCase() === 'websocket',
  }
  const secure = tls
    ? createSecureServer(
        {
          ...upgrades,
          allowHTTP1: true,
          settings: { initialWindowSize: unread },
          cert: tls.cert,
          key: tls.key,
          // Mutual TLS: ask every client; `require` refuses the handshake without a certificate the CA signed.
          ...(tls.clientCa
            ? {
                ca: tls.clientCa,
                requestCert: true,
                rejectUnauthorized: tls.clientCert === 'require',
              }
            : {}),
        },
        listener,
      )
    : undefined
  const http = secure ?? createHttpServer(upgrades, listener)
  const front: Front = { http, nets: [], sessions: new Set(), sockets: new Set() }
  if (secure) {
    front.secure = secure
    secure.on('session', (session: Http2Session) => {
      // The setting is for one request, and this for all of the connection.
      session.setLocalWindowSize(unread)
      front.sessions.add(session)
      session.once('close', () => front.sessions.delete(session))
    })
    secure.on('secureConnection', (socket: Socket) => {
      // It comes again when a request on it offers another protocol (`withoutUpgrade`).
      if (front.sockets.has(socket)) return
      front.sockets.add(socket)
      socket.once('close', () => front.sockets.delete(socket))
    })
  }
  return front
}

/**
 * One HTTP/2 connection's limits in milliseconds (0: none), which Node has for HTTP/1.1 only: how long it may be
 * silent without a request (`idle`), and while the app waits for more of a request's body (`body`).
 */
export function limitSession(session: Http2Session, idle: number, body: number): void {
  let open = 0
  /** The time was up while a request was open: it starts again once none is. */
  let late = false
  session.on('stream', (stream) => {
    open++
    stream.once('close', () => {
      open--
      if (open > 0 || !late) return
      late = false
      session.setTimeout(idle)
    })
    if (stream.endAfterHeaders) return
    const silent = (): void => {
      if (stream.state.remoteClose) return
      if (stream.readableFlowing) stream.close(constants.NGHTTP2_CANCEL)
      else stream.setTimeout(body, silent)
    }
    stream.setTimeout(body, silent)
  })
  session.setTimeout(idle)
  session.on('timeout', () => {
    if (open === 0) session.destroy()
    else late = true
  })
}

/**
 * Opens `address` for `front`, and gives the servers that listen, the first of them with the port. `proxyTimeout` is the
 * longest that one waits for the PROXY header, when there is one to read first. `throughNet`: the HTTP server itself
 * can't open this address.
 *
 * Node takes one new connection from each socket in a turn of its event loop, and with many visitors at once a turn is
 * long. New ones waited for seconds behind a single socket, so there are several where the system shares a port.
 */
export async function openFront(
  front: Front,
  address: Address,
  proxyTimeout: number | undefined,
  throughNet = proxyTimeout !== undefined,
): Promise<Server[]> {
  const { http, nets } = front
  const before = (): Server => {
    // As the HTTP server makes its own.
    const options = { allowHalfOpen: http instanceof HttpServer, noDelay: true }
    const net = createNetServer(
      options,
      proxyTimeout === undefined
        ? (socket: Socket) => http.emit('connection', socket)
        : acceptProxied(http, proxyTimeout),
    )
    nets.push(net)
    return net
  }
  // An HTTP server that never listens itself: what it does when it starts to (tracking its connections, for the
  // header and request timeouts and for closing idle ones) runs now.
  if (throughNet && nets.length === 0) http.emit('listening')
  const first = throughNet ? before() : http
  await listenOn(first, address)
  const all = [first]
  const info = first.address()
  if (sharesPort(address) && address.kind === 'tcp' && info !== null && typeof info === 'object')
    while (all.length < LISTEN_SOCKETS) {
      const net = before()
      await listenOn(net, { ...address, port: info.port })
      all.push(net)
    }
  return all
}

/** The admin listener (`server.admin`): plain HTTP, internal endpoints only. */
export async function adminFront(
  server: FyrqoServer,
  admin: NonNullable<Deployed['admin']>,
  host: string,
  listener: (server: FyrqoServer) => Listener,
): Promise<HttpServer> {
  const http = createHttpServer(listener(server))
  await listenOn(http, { kind: 'tcp', host: admin.host ?? host, port: admin.port })
  return http
}

/** The admin listener's address, as a URL. */
export function adminUrl(admin: Server): URL {
  const info = admin.address()
  const port = info !== null && typeof info === 'object' ? info.port : 0
  const host = info !== null && typeof info === 'object' ? info.address : 'localhost'
  const shown = host === '0.0.0.0' || host === '::' ? 'localhost' : host
  return new URL(`http://${shown.includes(':') ? `[${shown}]` : shown}:${port}/`)
}

/** Stops the admin listener: no new connections, idle ones closed; resolves once the rest have ended. */
export function closeAdmin(admin: HttpServer): Promise<void> {
  return new Promise<void>((resolve) => {
    admin.close(() => resolve())
    admin.closeIdleConnections()
  })
}

/** Stops a front: no new connections; resolves once the open ones have ended. */
export async function closeFront(front: Front): Promise<void> {
  const closed = (s: Server): Promise<void> =>
    new Promise<void>((resolve) => s.close(() => resolve()))
  // The `node:net` servers count the connections they handed over; the HTTP server alone would not wait for them.
  const done = Promise.all([closed(front.http), ...front.nets.map(closed)])
  for (const session of front.sessions) session.close()
  const { http } = front
  const closeIdle = (): void => {
    if (http instanceof HttpServer) http.closeIdleConnections()
  }
  closeIdle()
  // An answer that began before the stop promised to keep its connection, which is idle when that answer has ended.
  const again = setInterval(closeIdle, SHUTDOWN_LOOK)
  await done
  clearInterval(again)
}

/** Ends every connection of a front at once (past the shutdown timeout). */
export function destroyFront(front: Front): void {
  for (const socket of front.sockets) socket.destroy()
  if (front.http instanceof HttpServer) front.http.closeAllConnections()
}
