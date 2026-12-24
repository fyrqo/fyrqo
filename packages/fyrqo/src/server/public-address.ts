/** Which IP addresses are public, for `fetchPublic`. `crates/fyrqo/src/fetch/public.rs` says the same in Rust. */
import { NAT64_PREFIX, NOT_PUBLIC } from '#config/defaults-addresses'
import { ipBytes } from '#config/ip'

interface Range {
  bytes: Uint8Array
  bits: number
}

function rangeOf(cidr: string): Range {
  const [address = '', bits] = cidr.split('/')
  const bytes = ipBytes(address)
  if (!bytes) throw new Error(`${cidr} is no range of addresses`)
  return { bytes, bits: Number(bits) }
}

function inRange(address: Uint8Array, { bytes, bits }: Range): boolean {
  if (address.length !== bytes.length) return false
  return bytes.every((byte, i) => {
    const mask = 0xff00 >> Math.min(Math.max(bits - i * 8, 0), 8)
    return (((address[i] ?? 0) ^ byte) & mask & 0xff) === 0
  })
}

let ranges: { refused: Range[]; nat64: Range } | undefined

/** Whether `text` is an IP address that anybody on the internet can have a server at. Anything else is not. */
export function isPublicAddress(text: string): boolean {
  // One with a zone (`fe80::1%eth0`) is an address of this machine's own networks.
  const bytes = ipBytes(text)
  if (!bytes) return false
  ranges ??= { refused: NOT_PUBLIC.map(rangeOf), nat64: rangeOf(NAT64_PREFIX) }
  const address = inRange(bytes, ranges.nat64) ? bytes.subarray(12) : bytes
  return !ranges.refused.some((range) => inRange(address, range))
}
