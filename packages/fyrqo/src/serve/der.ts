/**
 * The few DER (ITU-T X.690) shapes an X.509 certificate needs, written and read: a self-signed certificate is made
 * with them (Web Crypto signs it), and a client certificate is read with them (`ctx.tls.peer`). Web-standard only.
 */

const text = new TextEncoder()

/** Bytes on an `ArrayBuffer` of their own: what Web Crypto takes. */
export type Bytes = Uint8Array<ArrayBuffer>

/** Bytes joined. */
export function concat(parts: readonly Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

/** A length in DER: one byte below 128, else its size then its big-endian bytes. */
function length(n: number): Bytes {
  if (n < 0x80) return Uint8Array.of(n)
  const bytes: number[] = []
  for (let v = n; v > 0; v = Math.floor(v / 256)) bytes.unshift(v % 256)
  return Uint8Array.of(0x80 | bytes.length, ...bytes)
}

/** One tag-length-value. */
export function tlv(tag: number, ...content: Uint8Array[]): Bytes {
  const body = concat(content)
  return concat([Uint8Array.of(tag), length(body.length), body])
}

export const sequence = (...items: Uint8Array[]): Bytes => tlv(0x30, ...items)
export const set = (...items: Uint8Array[]): Bytes => tlv(0x31, ...items)
export const octets = (bytes: Uint8Array): Bytes => tlv(0x04, bytes)
export const utf8 = (value: string): Bytes => tlv(0x0c, text.encode(value))
export const boolean = (value: boolean): Bytes => tlv(0x01, Uint8Array.of(value ? 0xff : 0))
/** A BIT STRING of whole bytes, or with `unused` bits at the end of the last one. */
export const bits = (bytes: Uint8Array, unused = 0): Bytes =>
  tlv(0x03, Uint8Array.of(unused), bytes)
/** `[n]` around `content`: constructed (EXPLICIT), or primitive (IMPLICIT, a string's bytes). */
export const tagged = (n: number, constructed: boolean, ...content: Uint8Array[]): Bytes =>
  tlv((constructed ? 0xa0 : 0x80) | n, ...content)

/** A non-negative INTEGER from its big-endian bytes: no leading zeros, and a zero byte before a high bit. */
export function integer(bytes: Uint8Array): Bytes {
  let start = 0
  while (start < bytes.length - 1 && bytes[start] === 0) start++
  const trimmed = bytes.subarray(start)
  const high = ((trimmed[0] ?? 0) & 0x80) !== 0
  return tlv(0x02, high ? concat([Uint8Array.of(0), trimmed]) : trimmed)
}

/** An OBJECT IDENTIFIER from its dotted form (`2.5.4.3`). */
export function oid(dotted: string): Bytes {
  const [a = 0, b = 0, ...rest] = dotted.split('.').map(Number)
  const out: number[] = []
  // The first two arcs share one subidentifier, which can take more than a byte (`2.999`).
  for (const arc of [a * 40 + b, ...rest]) {
    const chunk: number[] = [arc % 128]
    for (let v = Math.floor(arc / 128); v > 0; v = Math.floor(v / 128))
      chunk.unshift(0x80 | (v % 128))
    out.push(...chunk)
  }
  return tlv(0x06, Uint8Array.from(out))
}

const pad = (n: number, width = 2): string => String(n).padStart(width, '0')

/** A time as RFC 5280 §4.1.2.5 wants it: UTCTime through 2049, GeneralizedTime after; whole seconds, in UTC. */
export function time(date: Date): Bytes {
  const y = date.getUTCFullYear()
  const rest = `${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`
  return y < 2050 && y >= 1950
    ? tlv(0x17, text.encode(`${pad(y % 100)}${rest}`))
    : tlv(0x18, text.encode(`${pad(y, 4)}${rest}`))
}

/** One element read from DER: its tag, and where its content is in the bytes it was read from. */
export interface Element {
  tag: number
  /** Where the whole element (tag and length included) starts and ends. */
  start: number
  end: number
  /** Its content. */
  body: Uint8Array
  /** The whole element: tag, length and content. */
  whole: Uint8Array
}

/** The element at `at`. Throws on bytes that are not DER (a length past the end, an indefinite length). */
export function read(bytes: Uint8Array, at = 0): Element {
  const tag = bytes[at]
  const first = bytes[at + 1]
  if (tag === undefined || first === undefined) throw new Error('DER: truncated')
  let size = first
  let head = 2
  if (first & 0x80) {
    const count = first & 0x7f
    if (count === 0 || count > 4) throw new Error('DER: unsupported length')
    size = 0
    for (let i = 0; i < count; i++) {
      const b = bytes[at + 2 + i]
      if (b === undefined) throw new Error('DER: truncated')
      size = size * 256 + b
    }
    head += count
  }
  const end = at + head + size
  if (end > bytes.length) throw new Error('DER: truncated')
  return {
    tag,
    start: at,
    end,
    body: bytes.subarray(at + head, end),
    whole: bytes.subarray(at, end),
  }
}

/** The elements inside a constructed one, in order. */
export function children(element: Element): Element[] {
  const out: Element[] = []
  for (let at = 0; at < element.body.length; ) {
    const child = read(element.body, at)
    out.push(child)
    at = child.end
  }
  return out
}

/** An OBJECT IDENTIFIER's content in its dotted form. */
export function oidText(body: Uint8Array): string {
  const ids: number[] = []
  let value = 0
  for (const b of body) {
    value = value * 128 + (b & 0x7f)
    if (!(b & 0x80)) {
      ids.push(value)
      value = 0
    }
  }
  // The first subidentifier holds two arcs: 40 × the first (0, 1 or 2) plus the second.
  const [first = 0, ...rest] = ids
  const top = Math.min(2, Math.floor(first / 40))
  return [top, first - top * 40, ...rest].join('.')
}

/** Bytes as hex, lowercase, no separator. */
export const hex = (bytes: Uint8Array): string =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')

/** PEM text around DER (`CERTIFICATE`, `PRIVATE KEY`), lines of 64 characters. */
export function pem(label: string, der: Uint8Array): string {
  let b64 = ''
  for (let i = 0; i < der.length; i += 0x8000)
    b64 += String.fromCharCode(...der.subarray(i, i + 0x8000))
  const lines = btoa(b64).match(/.{1,64}/g) ?? []
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----\n`
}

/** The DER inside each PEM block with this label, in order. */
export function fromPem(text: string, label: string): Bytes[] {
  const out: Bytes[] = []
  const re = new RegExp(`-----BEGIN ${label}-----([^-]*)-----END ${label}-----`, 'g')
  for (const m of text.matchAll(re)) {
    const raw = atob((m[1] ?? '').replace(/\s+/g, ''))
    out.push(Uint8Array.from(raw, (c) => c.charCodeAt(0)))
  }
  return out
}
