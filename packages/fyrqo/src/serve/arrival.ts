/** A request as the server has it: what it learns of it on the way, for its answer's headers, the metrics and the logs. */
import type { TraceContext } from '#config'
import { plainPath } from '#config/address'
import { clientLeftError } from '#config/left'
import type { Observe } from '#config/timing'
import type { Connection } from './server.ts'

export class Arrival {
  /** The request as it came. */
  readonly request: Request
  readonly connection: Connection | undefined
  /** `performance.now()` when it came, where something asks how long it took. */
  readonly started: number
  /** The request as the app gets it: behind a proxy, for the address its visitor asked for. */
  seen: Request
  id: string | undefined
  trace: TraceContext | undefined
  /** When its span began. */
  startedAt = ''
  /** Its answer gets `Server-Timing`. */
  timed = false
  observe: Observe | undefined
  private address: URL | undefined
  /** Its path, where the address is a plain one (`#config/address`). */
  readonly plain: string | undefined
  /** What a trusted proxy says of the visitor, in place of the connection. */
  private visitor: { ip: string | undefined } | undefined
  /** What the app put in the place of its visitor's address, for whoever it passes the platform on to. */
  shown: { clientAddress: string | undefined } | undefined

  constructor(request: Request, connection: Connection | undefined, started: number) {
    this.request = request
    this.seen = request
    this.connection = connection
    this.started = started
    this.plain = plainPath(request.url)
  }

  /** The visitor's address. Not every host has it at hand, so it is asked for only when something reads it. */
  get ip(): string | undefined {
    return this.visitor ? this.visitor.ip : this.connection?.remoteAddress
  }
  set ip(ip: string | undefined) {
    this.visitor = { ip }
  }
  /** `ip` for the app: nothing that asks for it goes on for a client that has left. */
  get clientAddress(): string | undefined {
    const { ip } = this
    if (this.connection?.gone) throw clientLeftError()
    return ip
  }

  /** Whether its address is one: hosts build it from `Host`, and one that is not a host leaves none. */
  get addressed(): boolean {
    return this.plain !== undefined || URL.canParse(this.request.url)
  }
  get url(): URL {
    this.address ??= new URL(this.request.url)
    return this.address
  }
  /** The path of its address. */
  get path(): string {
    return this.plain ?? this.url.pathname
  }
}
