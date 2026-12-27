/** What a server passes to its app with each request (`ctx.platform`). */
import { PLAIN_KEY } from '#config/keys-server'
import type { Arrival } from './arrival.ts'
import type { ExecutionContext, Platform } from './types.ts'

/** What is the same for every request to a server. */
export interface HostPart
  extends Required<Pick<Platform, 'env' | 'waitUntil' | 'timer' | 'host' | 'jsonLog'>>,
    Pick<Platform, 'writeLine' | 'watchBody'> {}

const passThroughOnException = (): void => {}

/**
 * The platform of a request to a Fyrqo app. Most requests read little of it, so each part is found when it is read: the
 * server's own on the server, the request's on its arrival.
 */
export class RequestPlatform implements Platform {
  private readonly server: HostPart
  private readonly arrival: Arrival
  constructor(server: HostPart, arrival: Arrival) {
    this.server = server
    this.arrival = arrival
  }
  get env(): Platform['env'] {
    return this.server.env
  }
  get ctx(): ExecutionContext {
    const { waitUntil, upgradeWebSocket } = this
    return upgradeWebSocket
      ? { upgradeWebSocket, waitUntil, passThroughOnException }
      : { waitUntil, passThroughOnException }
  }
  get waitUntil(): Platform['waitUntil'] {
    return this.server.waitUntil
  }
  get timer(): Platform['timer'] {
    return this.server.timer
  }
  get clientAddress(): string | undefined {
    return this.arrival.clientAddress
  }
  get tls(): Platform['tls'] {
    const peer = this.arrival.connection?.peer
    return peer && { peer }
  }
  get requestId(): string | undefined {
    return this.arrival.id
  }
  get trace(): Platform['trace'] {
    return this.arrival.trace
  }
  get host(): string {
    return this.server.host
  }
  get upgradeWebSocket(): NonNullable<Platform['upgradeWebSocket']> | undefined {
    return this.arrival.connection?.upgradeWebSocket
  }
  get observe(): Platform['observe'] {
    return this.arrival.observe
  }
  get writeLine(): Platform['writeLine'] {
    return this.server.writeLine
  }
  get jsonLog(): boolean {
    return this.server.jsonLog
  }
  get watchBody(): Platform['watchBody'] {
    return this.server.watchBody
  }
  /**
   * The same as an object of its own fields: for an app, which may pass a copy of it on (`{ ...platform }`). The
   * visitor's address is asked for when something reads it: that takes some hosts as long as a small answer.
   */
  [PLAIN_KEY](): Platform {
    const { ctx, requestId, trace, observe, tls, upgradeWebSocket, arrival } = this
    const { env, waitUntil, timer, host, watchBody, writeLine, jsonLog } = this.server
    return {
      env,
      ctx,
      waitUntil,
      timer,
      get clientAddress() {
        return arrival.clientAddress
      },
      set clientAddress(value) {
        Object.defineProperty(this, 'clientAddress', { value, writable: true })
      },
      requestId,
      trace,
      host,
      observe,
      watchBody,
      writeLine,
      jsonLog,
      ...(upgradeWebSocket ? { upgradeWebSocket } : {}),
      ...(tls ? { tls } : {}),
    }
  }
}
