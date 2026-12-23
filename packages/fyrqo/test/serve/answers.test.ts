/** What an app answers arrives as it is: each kind of answer, to each method, over each protocol, on every host. */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { type ClientHttp2Session, connect } from 'node:http2'
import { Agent, request as httpsRequest } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ADDRESSES, app } from './answers-app.ts'
import {
  endProcesses,
  RUNTIMES,
  type Runtime,
  type ServerProcess,
  serveProcess,
} from './processes.ts'

const work = mkdtempSync(join(tmpdir(), 'fyrqo-answers-'))
afterAll(() => {
  endProcesses()
  rmSync(work, { recursive: true, force: true })
})

/** A certificate for `localhost`, made by `openssl` (on every CI image). */
const [cert, key] = [join(work, 'cert.pem'), join(work, 'key.pem')]
const openssl = Bun.spawnSync(
  ['openssl', 'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes']
    .concat(['-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=localhost'])
    .concat(['-addext', 'subjectAltName=DNS:localhost']),
  { stderr: 'ignore' },
)

const PROTOCOLS: Record<Runtime, readonly ('HTTP/1.1' | 'HTTP/2')[]> = {
  bun: ['HTTP/1.1'],
  node: ['HTTP/1.1', 'HTTP/2'],
  deno: ['HTTP/1.1', 'HTTP/2'],
}

/** Whatever a host adds on its own: how the body is sent, the date. */
const OWN = new Set(['connection', 'content-length', 'date', 'keep-alive', 'transfer-encoding'])

type Fields = Record<string, string | string[] | undefined>
/** An answer as text: the status, the app's headers, the body, and how it ended. */
const told = (status: unknown, headers: Fields, body: Uint8Array, end: string): string => {
  const names = Object.keys(headers).filter((name) => !OWN.has(name) && !name.startsWith(':'))
  const lines = names.sort().map((name) => `${name}: ${[headers[name]].flat().join(' | ')}`)
  const sum = createHash('sha1').update(body).digest('hex').slice(0, 8)
  return [status, ...lines, `${body.byteLength} bytes ${sum}`, end].join('\n')
}

interface Ask {
  method: string
  path: string
  body?: string
}
type Asks = (ask: Ask) => Promise<string>

/** What the app itself answers, without any server. */
const itself: Asks = async ({ method, path, body }) => {
  const answer = await app(
    new Request(`https://localhost${path}`, { method, ...(body ? { body } : {}) }),
  )
  const headers: Fields = Object.fromEntries(answer.headers)
  const cookies = answer.headers.getSetCookie()
  if (cookies.length) headers['set-cookie'] = cookies
  return told(answer.status, headers, await answer.bytes(), 'ended')
}

const LATE = 5000

/** Over HTTP/1.1, on connections that are used again. */
const over1 =
  (port: number, agent: Agent): Asks =>
  ({ method, path, body }) =>
    new Promise((resolve) => {
      const req = httpsRequest({ host: 'localhost', port, method, path, agent }, (res) => {
        const pieces: Uint8Array[] = []
        const done = (end: string): void => {
          clearTimeout(timer)
          resolve(told(res.statusCode, res.headers, Buffer.concat(pieces), end))
        }
        const timer = setTimeout(() => done('never ended'), LATE)
        res.on('data', (piece: Uint8Array) => pieces.push(piece))
        res.on('end', () => done('ended')).on('error', (e) => done(e.message))
      })
      req.on('error', (e) => resolve(e.message))
      req.end(body)
    })

/** Over HTTP/2, all on one connection. */
const over2 =
  (session: ClientHttp2Session): Asks =>
  ({ method, path, body }) =>
    new Promise((resolve) => {
      const stream = session.request({ ':method': method, ':path': path }, { endStream: !body })
      const pieces: Uint8Array[] = []
      let headers: Fields = {}
      const done = (end: string): void => {
        clearTimeout(timer)
        resolve(told(headers[':status'], headers, Buffer.concat(pieces), end))
      }
      const timer = setTimeout(() => done('never ended'), LATE)
      stream.on('response', (got) => {
        headers = { ...got }
      })
      stream.on('data', (piece: Uint8Array) => pieces.push(piece))
      stream.on('close', () => done('ended')).on('error', (e) => done(e.message))
      if (body) stream.end(body)
    })

const small = 'x=1'
const large = 'x'.repeat(1_000_000)
const ASKS: readonly Ask[] = [
  ...ADDRESSES.flatMap((path) => [
    ...['GET', 'HEAD', 'OPTIONS', 'DELETE'].map((method) => ({ method, path })),
    { method: 'POST', path: `${path}?read`, body: small },
    // Nobody reads it: the answer is whole, and the next one on the connection comes.
    { method: 'POST', path, body: small },
  ]),
  ...['/text', '/no-content', '/who', '/pieces'].flatMap((path) => [
    { method: 'PUT', path: `${path}?read`, body: large },
    { method: 'PUT', path, body: large },
  ]),
]

describe.each([...RUNTIMES])('on %s', (runtime) => {
  let server: ServerProcess
  beforeAll(async () => {
    const source = `(await import(${JSON.stringify(join(import.meta.dir, 'answers-app.ts'))})).app`
    server = await serveProcess(runtime, source, { tls: { cert, key, reload: 0 } })
    const agent = new Agent({ ca: readFileSync(cert), keepAlive: true, maxSockets: 1 })
    for (let i = 0; i < 200; i++) {
      const answer = await over1(server.port, agent)({ method: 'GET', path: '/text' })
      if (answer.startsWith('200')) break
      await Bun.sleep(50)
    }
    agent.destroy()
  }, 30_000)

  for (const protocol of openssl.exitCode === 0 ? PROTOCOLS[runtime] : [])
    test(`every answer arrives as it is over ${protocol}`, async () => {
      const ca = readFileSync(cert)
      const agent = new Agent({ ca, keepAlive: true, maxSockets: 4 })
      const session =
        protocol === 'HTTP/2' ? connect(`https://localhost:${server.port}`, { ca }) : undefined
      const ask = session ? over2(session) : over1(server.port, agent)
      try {
        const [got, want] = await Promise.all(
          [ask, itself].map(async (asks) => {
            const answers: Record<string, string> = {}
            const waiting = [...ASKS]
            const next = async (): Promise<void> => {
              for (let one = waiting.shift(); one; one = waiting.shift())
                answers[`${one.method} ${one.path} ${one.body?.length ?? 0}`] = await asks(one)
            }
            await Promise.all([next(), next(), next(), next()])
            return answers
          }),
        )
        expect(got).toEqual(want ?? {})
      } finally {
        session?.destroy()
        agent.destroy()
      }
    }, 30_000)
})
