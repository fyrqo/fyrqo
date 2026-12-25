import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mockFetch } from '../../src/cli/testing/fetch.ts'
import { fetchPublic } from '../../src/server/fetch-public.ts'
import { holds } from '../../src/server/public-net.ts'
import { SWITCHES } from './fetch-public-run.ts'

/** What a call gave: its result, the requests the servers saw, the names looked up, the addresses connected to. */
interface Row {
  got: unknown
  seen: string[]
  asked: string[]
  dialled: string[]
}

const dir = mkdtempSync(join(tmpdir(), 'fyrqo-public-'))
let proxy: Server
let proxied = 0
let env: Record<string, string>
let script: string

beforeAll(async () => {
  const [cert, key] = [join(dir, 'cert.pem'), join(dir, 'key.pem')]
  const made = Bun.spawnSync(
    ['openssl', 'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1']
      .concat(['-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=example.test'])
      .concat(['-addext', 'subjectAltName=DNS:example.test']),
    { stderr: 'ignore' },
  )
  expect(made.exitCode).toBe(0)
  proxy = createServer((socket) => {
    proxied++
    socket.destroy()
  })
  await new Promise<void>((go) => proxy.listen(0, '127.0.0.1', go))
  const address = proxy.address()
  const at = `http://127.0.0.1:${typeof address === 'object' ? address?.port : ''}`
  env = {
    ...process.env,
    FYRQO_TEST_CERT: readFileSync(cert, 'utf8'),
    FYRQO_TEST_KEY: readFileSync(key, 'utf8'),
    NODE_USE_ENV_PROXY: '1',
    ...Object.fromEntries(
      ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY'].flatMap((name) => [
        [name, at],
        [name.toLowerCase(), at],
      ]),
    ),
    NO_PROXY: '',
    // Deno looks for a new version of itself through that proxy.
    DENO_NO_UPDATE_CHECK: '1',
    no_proxy: '',
  }
  const built = await Bun.build({
    target: 'node',
    entrypoints: [join(import.meta.dir, 'fetch-public-run.ts')],
  })
  const [bundle] = built.outputs
  if (!bundle || !built.success) throw new Error(built.logs.join('\n'))
  script = join(dir, 'run.mjs')
  await Bun.write(script, bundle)
})
afterAll(() => {
  proxy.close()
  rmSync(dir, { recursive: true, force: true })
})

async function rows(command: string[]): Promise<Record<string, Row>> {
  const run = Bun.spawn([...command, script], { env, stdout: 'pipe', stderr: 'pipe' })
  const [out, err] = await Promise.all([
    new Response(run.stdout).text(),
    new Response(run.stderr).text(),
  ])
  expect(await run.exited, err).toBe(0)
  return JSON.parse(out.trim().split('\n').at(-1) ?? '')
}

const refused = (host: string): string =>
  `TypeError: fetchPublic: ${host} does not lead to a public address`
const [FIRST, CLOSED] = ['93.184.216.34', '93.184.216.35']

