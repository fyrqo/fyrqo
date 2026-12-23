/**
 * Loaded before every test (`bunfig.toml`). A test never sends anything to another machine: one that does fails,
 * also when the code under test handles the error. It would send it on every run, here and in CI. `WebSocket` and
 * `Bun.connect` are not watched.
 */
import { afterEach } from 'bun:test'
import { Socket } from 'node:net'

const LOCAL = /^(localhost|.+\.localhost|127\.[\d.]+|0\.0\.0\.0|\[?::1?\]?)$/
const sent: string[] = []

/** Notes a connection to `host`, and says what the test gets instead of it. */
function refuse(host: string): Error {
  sent.push(host)
  return new Error(`A test would connect to ${host}. Tests stay on this machine: replace fetch.`)
}

const real = globalThis.fetch
globalThis.fetch = Object.assign(
  async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = URL.parse(input instanceof Request ? input.url : String(input))
    if (url && /^https?:$/.test(url.protocol) && !LOCAL.test(url.hostname)) throw refuse(url.host)
    return real(input, init)
  },
  { preconnect: real.preconnect },
)

const connect = Socket.prototype.connect
Socket.prototype.connect = function (this: Socket, ...args: unknown[]): Socket {
  // `connect(options)`, `connect(port, host)`, or what `net.connect` made of either: a list with the options first.
  const first: unknown = Array.isArray(args[0]) ? args[0][0] : args[0]
  const host: unknown = Object(first) === first ? Reflect.get(Object(first), 'host') : args[1]
  if (typeof host === 'string' && !LOCAL.test(host)) return this.destroy(refuse(host))
  return Reflect.apply(connect, this, args)
}

afterEach(() => {
  const hosts = sent.splice(0)
  if (hosts.length) throw new Error(`This test tried to connect to ${hosts.join(', ')}`)
})
