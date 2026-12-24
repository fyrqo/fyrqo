/** IP addresses: as bytes, as both runtimes write them, and the network one is in. */

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/

/** IPv6 as 16 bytes, from the 8 groups of its canonical form; `undefined` when it isn't one. */
function ipv6Bytes(text: string): Uint8Array | undefined {
  // Only what an IPv6 address is made of: the URL parser below would take `::1]/x` as `::1`.
  if (!/^[0-9A-Fa-f:.]+$/.test(text)) return undefined
  let host: string
  try {
    host = new URL(`http://[${text}]/`).hostname.slice(1, -1)
  } catch {
    return undefined
  }
  const [head = '', tail] = host.split('::')
  const left = head ? head.split(':') : []
  const right = tail ? tail.split(':') : []
  const groups = [...left, ...Array(8 - left.length - right.length).fill('0'), ...right]
  const out = new Uint8Array(16)
  groups.forEach((g, i) => {
    const v = Number.parseInt(g, 16)
    out[i * 2] = v >> 8
    out[i * 2 + 1] = v & 0xff
  })
  return out
}

/** An IP address's bytes (4 or 16); `undefined` for a host name. */
export function ipBytes(text: string): Uint8Array | undefined {
  if (IPV4.test(text)) return Uint8Array.from(text.split('.'), Number)
  return text.includes(':') ? ipv6Bytes(text) : undefined
}

/**
 * An address as both runtimes write it: IPv4 dotted, IPv6 in RFC 5952's form (lowercase, the first longest run of
 * zero groups as `::`, hex groups only).
 */
export function ipText(bytes: Uint8Array): string | undefined {
  if (bytes.length === 4) return Array.from(bytes).join('.')
  if (bytes.length !== 16) return undefined
  const groups = Array.from(
    { length: 8 },
    (_, i) => ((bytes[i * 2] ?? 0) << 8) | (bytes[i * 2 + 1] ?? 0),
  )
  let best = -1
  let bestLen = 1
  for (let i = 0; i < 8; ) {
    let j = i
    while (j < 8 && groups[j] === 0) j++
    if (j - i > bestLen) {
      best = i
      bestLen = j - i
    }
    i = j === i ? i + 1 : j
  }
  const h = (gs: number[]): string => gs.map((g) => g.toString(16)).join(':')
  if (best < 0) return h(groups)
  return `${h(groups.slice(0, best))}::${h(groups.slice(best + bestLen))}`
}

let warnedNoIp = false

/**
 * Whom a limit counts a visitor as. `who` finds their session or address; those it can't name share one count. `bits`: how
 * many of an IPv6 address are one client.
 */
export function countedAs(
  key: 'ip' | 'session' | 'global',
  who: (key: 'ip' | 'session') => string | undefined,
  bits: number,
): string {
  if (key === 'global') return '*'
  const client = who(key)
  if (key === 'ip' && client === undefined && !warnedNoIp) {
    warnedNoIp = true
    console.warn(
      '[fyrqo] IP rate limit has no trusted clientAddress. Requests without an address share a counter.',
    )
  }
  return networkOf(client ?? '?', bits)
}

/** The first 12 bytes of an IPv4 address written as IPv6 (`::ffff:192.0.2.1`). */
const MAPPED = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff]

/**
 * The network of an IPv6 address, its first `bits`, as `2001:db8:1:2::/64`. An IPv4 address written as IPv6 is that
 * IPv4 address. Any other text is returned as it is.
 */
export function networkOf(address: string, bits: number): string {
  const bytes = address.includes(':') ? ipBytes(address.replace(/%.*$/, '')) : undefined
  if (!bytes) return address
  if (MAPPED.every((byte, i) => bytes[i] === byte)) return ipText(bytes.subarray(12)) ?? address
  const length = Math.min(Math.max(Math.floor(bits), 0), 128)
  const network = bytes.map(
    (byte, i) => byte & (0xff00 >> Math.min(Math.max(length - i * 8, 0), 8)),
  )
  return `${ipText(network)}/${length}`
}
