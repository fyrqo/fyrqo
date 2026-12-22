/**
 * Client address, protocol and host behind reverse proxies, from RFC 7239 `Forwarded` or the
 * de-facto `X-Forwarded-*` headers. Only used when `trustProxy` is set: anyone can send them.
 */
export interface Forwarded {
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
  return (
    URL.canParse('http://' + host + '/') &&
    /^[\w.-]+(:\d{1,5})?$|^\[[\da-f:.]+\](:\d{1,5})?$/i.test(host)
  )
}

/** Strips the port and the IPv6 brackets: `"[2001:db8::1]:4711"` → `2001:db8::1`. */
function address(value: string): string {
  const v = unquote(value.trim())
  const v6 = /^\[([^\]]+)\](?::\d+)?$/.exec(v)
  if (v6) return v6[1] as string
  const v4 = /^([^:]+):\d+$/.exec(v)
  return v4 ? (v4[1] as string) : v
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
    const hops = (headers.get('forwarded') ?? '').split(',')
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
      if (ip) out.for.push(ip)
      else if (i === selected) out.for.length = 0
    }
    return out
  }
  const value = (name: string) => {
    const list = headers.get(name)?.split(',')
    return list?.[pick(list)]?.trim() || undefined
  }
  return {
    for: (headers.get('x-forwarded-for') ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map(address),
    proto: value('x-forwarded-proto')?.toLowerCase(),
    host: value('x-forwarded-host'),
  }
}

/**
 * The client's address: with `trust = true`, the first (leftmost) address; with `trust = n`,
 * the address `n` hops from the socket (so clients can't spoof it by adding their own entries).
 */
export function clientAddress(
  forwarded: Forwarded,
  socketAddress: string | undefined,
  trust: boolean | number,
): string | undefined {
  if (trust === false || trust === 0 || forwarded.for.length === 0) return socketAddress
  if (trust === true) return forwarded.for[0]
  const chain = [...forwarded.for, socketAddress]
  return chain[Math.max(0, chain.length - 1 - trust)]
}
