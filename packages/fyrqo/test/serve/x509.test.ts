import { afterAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ipBytes, ipText } from '#config/ip'
import {
  bits,
  children,
  fromPem,
  hex,
  integer,
  oid,
  oidText,
  pem,
  read,
  sequence,
  time,
  utf8,
} from '../../src/serve/der.ts'
import { selfSignedFiles } from '../../src/serve/hosts/certs.ts'
import { certificateFacts, peerOf, selfSigned } from '../../src/serve/x509.ts'

const fixtures = join(import.meta.dir, '../../../../crates/fyrqo/tests/fixtures')
const dir = mkdtempSync(join(tmpdir(), 'fyrqo-x509-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const hasOpenssl = Bun.spawnSync(['openssl', 'version'], { stderr: 'ignore' }).exitCode === 0
const withOpenssl = hasOpenssl ? test : test.skip

/** `openssl <args>`: its output, or what it said when it failed. */
function openssl(...args: string[]): string {
  const run = Bun.spawnSync(['openssl', ...args])
  return run.stdout.toString() + run.stderr.toString()
}

describe('DER', () => {
  test('lengths: short form, then one and two length bytes', () => {
    expect(hex(utf8('a'))).toBe('0c0161')
    expect(hex(utf8('x'.repeat(200))).slice(0, 6)).toBe('0c81c8')
    expect(hex(utf8('x'.repeat(300))).slice(0, 8)).toBe('0c82012c')
    expect(read(utf8('x'.repeat(300))).body.length).toBe(300)
  })

  test('INTEGER: minimal, and positive', () => {
    expect(hex(integer(Uint8Array.of(0, 0, 1)))).toBe('020101')
    expect(hex(integer(Uint8Array.of(0x80)))).toBe('02020080')
    expect(hex(integer(Uint8Array.of(0)))).toBe('020100')
  })

  test('OBJECT IDENTIFIER both ways, multi-byte arcs and a large first one', () => {
    for (const id of ['1.2.840.10045.4.3.2', '2.5.29.17', '2.999.3', '0.9.2342.19200300.100.1.25'])
      expect(oidText(read(oid(id)).body)).toBe(id)
    expect(hex(oid('1.2.840.10045.2.1'))).toBe('06072a8648ce3d0201')
  })

  test('times: UTCTime through 2049, GeneralizedTime from 2050', () => {
    expect(hex(time(new Date('2049-12-31T23:59:59Z')))).toBe(
      `170d${hex(new TextEncoder().encode('491231235959Z'))}`,
    )
    expect(hex(time(new Date('2050-01-01T00:00:00Z')))).toBe(
      `180f${hex(new TextEncoder().encode('20500101000000Z'))}`,
    )
  })

  test('a truncated element or an indefinite length is refused', () => {
    const whole = sequence(utf8('abc'))
    expect(() => read(whole.subarray(0, whole.length - 1))).toThrow()
    expect(() => read(Uint8Array.of(0x30, 0x80, 0, 0))).toThrow()
    expect(children(read(whole)).length).toBe(1)
  })

  test('BIT STRING and PEM round trip', () => {
    expect(hex(bits(Uint8Array.of(0x80), 7))).toBe('03020780')
    const der = sequence(utf8('x'.repeat(100)))
    const text = pem('CERTIFICATE', der)
    expect(text.split('\n')[1]?.length).toBe(64)
    expect(fromPem(text, 'CERTIFICATE')).toEqual([der])
  })
})

describe('addresses in certificates', () => {
  test('RFC 5952: lowercase, the first longest zero run, no dotted tail', () => {
    const text = (s: string) => {
      const b = ipBytes(s)
      return b ? ipText(b) : undefined
    }
    expect(text('2001:DB8:0:0:1:0:0:1')).toBe('2001:db8::1:0:0:1')
    expect(text('2001:db8:0:1:1:1:1:1')).toBe('2001:db8:0:1:1:1:1:1')
    expect(text('::ffff:192.0.2.1')).toBe('::ffff:c000:201')
    expect(text('0:0:0:0:0:0:0:0')).toBe('::')
    expect(text('1:0:0:2:0:0:0:3')).toBe('1:0:0:2::3')
    expect(text('192.0.2.1')).toBe('192.0.2.1')
    expect(text('::1]/x')).toBeUndefined()
    expect(text('01.2.3.4')).toBeUndefined()
  })
})

describe('a self-signed certificate', () => {
  withOpenssl('is what OpenSSL reads as a server certificate for its names', async () => {
    const names = ['localhost', '127.0.0.1', '::1', 'app.example']
    const made = await selfSigned(names, 90, new Date())
    writeFileSync(join(dir, 'ss.pem'), made.cert)
    writeFileSync(join(dir, 'ss.key'), made.key)
    const text = openssl('x509', '-in', join(dir, 'ss.pem'), '-noout', '-text')
    expect(text).toContain('Version: 3 (0x2)')
    expect(text).toContain('Signature Algorithm: ecdsa-with-SHA256')
    expect(text).toContain('ASN1 OID: prime256v1')
    expect(text).toContain('Subject: CN=localhost')
    expect(text).toMatch(/Basic Constraints: critical\s+CA:FALSE/)
    expect(text).toMatch(/Key Usage: critical\s+Digital Signature/)
    expect(text).toMatch(/Extended Key Usage:\s+TLS Web Server Authentication/)
    expect(text).toContain(
      'DNS:localhost, IP Address:127.0.0.1, IP Address:0:0:0:0:0:0:0:1, DNS:app.example',
    )
    // Its own signature checks out, and the key is the certificate's.
    expect(openssl('verify', '-CAfile', join(dir, 'ss.pem'), join(dir, 'ss.pem'))).toContain('OK')
    expect(openssl('pkey', '-in', join(dir, 'ss.key'), '-pubout')).toBe(
      openssl('x509', '-in', join(dir, 'ss.pem'), '-noout', '-pubkey'),
    )
    const [der] = fromPem(made.cert, 'CERTIFICATE')
    if (!der) throw new Error('no certificate')
    const facts = certificateFacts(der)
    expect(facts.names).toEqual(names)
    const days = (Date.parse(facts.notAfter) - Date.now()) / 86_400_000
    expect(days).toBeGreaterThan(89.9)
    expect(days).toBeLessThan(90.1)
  })

  test('is kept while it is valid and covers the same names, and made again otherwise', async () => {
    const kept = join(dir, 'kept', 'tls')
    const names = ['localhost', '127.0.0.1', '::1']
    const first = await selfSignedFiles(kept, names, 90)
    expect(first.made).toBe(true)
    expect(statSync(join(kept, 'key.pem')).mode & 0o777).toBe(0o600)
    expect(statSync(join(kept, 'cert.pem')).mode & 0o777).toBe(0o644)
    expect(readFileSync(join(kept, 'cert.pem'), 'utf8')).toBe(first.cert)
    const again = await selfSignedFiles(kept, [...names].reverse(), 90)
    expect(again).toEqual({ ...first, made: false })
    const renamed = await selfSignedFiles(kept, [...names, 'app.example'], 90)
    expect(renamed.made).toBe(true)
    // The key of another certificate beside it: a new pair.
    writeFileSync(join(kept, 'key.pem'), first.key)
    expect((await selfSignedFiles(kept, [...names, 'app.example'], 90)).made).toBe(true)
    expect((await selfSignedFiles(kept, [...names, 'app.example'], 90)).made).toBe(false)
    // Past its last day: a new one.
    const later = new Date(Date.now() + 91 * 86_400_000)
    const renewed = await selfSignedFiles(kept, [...names, 'app.example'], 90, later)
    expect(renewed.made).toBe(true)
    expect(renewed.cert).not.toBe(renamed.cert)
  })
})

interface PeerCase {
  name: string
  pem: string
  peer: { subject: string; sans: string[]; fingerprint256: string; notAfter: string }
}

test('client certificates read as the shared fixture says', async () => {
  const { cases } = JSON.parse(readFileSync(join(fixtures, 'x509-peers.json'), 'utf8')) as {
    cases: PeerCase[]
  }
  for (const c of cases) {
    const [der] = fromPem(c.pem, 'CERTIFICATE')
    if (!der) throw new Error(c.name)
    expect(await peerOf(der)).toEqual(c.peer)
  }
})
