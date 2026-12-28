/**
 * The Node host's sockets (RFC 0031 §4): one HTTP (or HTTPS) server per listen address, a `node:net` server in front
 * of each when `proxyProtocol` reads a PROXY header first, and the admin listener. Bun runs this too when it needs
 * what `Bun.serve` can't do (client certificates, PROXY headers).
 */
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
import { LISTEN_BACKLOG } from '#config/defaults-hosts'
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

/** Opens `server` on `address`; an address it can't open stops the start, naming it. */
export async function listenOn(server: Server, address: Address): Promise<void> {
  await clearSocketFiles([address])
  return new Promise<void>((resolve, reject) => {
    const failed = (e: Error): void =>
      reject(new Error(`[fyrqo] can't listen on ${addressText(address)}: ${e.message}`))
    server.once('error', failed)
    const options =
      address.kind === 'unix'
        ? { path: address.path }
        : { port: address.port, host: address.host, ipv6Only: address.v6Only ?? false }
    server.listen({ ...options, backlog: LISTEN_BACKLOG }, () => {
      server.off('error', failed)
      resolve()
    })
  })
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
  /** The `node:net` servers in front, when they read PROXY headers. */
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
 * Puts a `node:net` server in front of `front` on `address`: one that reads a PROXY header first when `proxyTimeout`
 * is given (the longest it waits for it), or one that hands every connection over as it comes.
 */
export async function netFront(
  front: Front,
  address: Address,
  proxyTimeout: number | undefined,
): Promise<Server> {
  // The HTTP server never listens itself: what it does when it starts to (tracking its connections, for the
  // header and request timeouts and for closing idle ones) runs now.
  if (front.nets.length === 0) front.http.emit('listening')
  const net = createNetServer(
    proxyTimeout === undefined
      ? (socket: Socket) => front.http.emit('connection', socket)
      : acceptProxied(front.http, proxyTimeout),
  )
  await listenOn(net, address)
  front.nets.push(net)
  return net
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
