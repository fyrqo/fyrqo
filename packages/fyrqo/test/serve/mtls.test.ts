import { afterAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { serveBun } from '../../src/serve/hosts/bun.ts'
import { serveNode } from '../../src/serve/hosts/node.ts'
import type { Running } from '../../src/serve/shutdown.ts'
import type { ServeOptions } from '../../src/serve/types.ts'

// Mutual TLS and the self-signed certificate on real handshakes (RFC 0031 §4). The CA and the certificates are made
// by `openssl` (on every CI image); without it these tests skip. Deno's host can't ask for client certificates.
const dir = mkdtempSync(join(tmpdir(), 'fyrqo-mtls-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const at = (name: string): string => join(dir, name)

function run(...args: string[]): boolean {
  return Bun.spawnSync(['openssl', ...args], { stderr: 'ignore', stdout: 'ignore' }).exitCode === 0
}
const ec = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes']
const files = (name: string): string[] => ['-keyout', at(`${name}.key`), '-out', at(`${name}.pem`)]

/** A CA: its key and self-signed certificate. */
const authority = (name: string, cn: string): boolean =>
  run(
    ...['req', '-x509', ...ec, ...files(name), '-days', '1', '-subj', `/CN=${cn}`],
    ...['-addext', 'basicConstraints=critical,CA:TRUE'],
    ...['-addext', 'keyUsage=critical,keyCertSign,digitalSignature'],
  )

/** A key, and a certificate for `subject` that `ca` signs, with these extensions. */
function issue(name: string, subject: string, ca: string, ext: string): boolean {
  writeFileSync(at(`${name}.ext`), ext)
  const csr = at(`${name}.csr`)
  const signer = [
    '-CA',
    at(`${ca}.pem`),
    '-CAkey',
    at(`${ca}.key`),
    '-CAcreateserial',
    '-days',
    '1',
  ]
  return (
    run('req', ...ec, '-keyout', at(`${name}.key`), '-out', csr, '-subj', subject) &&
    run(
      'x509',
      '-req',
      '-in',
      csr,
      ...signer,
      '-extfile',
      at(`${name}.ext`),
      '-out',
      at(`${name}.pem`),
    )
  )
}

const made =
  authority('ca', 'Test CA') &&
  authority('other', 'Other CA') &&
  issue(
    'server',
    '/CN=localhost',
    'ca',
    'subjectAltName=DNS:localhost\nextendedKeyUsage=serverAuth\n',
  ) &&
  issue(
    'client',
    '/O=Acme, Inc./CN=client one',
    'ca',
    'subjectAltName=DNS:client.example\nextendedKeyUsage=clientAuth\n',
  ) &&
  issue('stranger', '/CN=stranger', 'other', 'extendedKeyUsage=clientAuth\n')
const withOpenssl = made ? test : test.skip

/** The app answers with `ctx.tls.peer`'s subject and names, or `none`. */
const peerEcho = async (_r: Request, platform?: unknown): Promise<Response> => {
  const tls: unknown = Reflect.get(Object(platform), 'tls')
  const peer: unknown = tls ? Reflect.get(Object(tls), 'peer') : undefined
  if (!peer) return new Response('none')
  return new Response(
    `${Reflect.get(Object(peer), 'subject')} ${Reflect.get(Object(peer), 'sans')}`,
  )
}

/** One HTTPS request with this client certificate (or none): (status, body), or `undefined` when refused. */
function get(port: number, trust: string, client?: string): Promise<[number, string] | undefined> {
  return new Promise((resolve) => {
    const identity = client
      ? { cert: readFileSync(at(`${client}.pem`)), key: readFileSync(at(`${client}.key`)) }
      : {}
    const req = request(
      {
        host: '127.0.0.1',
        servername: 'localhost',
        port,
        path: '/',
        ca: trust,
        agent: false,
        ...identity,
      },
      (res) => {
        let body = ''
        res.on('data', (c) => {
          body += c
        })
        res.on('end', () => resolve([res.statusCode ?? 0, body]))
        res.on('error', () => resolve(undefined))
      },
    )
    req.on('error', () => resolve(undefined))
    req.end()
  })
}

const quiet = { workers: 1, shutdown: { signals: false as const, timeout: 2000 } }
type Serve = (app: typeof peerEcho, options: ServeOptions) => Promise<Running>
const hosts: [string, Serve][] = [
  ['node', (app, options) => serveNode(app, options)],
  // Bun.serve can't read client certificates: Bun's node:http2 serves.
  ['bun', (app, options) => serveBun(app, options)],
]

for (const [host, serve] of hosts) {
  describe(`mutual TLS on ${host}`, () => {
    const tls = (clientCert: 'require' | 'request', clientCa: string) => ({
      cert: at('server.pem'),
      key: at('server.key'),
      clientCa,
      clientCert,
      reload: 0,
    })

    withOpenssl('require: a certificate the CA signed, or no handshake', async () => {
      const running = await serve(peerEcho, {
        ...quiet,
        listen: ['127.0.0.1:0'],
        tls: tls('require', at('ca.pem')),
      })
      const trust = readFileSync(at('ca.pem'), 'utf8')
      try {
        expect(await get(running.port, trust, 'client')).toEqual([
          200,
          'CN=client one,O=Acme\\, Inc. DNS:client.example',
        ])
        expect(await get(running.port, trust)).toBeUndefined()
        expect(await get(running.port, trust, 'stranger')).toBeUndefined()
      } finally {
        await running.stop()
      }
    })

    withOpenssl('request: through without one, with ctx.tls.peer undefined', async () => {
      // `clientCa` as the PEM text, not a path.
      const running = await serve(peerEcho, {
        ...quiet,
        listen: ['127.0.0.1:0'],
        tls: tls('request', readFileSync(at('ca.pem'), 'utf8')),
      })
      const trust = readFileSync(at('ca.pem'), 'utf8')
      try {
        expect((await get(running.port, trust, 'client'))?.[1]).toBe(
          'CN=client one,O=Acme\\, Inc. DNS:client.example',
        )
        expect(await get(running.port, trust)).toEqual([200, 'none'])
        // One the CA didn't sign counts as none.
        expect(await get(running.port, trust, 'stranger')).toEqual([200, 'none'])
      } finally {
        await running.stop()
      }
    })
  })

  describe(`a self-signed certificate on ${host}`, () => {
    test('tls: true serves one, kept across restarts', async () => {
      const work = at(`work-${host}`)
      const options: ServeOptions = {
        ...quiet,
        listen: ['127.0.0.1:0'],
        tls: true,
        env: { FYRQO_WORK_DIR: work },
      }
      const first = await serve(peerEcho, options)
      const cert = readFileSync(join(work, 'tls', 'cert.pem'), 'utf8')
      try {
        expect(first.url.protocol).toBe('https:')
        expect(await get(first.port, cert)).toEqual([200, 'none'])
      } finally {
        await first.stop()
      }
      const again = await serve(peerEcho, options)
      try {
        expect(readFileSync(join(work, 'tls', 'cert.pem'), 'utf8')).toBe(cert)
        expect(await get(again.port, cert)).toEqual([200, 'none'])
      } finally {
        await again.stop()
      }
    })
  })
}
