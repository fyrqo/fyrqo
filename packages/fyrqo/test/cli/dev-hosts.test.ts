import { afterAll, afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from 'bun:test'
import { connect } from 'node:net'
import { hostname } from 'node:os'
import { loadConfig } from '../../src/cli/config.ts'
import { RELOAD_PATH } from '../../src/cli/dev-client.ts'
import { devHosts, refuseHost } from '../../src/cli/dev-hosts.ts'
import { type DevApp, serveDev } from '../../src/cli/dev-serve.ts'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

let warned: Mock<typeof console.warn>
beforeEach(() => {
  warned = spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => warned.mockRestore())

/** The names that an app with this config answers for. */
const names = async (config: string, flags: string[] = []): Promise<string[]> => {
  const root = create({ 'fyrqo.config.ts': `export default ${config}` })
  return devHosts(await loadConfig(root, 'dev', { hosts: flags }))
}
const ask = (named: string[], host: string, headers: Record<string, string> = {}, path = '/') =>
  refuseHost(
    new Request(`http://127.0.0.1:3977${path}`, { headers: { host, ...headers } }),
    named,
    '127.0.0.1',
  )?.status

describe('the host names that the dev server answers for', () => {
  test('this machine, by any name that only it can have', () => {
    for (const host of [
      'localhost:3977',
      'tenant.localhost',
      '127.0.0.1:3977',
      '192.168.1.20',
      '[::1]',
      // With `--host`, a phone in the same network finds it by one of these.
      `${hostname().toUpperCase()}:3977`,
      `${hostname().split('.')[0]}.local:3977`,
    ])
      expect(ask([], host), host).toBeUndefined()
    for (const host of ['evil.example', 'localhost.evil.example', '127.0.0.1.evil.example'])
      expect(ask([], host), host).toBe(403)
  })

  test('those of `dev.hosts`, `--allow-host`, the site and its languages', async () => {
    const named = await names(
      `{ dev: { hosts: ['App.test', '.example.com'] }, i18n: { source: 'en', locales: ['en', 'fr'],
        routing: 'domain', domains: { 'acme.dev': 'en', 'acme.fr:3977': 'fr' }, site: 'https://www.acme.dev' } }`,
      ['web'],
    )
    for (const host of [
      'app.test:3977',
      'example.com',
      'a.example.com',
      'web:3977',
      'acme.dev',
      'acme.fr:3977',
      'www.acme.dev',
    ])
      expect(ask(named, host), host).toBeUndefined()
    for (const host of ['b.app.test', 'badexample.com', 'x.acme.dev'])
      expect(ask(named, host), host).toBe(403)
    // A browser asks for a name with other letters in ASCII.
    const others = await names(`{ dev: { hosts: ['Bücher.test:3977', '.größe.test'] } }`)
    for (const host of ['xn--bcher-kva.test:3977', 'xn--gre-6ka8i.test', 'a.xn--gre-6ka8i.test'])
      expect(ask(others, host), host).toBeUndefined()
  })

  test('another one is told which it is and how to allow it, and the terminal once', async () => {
    const refuse = () =>
      refuseHost(
        new Request('http://127.0.0.1/', { headers: { host: 'my-laptop.lan:3977' } }),
        [],
        '',
      )
    const text = `This development server does not answer for the host name "my-laptop.lan". To allow it, write dev: { hosts: ["my-laptop.lan"] } in fyrqo.config.ts, or start with --allow-host my-laptop.lan`
    expect(await refuse()?.text()).toBe(text)
    refuse()
    expect(warned.mock.calls).toEqual([[`  [fyrqo] 403: ${text}`]])
  })
})

describe('live updates and the other tools of the dev server', () => {
  const socket = (named: string[], host: string, origin: string, headers = {}) =>
    ask(named, host, { origin, ...headers }, '/__fyrqo/reload')

  test('are for the pages it serves, also through a proxy with HTTPS or a name of its own', () => {
    expect(socket([], 'localhost:3977', 'http://localhost:3977')).toBeUndefined()
    // The proxy keeps the host name.
    expect(socket(['app.test'], 'app.test', 'https://app.test')).toBeUndefined()
    // The proxy asks for the server's own address, and the page has another one.
    expect(socket(['app.test'], '127.0.0.1:3977', 'https://app.test:8443')).toBeUndefined()
    expect(
      socket([], '127.0.0.1:3977', 'https://app.test', { 'sec-fetch-site': 'same-origin' }),
    ).toBeUndefined()
  })

  test('are not for pages of another site or another local server', () => {
    expect(socket([], 'localhost:3977', 'https://evil.example')).toBe(403)
    expect(socket([], 'localhost:3977', 'http://localhost:3000')).toBe(403)
    expect(socket([], 'localhost:3977', 'null')).toBe(403)
    const inPage = { 'sec-fetch-site': 'cross-site' }
    for (const path of ['/__fyrqo/morph.js', '/__fyrqo/stack', '/_fyrqo/dev/translations'])
      expect(ask([], 'localhost:3977', inPage, path), path).toBe(403)
    expect(ask([], 'localhost:3977', inPage, '/')).toBeUndefined()
  })
})

/** A dev server with one app that answers every request with `page`. */
const serving = (host?: string) => {
  const app: DevApp = {
    name: '',
    hosts: [],
    names: [],
    prefixed: false,
    built: () => false,
    port: 0,
    portAttempts: 1,
    topic: 'reload:',
    publish: () => {},
    fetch: async () => new Response('page'),
    stop: async () => {},
  }
  return serveDev((request) => ({ app, request }), 0, { strict: false, attempts: 1, host }).server
}

test('a server for the whole network still answers for its own names and pages only', async () => {
  const server = serving('0.0.0.0')
  const status = async (path: string, headers: Record<string, string>) =>
    (await fetch(`http://127.0.0.1:${server.port}${path}`, { headers })).status
  try {
    const own = `127.0.0.1:${server.port}`
    expect(await status('/', { host: own })).toBe(200)
    expect(await status('/', { host: 'other.example' })).toBe(403)
    expect(await status(RELOAD_PATH, { host: own, origin: `http://${own}` })).toBe(200)
    expect(await status(RELOAD_PATH, { host: own, origin: 'https://other.example' })).toBe(403)
  } finally {
    await server.stop(true)
  }
})

test('a request without a Host header gets an answer, not an error', async () => {
  const server = serving()
  try {
    const answer = await new Promise<string>((resolve, reject) => {
      const client = connect(Number(server.port), '127.0.0.1', () =>
        client.write('GET / HTTP/1.0\r\n\r\n'),
      )
      let text = ''
      client.on('data', (chunk) => {
        text += chunk
      })
      client.on('end', () => resolve(text)).on('error', reject)
    })
    expect(answer).toMatch(/^HTTP\/1\.\d 4\d\d /)
  } finally {
    await server.stop(true)
  }
})
