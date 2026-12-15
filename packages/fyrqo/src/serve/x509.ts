/**
 * X.509 for the server (RFC 0031 §4): a self-signed ECDSA P-256 certificate made with Web Crypto (`tls: true`), and
 * what a client certificate says (`ctx.tls.peer`). The Rust server does the same with rcgen and its own reader; the
 * shared vectors in `crates/fyrqo/tests/fixtures/x509-peers.json` keep the two readings equal.
 */
import type { TlsPeer } from '#spec'
import {
  bits,
  boolean,
  children,
  concat,
  type Element,
  hex,
  integer,
  octets,
  oid,
  oidText,
  pem,
  read,
  sequence,
  set,
  tagged,
  time,
  utf8,
} from './der.ts'

const ECDSA_SHA256 = '1.2.840.10045.4.3.2'
const COMMON_NAME = '2.5.4.3'
const SUBJECT_ALT_NAME = '2.5.29.17'
const BASIC_CONSTRAINTS = '2.5.29.19'
const KEY_USAGE = '2.5.29.15'
const EXT_KEY_USAGE = '2.5.29.37'
const SERVER_AUTH = '1.3.6.1.5.5.7.3.1'

/** The attribute types RFC 4514 §3 names; any other is written as its dotted OID with a `#hex` value. */
const SHORT_NAMES: Record<string, string> = {
  '2.5.4.3': 'CN',
  '2.5.4.7': 'L',
  '2.5.4.8': 'ST',
  '2.5.4.10': 'O',
  '2.5.4.11': 'OU',
  '2.5.4.6': 'C',
  '2.5.4.9': 'STREET',
  '0.9.2342.19200300.100.1.25': 'DC',
  '0.9.2342.19200300.100.1.1': 'UID',
}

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

/** A name as a certificate holds it: the canonical address for an IP, the name itself otherwise. */
export function canonicalName(name: string): string {
  const ip = ipBytes(name)
  return ip ? (ipText(ip) ?? name) : name.toLowerCase()
}

/** ECDSA's IEEE P1363 signature (r ‖ s, what Web Crypto gives) as the DER `Ecdsa-Sig-Value` X.509 wants. */
function ecdsaDer(raw: Uint8Array): Uint8Array {
  const half = raw.length / 2
  return sequence(integer(raw.subarray(0, half)), integer(raw.subarray(half)))
}

const extension = (id: string, critical: boolean, value: Uint8Array): Uint8Array =>
  sequence(oid(id), ...(critical ? [boolean(true)] : []), octets(value))

/** The subject alternative names: IP addresses as `iPAddress`, the rest as `dNSName`. */
function altNames(names: readonly string[]): Uint8Array {
  return sequence(
    ...names.map((n) => {
      const ip = ipBytes(n)
      return ip ? tagged(7, false, ip) : tagged(2, false, new TextEncoder().encode(n))
    }),
  )
}

/**
 * A self-signed certificate and its key, as PEM: ECDSA P-256 with SHA-256, for `names` (the first is also its
 * common name), valid from `now` for `days`. Usable for TLS server authentication only.
 */
export async function selfSigned(
  names: readonly string[],
  days: number,
  now = new Date(),
): Promise<{ cert: string; key: string }> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey))
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey))
  const serial = crypto.getRandomValues(new Uint8Array(16))
  // A positive serial of at most 20 bytes (RFC 5280 §4.1.2.2).
  serial[0] = (serial[0] ?? 0) & 0x7f
  const from = new Date(Math.floor(now.getTime() / 1000) * 1000)
  const until = new Date(from.getTime() + days * 86_400_000)
  const name = sequence(set(sequence(oid(COMMON_NAME), utf8(names[0] ?? 'localhost'))))
  const algorithm = sequence(oid(ECDSA_SHA256))
  const tbs = sequence(
    tagged(0, true, integer(Uint8Array.of(2))),
    integer(serial),
    algorithm,
    name,
    sequence(time(from), time(until)),
    name,
    spki,
    tagged(
      3,
      true,
      sequence(
        extension(BASIC_CONSTRAINTS, true, sequence()),
        // digitalSignature only: the first bit, seven unused.
        extension(KEY_USAGE, true, bits(Uint8Array.of(0x80), 7)),
        extension(EXT_KEY_USAGE, false, sequence(oid(SERVER_AUTH))),
        extension(SUBJECT_ALT_NAME, false, altNames(names)),
      ),
    ),
  )
  const signature = new Uint8Array(
    await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, tbs),
  )
  const cert = sequence(tbs, algorithm, bits(ecdsaDer(signature)))
  return { cert: pem('CERTIFICATE', cert), key: pem('PRIVATE KEY', pkcs8) }
}

/** The parts of a certificate's TBSCertificate this module reads. */
interface Parts {
  subject: Element
  notAfter: Element
  extensions: Element[]
}

