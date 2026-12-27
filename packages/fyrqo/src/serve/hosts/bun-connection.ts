/** What `Bun.serve` knows of a request's connection. */
import type { Connection } from '../server.ts'
import { SocketShim, type UpgradeWebSocket, upgradedResponse } from '../websocket.ts'
import type { BunServer } from './bun-reads.ts'

/** Bun's server, as an upgrade needs it. */
interface Upgrader {
  upgrade(request: Request, options: { data: unknown }): boolean
}

/** WebSocket upgrades on Bun: the shim travels as the socket's `data`. */
export function bunUpgrader(srv: Upgrader, original?: Request): UpgradeWebSocket {
  return (request) => {
    const socket = new SocketShim()
    if (!srv.upgrade(original ?? request, { data: { fyrqo: socket } }))
      throw new Error('WebSocket upgrade failed')
    return { socket, response: upgradedResponse() }
  }
}

/** One listener's connections. */
export interface BunListener {
  srv: BunServer & Upgrader
  /** Clients have an address, as on every listener but a Unix socket. */
  tcp: boolean
  /**
   * The address is asked for as soon as a request comes. Bun takes as long for it as for a small answer, and few apps
   * read it, so it is off until one has read an address too late: after the answer, Bun has none.
   */
  eager: boolean
}

export class BunConnection implements Connection {
  private readonly at: BunListener
  private readonly request: Request
  private address: string | undefined
  private state: 'unread' | 'read' | 'over' = 'unread'
  constructor(at: BunListener, request: Request) {
    this.at = at
    this.request = request
    // What changes something runs for nobody whose client has left.
    if (at.eager || (request.method !== 'GET' && request.method !== 'HEAD')) void this.remoteAddress
  }
  get remoteAddress(): string | undefined {
    if (this.state === 'unread') {
      this.address = this.at.srv.requestIP(this.request)?.address
      this.state = 'read'
    } else if (this.state === 'over') this.at.eager = true
    return this.address
  }
  get gone(): boolean {
    return this.state === 'read' && this.address === undefined && this.at.tcp
  }
  get upgradeWebSocket(): UpgradeWebSocket {
    return bunUpgrader(this.at.srv, this.request)
  }
  /** The answer is on its way. What has not asked for the address by now is too late. */
  answered(): void {
    if (this.state === 'unread') this.state = 'over'
  }
}
