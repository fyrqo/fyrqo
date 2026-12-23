/**
 * The PROXY protocol (HAProxy's, versions 1 and 2): the header a layer-4 load balancer sends before the
 * connection's own bytes, naming the client it accepted (`server.proxyProtocol`, RFC 0031 §4). One parser, fed what
 * has arrived so far; the Rust server's is the same, checked against `crates/fyrqo/tests/fixtures/proxy-protocol.json`.
 */
import { ipBytes, ipText } from '#config/ip'

/** What the bytes so far hold. */
export type ProxyHeader =
  | { state: 'incomplete' }
  | { state: 'invalid'; reason: string }
  /**
   * A whole header, `length` bytes long. `source`: the client it names; none for a v2 `LOCAL` command (the balancer's
   * own health check), `UNKNOWN` in v1, and families without an IP address: the socket's peer is the client then.
   */
  | { state: 'done'; length: number; source?: { address: string; port: number } }

/** The longest v1 header, CRLF included (the specification's bound). */
const V1_MAX = 107
const V1_PREFIX = new TextEncoder().encode('PROXY ')
const V2_SIGNATURE = Uint8Array.of(
  0x0d,
  0x0a,
  0x0d,
  0x0a,
  0x00,
  0x0d,
  0x0a,
  0x51,
  0x55,
  0x49,
  0x54,
  0x0a,
)
const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/
const PORT = /^(0|[1-9]\d{0,4})$/

/** Whether `bytes` starts like `prefix`, as far as either goes. */
function startsLike(bytes: Uint8Array, prefix: Uint8Array): boolean {
  const n = Math.min(bytes.length, prefix.length)
  for (let i = 0; i < n; i++) if (bytes[i] !== prefix[i]) return false
  return true
}

const invalid = (reason: string): ProxyHeader => ({ state: 'invalid', reason })

/** An address from a v1 line, in the form both runtimes write; `undefined` when it isn't one of `family`. */
function v1Address(text: string, family: 'TCP4' | 'TCP6'): string | undefined {
  if (family === 'TCP4') return IPV4.test(text) ? text : undefined
  const bytes = text.includes(':') ? ipBytes(text) : undefined
  return bytes ? ipText(bytes) : undefined
}

function v1(bytes: Uint8Array): ProxyHeader {
  const end = Math.min(bytes.length, V1_MAX)
  let cr = -1
  for (let i = V1_PREFIX.length; i < end - 1; i++)
    if (bytes[i] === 0x0d && bytes[i + 1] === 0x0a) {
      cr = i
      break
    }
  if (cr < 0) return bytes.length < V1_MAX ? { state: 'incomplete' } : invalid('v1 header too long')
  const line = String.fromCharCode(...bytes.subarray(V1_PREFIX.length, cr))
  const length = cr + 2
  const parts = line.split(' ')
  if (parts[0] === 'UNKNOWN') return { state: 'done', length }
  if (parts.length !== 5 || (parts[0] !== 'TCP4' && parts[0] !== 'TCP6'))
    return invalid('v1 header: not TCP4, TCP6 or UNKNOWN with two addresses and two ports')
  const [family, src = '', dst = '', sport = '', dport = ''] = parts
  const source = v1Address(src, family)
  if (!source || !v1Address(dst, family))
    return invalid(`v1 header: an address that is not ${family}`)
  if (!PORT.test(sport) || !PORT.test(dport) || Number(sport) > 65_535 || Number(dport) > 65_535)
    return invalid('v1 header: a port that is not 0 to 65535')
  return { state: 'done', length, source: { address: source, port: Number(sport) } }
}

function v2(bytes: Uint8Array): ProxyHeader {
  if (bytes.length < 16) return { state: 'incomplete' }
  const verCmd = bytes[12] ?? 0
  const family = bytes[13] ?? 0
  const size = ((bytes[14] ?? 0) << 8) | (bytes[15] ?? 0)
  if (verCmd >> 4 !== 2) return invalid('v2 header: not version 2')
  const command = verCmd & 0x0f
  if (command > 1) return invalid('v2 header: a command that is neither LOCAL nor PROXY')
  const length = 16 + size
  if (bytes.length < length) return { state: 'incomplete' }
  // LOCAL: the balancer's own connection; the addresses, if any, are not a client's.
  if (command === 0) return { state: 'done', length }
  const ip = family >> 4
  if ((family & 0x0f) > 2 || ip > 3) return invalid('v2 header: an unknown address family')
  if (ip === 0 || ip === 3) return { state: 'done', length }
  const width = ip === 1 ? 4 : 16
  if (size < width * 2 + 4) return invalid('v2 header: shorter than its addresses')
  const address = ipText(bytes.subarray(16, 16 + width))
  const at = 16 + width * 2
  const port = ((bytes[at] ?? 0) << 8) | (bytes[at + 1] ?? 0)
  return address ? { state: 'done', length, source: { address, port } } : invalid('v2 header')
}

/** Reads a PROXY header (v1 or v2) from the start of a connection's bytes. Never throws. */
export function parseProxyHeader(bytes: Uint8Array): ProxyHeader {
  if (bytes.length === 0) return { state: 'incomplete' }
  if (startsLike(bytes, V1_PREFIX))
    return bytes.length < V1_PREFIX.length ? { state: 'incomplete' } : v1(bytes)
  if (startsLike(bytes, V2_SIGNATURE))
    return bytes.length < V2_SIGNATURE.length ? { state: 'incomplete' } : v2(bytes)
  return invalid('no PROXY protocol header')
}