function parts(der: Uint8Array): Parts {
  const [tbs] = children(read(der))
  if (!tbs) throw new Error('X.509: no TBSCertificate')
  const fields = children(tbs)
  // `[0]` version is optional; after it: serial, signature, issuer, validity, subject, key, then `[1]` `[2]` `[3]`.
  const base = fields[0]?.tag === 0xa0 ? 1 : 0
  const validity = fields[base + 3]
  const subject = fields[base + 4]
  const notAfter = validity ? children(validity)[1] : undefined
  if (!subject || !notAfter) throw new Error('X.509: no subject or validity')
  const ext = fields.slice(base + 6).find((f) => f.tag === 0xa3)
  const list = ext ? children(ext)[0] : undefined
  return { subject, notAfter, extensions: list ? children(list) : [] }
}

/** UTCTime or GeneralizedTime as `YYYY-MM-DDTHH:MM:SSZ`. */
function isoTime(e: Element): string {
  const t = new TextDecoder().decode(e.body)
  const full = e.tag === 0x17 ? `${Number(t.slice(0, 2)) < 50 ? '20' : '19'}${t}` : t
  const d = full.slice(0, 14)
  return `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}T${d.slice(8, 10)}:${d.slice(10, 12)}:${d.slice(12, 14)}Z`
}

/** RFC 4514 §2.4: the characters a value escapes, and a space or `#` at its start and a space at its end. */
function escapeValue(v: string): string {
  let out = v.replace(/["+,;<>\\]/g, (c) => `\\${c}`).replace(/\0/g, '\\00')
  if (out.startsWith(' ') || out.startsWith('#')) out = `\\${out}`
  if (out.endsWith(' ') && out.length > 1) out = `${out.slice(0, -1)}\\ `
  return out
}

/** A directory string's text: UTF8String, PrintableString, IA5String, TeletexString (Latin-1), BMPString. */
function stringValue(e: Element): string | undefined {
  if (e.tag === 0x0c || e.tag === 0x13 || e.tag === 0x16) return new TextDecoder().decode(e.body)
  if (e.tag === 0x14) return String.fromCharCode(...e.body)
  if (e.tag === 0x1e) {
    let s = ''
    for (let i = 0; i + 1 < e.body.length; i += 2)
      s += String.fromCharCode(((e.body[i] ?? 0) << 8) | (e.body[i + 1] ?? 0))
    return s
  }
  return undefined
}

/** A Name as RFC 4514 writes it: the last RDN first, `,` between them, `+` inside one. */
function nameText(name: Element): string {
  const rdns = children(name).map((rdn) =>
    children(rdn)
      .map((atv) => {
        const [type, value] = children(atv)
        if (!type || !value) return ''
        const id = oidText(type.body)
        const short = SHORT_NAMES[id]
        const text = stringValue(value)
        if (short && text !== undefined) return `${short}=${escapeValue(text)}`
        // The value's whole DER, as hex: RFC 4514's form for a type without a short name.
        return `${short ?? id}=#${hex(value.whole)}`
      })
      .join('+'),
  )
  return rdns.reverse().join(',')
}

/** The subject alternative names: `DNS:`, `IP:`, `email:` and `URI:` entries, in order; others are left out. */
function sans(extensions: Element[]): string[] {
  for (const ext of extensions) {
    const [id, ...rest] = children(ext)
    if (!id || oidText(id.body) !== SUBJECT_ALT_NAME) continue
    const value = rest[rest.length - 1]
    if (!value) return []
    const out: string[] = []
    for (const g of children(read(value.body))) {
      const s = new TextDecoder().decode(g.body)
      if (g.tag === 0x82) out.push(`DNS:${s}`)
      else if (g.tag === 0x81) out.push(`email:${s}`)
      else if (g.tag === 0x86) out.push(`URI:${s}`)
      else if (g.tag === 0x87) {
        const ip = ipText(g.body)
        if (ip) out.push(`IP:${ip}`)
      }
    }
    return out
  }
  return []
}

/** What a certificate says of itself (sync): when it expires, and the DNS names and addresses it covers. */
export function certificateFacts(der: Uint8Array): { notAfter: string; names: string[] } {
  const p = parts(der)
  const names = sans(p.extensions).flatMap((s) =>
    s.startsWith('DNS:') ? [s.slice(4).toLowerCase()] : s.startsWith('IP:') ? [s.slice(3)] : [],
  )
  return { notAfter: isoTime(p.notAfter), names }
}

/** `ctx.tls.peer` for a client certificate (DER). Throws on bytes that are not one. */
export async function peerOf(der: Uint8Array): Promise<TlsPeer> {
  const p = parts(der)
  // A copy: `digest` wants a view of exactly these bytes on an `ArrayBuffer`.
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', concat([der])))
  return {
    subject: nameText(p.subject),
    sans: sans(p.extensions),
    fingerprint256: Array.from(digest, (b) => b.toString(16).padStart(2, '0').toUpperCase()).join(
      ':',
    ),
    notAfter: isoTime(p.notAfter),
  }
}
