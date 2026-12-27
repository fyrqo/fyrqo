import { afterAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { connect } from 'node:http2'
import { request as httpsRequest } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { tlsIgnored, tlsOf, withDeployArgs } from '../../src/serve/args.ts'
import { serveBun } from '../../src/serve/hosts/bun.ts'
import { serveNode } from '../../src/serve/hosts/node.ts'

// A throwaway certificate for `localhost`, made by `openssl` (on every CI image); without it these tests skip.
const dir = mkdtempSync(join(tmpdir(), 'fyrqo-tls-'))
const cert = join(dir, 'cert.pem')
const key = join(dir, 'key.pem')
const made = Bun.spawnSync(
  ['openssl', 'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes']
    .concat(['-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=localhost'])
    .concat(['-addext', 'subjectAltName=DNS:localhost']),
  { stderr: 'ignore' },
)
const withOpenssl = made.exitCode === 0 ? test : test.skip
afterAll(() => rmSync(dir, { recursive: true, force: true }))

/** The app answers with the URL it was given. */
const echo = async (request: Request): Promise<Response> => new Response(request.url)
const quiet = { http3: false, reload: 0 }

/** One HTTPS request over HTTP/1.1: (status, body). */
function overHttp1(port: number): Promise<[number, string]> {
  return new Promise((resolve, reject) => {
    const req = httpsRequest(
      `https://localhost:${port}/a?x=1`,
      { ca: readFileSync(cert) },
      (res) => {
        let body = ''
        res.on('data', (c) => {
          body += c
        })
        res.on('end', () => resolve([res.statusCode ?? 0, body]))
      },
    )
    req.on('error', reject)
    req.end()
  })
}

/** One request over HTTP/2: (status, body). */
function overHttp2(port: number): Promise<[number, string]> {
  return new Promise((resolve, reject) => {
    const session = connect(`https://localhost:${port}`, { ca: readFileSync(cert) })
    session.on('error', reject)
    const stream = session.request({ ':path': '/a?x=1' })
    let status = 0
    let body = ''
    stream.on('response', (headers) => {
      status = Number(headers[':status'])
    })
    stream.on('data', (c) => {
      body += c
    })
    stream.on('end', () => {
      session.close()
      resolve([status, body])
    })
    stream.end()
  })
}

describe('server.tls', () => {
  test('FYRQO_TLS_CERT and FYRQO_TLS_KEY take the place of the files, both or neither', () => {
    const tls = { cert: 'a.pem', key: 'a.key', http3: false }
    expect(tlsOf({ tls })).toEqual(tls)
    expect(tlsOf({ tls, env: { FYRQO_TLS_CERT: 'b.pem', FYRQO_TLS_KEY: 'b.key' } })).toEqual({
      cert: 'b.pem',
      key: 'b.key',
      http3: false,
    })
    expect(tlsOf({ tls, env: { FYRQO_TLS_CERT: 'b.pem' } })).toEqual(tls)
    expect(tlsOf({ env: { FYRQO_TLS_CERT: 'b.pem', FYRQO_TLS_KEY: 'b.key' } })).toEqual({
      cert: 'b.pem',
      key: 'b.key',
    })
  })

  test('TLS is off unless asked for, and tls: false wins over FYRQO_TLS_CERT and FYRQO_TLS_KEY', () => {
    const env = { FYRQO_TLS_CERT: 'b.pem', FYRQO_TLS_KEY: 'b.key' }
    expect(tlsOf({})).toBeUndefined()
    expect(tlsOf({ tls: false })).toBeUndefined()
    expect(tlsOf({ tls: false, env })).toBeUndefined()
    expect(tlsIgnored({ tls: false, env })).toContain('server.tls is false')
    expect(tlsIgnored({ env })).toBeUndefined()
    expect(tlsIgnored({ tls: false })).toBeUndefined()
    // Said once at start, with the other notes.
    const deployed = withDeployArgs({ tls: false, env })
    expect(deployed.tls).toBeUndefined()
    expect(deployed.notes.filter((n) => n.includes('FYRQO_TLS_CERT'))).toHaveLength(1)
  })

  for (const [name, serve] of [
    ['Node', serveNode],
    ['Bun', serveBun],
  ] as const) {
    test(`${name}: plain HTTP with no TLS config, and with tls: false and the deploy-time pair`, async () => {
      const env = { FYRQO_TLS_CERT: '/nowhere/cert.pem', FYRQO_TLS_KEY: '/nowhere/key.pem' }
      for (const extra of [{}, { tls: false, env }] as const) {
        const running = await serve(echo, {
          port: 0,
          host: '127.0.0.1',
          shutdown: { signals: false },
          ...extra,
        })
        try {
          expect(running.url.protocol).toBe('http:')
          const res = await fetch(new URL('/a', running.url))
          expect(await res.text()).toBe(new URL('/a', running.url).href)
        } finally {
          await running.stop()
        }
      }
    })
  }

  withOpenssl('Node: HTTP/2 and HTTP/1.1 on one port, and the app sees https', async () => {
    const running = await serveNode(echo, {
      port: 0,
      host: '127.0.0.1',
      shutdown: { signals: false },
      tls: { cert, key, ...quiet },
    })
    try {
      expect(running.url.protocol).toBe('https:')
      const url = `https://localhost:${running.port}/a?x=1`
      expect(await overHttp2(running.port)).toEqual([200, url])
      expect(await overHttp1(running.port)).toEqual([200, url])
    } finally {
      await running.stop()
    }
  })

  withOpenssl(
    'Bun serves HTTP/3 over UDP alongside HTTP/2 and HTTP/1.1 on one TLS port',
    async () => {
      const running = await serveBun(echo, {
        port: 0,
        host: '127.0.0.1',
        shutdown: { signals: false },
        tls: { cert, key, http3: true, reload: 0 },
      })
      try {
        const url = new URL('/quic?test=1', running.url)
        for (const protocol of ['http1.1', 'http2', 'http3'] as const) {
          const reply = await fetch(url, {
            protocol,
            tls: { rejectUnauthorized: false },
            signal: AbortSignal.timeout(3000),
          })
          expect(reply.status).toBe(200)
          expect(await reply.text()).toBe(url.href)
          if (protocol !== 'http3') {
            const alt = reply.headers.get('alt-svc')
            expect(alt).toContain('h3=":' + running.port + '"')
            expect(alt?.split(',')).toHaveLength(1)
          }
        }
      } finally {
        await running.stop()
      }
    },
  )

  withOpenssl('Bun sends the right one of many large files, over each protocol', async () => {
    // Each file is opened under a number that the next one gets as soon as it is closed.
    const letters = [...'abcdefghijklmnopqrstuvwxyz']
    for (const letter of letters) writeFileSync(join(dir, `${letter}.bin`), letter.repeat(200_000))
    const running = await serveBun(echo, {
      port: 0,
      host: '127.0.0.1',
      shutdown: { signals: false },
      static: { dir },
      tls: { cert, key, http3: true, reload: 0 },
    })
    try {
      for (const protocol of ['http1.1', 'http2', 'http3'] as const) {
        const ask = async (letter: string): Promise<boolean> => {
          const reply = await fetch(new URL(`/${letter}.bin`, running.url), {
            protocol,
            tls: { rejectUnauthorized: false },
            signal: AbortSignal.timeout(10_000),
          })
          const whole = reply.headers.get('content-length') === '200000'
          return whole && (await reply.text()) === letter.repeat(200_000)
        }
        for (let round = 0; round < 5; round++)
          expect([protocol, await Promise.all(letters.map(ask))]).toEqual([
            protocol,
            letters.map(() => true),
          ])
      }
    } finally {
      await running.stop()
    }
  })

  withOpenssl('Bun.serve: HTTPS, and the app sees https', async () => {
    const running = await serveBun(echo, {
      port: 0,
      host: '127.0.0.1',
      shutdown: { signals: false },
      tls: { cert, key, ...quiet },
    })
    try {
      expect(running.url.protocol).toBe('https:')
      expect(await overHttp1(running.port)).toEqual([
        200,
        `https://localhost:${running.port}/a?x=1`,
      ])
    } finally {
      await running.stop()
    }
  })
})

test('an unreadable cert or key never puts its value in the error: it may be a key without its PEM header', async () => {
  const { loadTls } = await import('../../src/serve/hosts/certs.ts')
  // An Ed25519 private key in base64, as short as a path.
  const bare = 'MC4CAQAwBQYDK2VwBCIEIBu0jfK0qM8rIc3uQ0vKpbSIzwh4ef/A5sGNbrBpN+8x'
  const error = await loadTls({ cert: bare, key: bare }, []).then(
    () => '',
    (e: unknown) => String(e),
  )
  expect(error).toContain("server.tls.cert: can't read the file it names")
  expect(error).not.toContain(bare)
})
