/**
 * Client address, protocol and host behind reverse proxies, from RFC 7239 `Forwarded` or the
 * de-facto `X-Forwarded-*` headers. Only used when `trustProxy` is set: anyone can send them.
 * `crates/fyrqo/tests/fixtures/forwarded.json` holds the cases both runtimes answer alike.
 */
import { ipBytes } from '#config/ip'
import { READDRESS_KEY } from '#config/keys-server'

export interface Forwarded {
  /** One entry per element of the header, so that proxies can be counted: `''` where it names nothing. */
  for: string[]
  proto: string | undefined
  host: string | undefined
}

const unquote = (v: string): string => v.replace(/^"(.*)"$/, '$1')

/**
 * Whether a `Host` or forwarded host is one: a name or IPv4 address, or a bracketed IPv6 address,
 * with an optional port, and nothing else (no path, user info or spaces).
 */
export function validHost(host: string): boolean {
  if (host === known) return true
  const valid =
    URL.canParse(`http://${host}/`) &&
    /^[\w.-]+(:\d{1,5})?$|^\[[\da-f:.]+\](:\d{1,5})?$/i.test(host)
  if (valid) known = host
  return valid
}
/** The last valid one: nearly every request to a server has the same. */
let known: string | undefined

/** `new Request(url, request)`, for which a host may have a quicker way. */
export function readdressed(request: Request, url: URL): Request {
  const own: unknown = Reflect.get(request, READDRESS_KEY)
  const made: unknown = typeof own === 'function' ? Reflect.apply(own, request, [url.href]) : null
  return made instanceof Request ? made : new Request(url, request)
}

/** Strips the port, the IPv6 brackets and the zone: `"[2001:db8::1]:4711"` → `2001:db8::1`. */
function address(value: string): string {
  const v = unquote(value.trim())
  const bare = /^\[([^\]]+)\](?::\d+)?$/.exec(v) ?? /^([^:]+):\d+$/.exec(v)
  return (bare?.[1] ?? v).replace(/%.*$/, '')
}

export function readForwarded(
  headers: Headers,
  trust: boolean | number = true,
  family?: 'forwarded' | 'x-forwarded',
): Forwarded {
  const pick = (list: string[]) =>
    typeof trust === 'number' ? Math.max(0, list.length - trust) : 0
  if (family === 'forwarded' || (!family && headers.has('forwarded'))) {
    const out: Forwarded = { for: [], proto: undefined, host: undefined }
    const hops = headers.get('forwarded')?.split(',') ?? []
    const selected = pick(hops)
    for (const [i, element] of hops.entries()) {
      let ip: string | undefined
      for (const pair of element.split(';')) {
        const eq = pair.indexOf('=')
        if (eq < 0) continue
        const key = pair.slice(0, eq).trim().toLowerCase()
        const value = pair.slice(eq + 1).trim()
        if (key === 'for') ip ??= address(value)
        if (i !== selected) continue
        if (key === 'proto') out.proto ??= unquote(value).toLowerCase()
        if (key === 'host') out.host ??= unquote(value)
      }
      out.for.push(ip ?? '')
    }
    return out
  }
  const value = (name: string) => {
    const list = headers.get(name)?.split(',')
    return list?.[pick(list)]?.trim() || undefined
  }
  return {
    for: headers.get('x-forwarded-for')?.split(',').map(address) ?? [],
    proto: value('x-forwarded-proto')?.toLowerCase(),
    host: value('x-forwarded-host'),
  }
}

/**
 * The client's address: with `trust = true`, the first (leftmost) element; with `trust = n`,
 * the element `n` hops from the socket (so clients can't spoof it by adding their own entries).
 * `undefined` when that element is no IP address: the socket's would be the proxy's. A request
 * without the header did not pass the proxy, and has the socket's address.
 */
export function clientAddress(
  forwarded: Forwarded,
  socketAddress: string | undefined,
  trust: boolean | number,
): string | undefined {
  const hops = forwarded.for
  if (trust === false || trust === 0 || hops.length === 0) return socketAddress
  const ip = hops[trust === true ? 0 : Math.max(0, hops.length - trust)] ?? ''
  return ipBytes(ip) ? ip : undefined
}