/** What each runtime has to give: the same, up to the words of its own `AbortSignal`. */
function check(all: Record<string, Row>): void {
  const row = (name: string): Row => {
    const found = all[name]
    if (!found) throw new Error(`no row ${name}`)
    return found
  }
  const got = (name: string): unknown => row(name).got
  const gives = (name: string, value: object): void => {
    expect(got(name), name).toMatchObject(value)
  }

  // The name is there for `Host` and TLS, the connection goes to the address.
  gives('http', { method: 'GET', url: '/a?b=c', host: 'example.test' })
  expect(row('http').dialled).toEqual([FIRST])
  gives('port in the name', { host: 'example.test:8080' })
  for (const name of ['port 0', 'port 0 of https'])
    expect(row(name), name).toEqual({
      got: 'TypeError: fetch failed',
      seen: [],
      asked: [],
      dialled: [],
    })
  expect(row('to port 0')).toMatchObject({ got: 'TypeError: fetch failed', dialled: [FIRST] })
  gives('https', { host: 'example.test', sni: 'example.test' })
  gives('an address in the URL', { host: FIRST })
  expect(row('an address in the URL').asked).toEqual([])
  for (const name of ['https, a name that the certificate has not', 'https, an unknown authority'])
    expect(row(name), name).toMatchObject({ got: 'TypeError: fetch failed', seen: [] })
  expect(row('the next address').dialled).toEqual([CLOSED, FIRST])
  gives('the next address', { host: 'second.test' })
  expect(row('IPv4 first').dialled).toEqual([FIRST])

  // One address that is not public spoils the name, and nobody is asked twice about one.
  for (const name of ['mixed', 'private', 'zone', 'mapped', 'none'])
    expect(row(name), name).toEqual({
      got: refused(`${name}.test`),
      seen: [],
      asked: [`${name}.test`],
      dialled: [],
    })
  expect(row('unknown')).toMatchObject({ got: 'TypeError: fetch failed', dialled: [] })
  gives('a name that turns', { host: 'turns.test' })
  expect(row('a name that turns').asked).toEqual(['turns.test'])
  const nothing = { seen: [], asked: [], dialled: [] }
  expect(row('localhost')).toEqual({ got: refused('localhost'), ...nothing })
  expect(row('a private address')).toEqual({ got: refused('127.0.0.1'), ...nothing })

  // Each redirect.
  expect(got('to a private address')).toBe(refused('169.254.169.254'))
  expect(row('to a private address').dialled).toEqual([FIRST])
  expect(got('to a private name')).toBe(refused('private.test'))
  expect(got('to a name that turns')).toBe(refused('turns.test'))
  expect(row('to a name that turns').dialled).toEqual([FIRST, FIRST])
  expect(got('to another scheme')).toBe(
    'TypeError: fetch: file: URLs are not supported in server code',
  )
  expect(got('to itself, for ever')).toBe(
    'TypeError: fetch: more than 5 redirects (server.fetch.redirects)',
  )
  gives('to the same origin', { host: 'example.test', authorization: 'Bearer t', cookie: 'a=1' })
  gives('to another origin', { host: 'example.test', sni: 'example.test' })
  expect(got('to another origin')).not.toHaveProperty('authorization')
  expect(got('to another origin')).not.toHaveProperty('cookie')
  gives('post', { method: 'POST', body: 'words', length: '5' })
  gives('post without a body', { method: 'POST', length: '0' })
  gives('post, 307', { method: 'POST', body: 'words' })
  gives('post, 303', { method: 'GET', body: '' })
  expect(got('a body that never ends')).toStartWith('TimeoutError: ')
  expect(row('a body that never ends').dialled).toEqual([])
  expect(got('redirect: error')).toBe('TypeError: fetch failed')
  expect(row('redirect: manual')).toMatchObject({ got: 'moved', seen: ['example.test/to'] })

  // The body, as `fetch` gives it.
  for (const coding of ['gzip', 'deflate', 'raw', 'br'])
    expect(got(coding), coding).toBe('the text')
  for (const name of ['broken', 'cut']) expect(got(name), name).toBe('TypeError: fetch failed')
  // A status that `Response` has no room for, and one without a body: neither leaves a connection open.
  expect(got('odd')).toBe('TypeError: fetch failed')
  expect(got('reset')).toBe('')
  for (const name of SWITCHES) expect(got(name), name).toBe('TypeError: fetch failed')
  const switched = 'the server switched to another protocol (101)'
  expect<unknown>(all.causes).toMatchObject({
    'port 0': 'no server listens on port 0',
    ...Object.fromEntries(SWITCHES.map((name) => [name, switched])),
  })
  for (const name of ['odd', 'reset', ...SWITCHES])
    expect<unknown>(all[`${name}, later`]).toEqual([`example.test/${name}`, 'closed'])
  for (const name of ['empty', 'head']) expect(got(name), name).toBe('')
  expect<unknown>(all['the answer']).toEqual({
    status: 200,
    statusText: 'Fine',
    url: 'http://example.test/a?b=c',
    redirected: false,
    ok: true,
    many: 'a, b',
  })

  // What ends a call.
  expect(got('signal')).toStartWith('TimeoutError: ')
  expect(row('signal while the name is looked up')).toMatchObject({ dialled: [] })
  expect(got('signal while the name is looked up')).toStartWith('TimeoutError: ')
  expect(row('signal that is over')).toMatchObject(nothing)
  expect(got('signal that is over')).toStartWith('AbortError: ')
  for (const name of ['proxy', 'dispatcher', 'unix', 'tls', 'client', 'agent', 'verbose'])
    expect(row(`option ${name}`)).toEqual({
      got: `TypeError: fetchPublic: \`${name}\` is not one of its options`,
      ...nothing,
    })
  expect(got('responseBytes')).toBe(
    'TypeError: fetch: the response is over 1000 bytes (server.fetch.responseBytes)',
  )
  expect(row('allow')).toEqual({
    got: 'TypeError: fetch: other.test is not in server.fetch.allow',
    ...nothing,
  })
  expect(got('timeoutMs')).toBe(
    'TimeoutError: fetch: no answer within 200 ms (server.fetch.timeoutMs)',
  )
  expect(String(all.hostless)).toBe(
    'TypeError: fetchPublic: this host cannot connect to an address that was checked',
  )
  expect(proxied).toBe(0)
}

describe('fetchPublic over real sockets, with a proxy in the environment', () => {
  test('on Bun', async () => check(await rows([process.execPath])), 30_000)
  test('on Node', async () => check(await rows(['node'])), 30_000)
  const deno = Bun.which('deno')
  test.skipIf(!deno)('on Deno', async () => check(await rows([deno ?? '', 'run', '-A'])), 30_000)
})

test('the function of the package refuses this machine and private addresses', async () => {
  for (const url of [
    'http://localhost:1/',
    'http://127.0.0.1:1/',
    'http://[::1]:1/',
    'http://2130706433/',
    'https://169.254.169.254/latest/meta-data/',
    new URL('http://10.0.0.1/'),
  ])
    await expect(fetchPublic(url)).rejects.toThrow('does not lead to a public address')
  await expect(fetchPublic('ftp://example.com/')).rejects.toThrow('ftp: URLs are not supported')
  await expect(fetchPublic('http://a:b@example.com/')).rejects.toThrow('user name or a password')
  await expect(fetchPublic('nothing')).rejects.toThrow('nothing is not a valid URL')
})

test('a Deno that is too old refuses', () => {
  expect(['2.9.0', '2.10.1', '3.0.0', undefined].map(holds)).toEqual([true, true, true, true])
  expect(['2.8.4', '2.2.12', '1.46.3'].map(holds)).toEqual([false, false, false])
})

test('`mockFetch` answers for it, after the check of the address', async () => {
  const mock = mockFetch({ 'https://example.com/': { a: 1 }, 'http://10.0.0.1/': { a: 2 } })
  try {
    expect(await (await fetchPublic('https://example.com/')).json()).toEqual({ a: 1 })
    await expect(fetchPublic('http://10.0.0.1/')).rejects.toThrow(
      'does not lead to a public address',
    )
  } finally {
    mock.restore()
  }
})
