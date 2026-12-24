/**
 * The access checks the guide prints, run as they are printed: each sample is cut out of its page, put in an app, and
 * asked by visitors who may come in and by visitors who may not.
 */
import type { Database } from 'bun:sqlite'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { API_DOCS_PATH, OPENAPI_PATH } from '#config/defaults'
import { type AuthHook, credentials } from '#openapi/client'
import { loadConfig } from '../../src/cli/config.ts'
import { onlyAddresses, pathCheckWarning } from '../../src/cli/path-checks.ts'
import type { LoadedApp } from '../../src/cli/testing/app.ts'
import { testClient } from '../../src/cli/testing/client.ts'
import { clock } from '../../src/cli/testing/clock.ts'
import { mockFetch } from '../../src/cli/testing/fetch.ts'
import { pathChecks } from '../../src/compiler/path-checks.ts'
import { buildApp } from './fixtures/app.ts'
import { intro, pages, samples, section, typescript } from './fixtures/guide.ts'
import { CONFIG, guideApps, withTables } from './fixtures/guide-apps.ts'

const { write, load, close } = guideApps()
afterAll(close)
const start = (...app: Parameters<typeof write>): Promise<LoadedApp> => load(write(...app))

/** A visitor with no session. `as()` signs it in. */
const signedOut = (app: LoadedApp) => testClient(app)
type Visitor = ReturnType<typeof signedOut>

/** A built app's server, for a request with a host's `platform`. */
interface Server {
  handler: (request: Request, platform: unknown) => Promise<Response>
}

/** A page whose text tells whether a visitor got in. */
const SECRET = 'export default function Page() { return <p>SECRET</p> }'

/** What a signed-out visitor, a member and an admin get: `[status, saw the section]` each. */
async function visit(app: LoadedApp, what: string, headers: Record<string, string> = {}) {
  const [method = '', url = ''] = what.split(' ')
  const guest = signedOut(app)
  const ask = async (client: Visitor): Promise<string> => {
    const { origin } = new URL(url, 'http://localhost')
    const response = await client.fetch(
      new Request(new URL(url, 'http://localhost'), {
        method,
        headers: { accept: 'text/html', 'accept-language': 'en', origin, ...headers },
        ...(method === 'POST' ? { body: new URLSearchParams({ name: 'x' }) } : {}),
      }),
    )
    const seen = (await response.text()).includes('SECRET') ? ' SECRET' : ''
    return `${response.status}${seen}`
  }
  return [
    await ask(guest),
    await ask(guest.as({ userId: '2', role: 'member' })),
    await ask(guest.as({ userId: '1', role: 'admin' })),
  ]
}
const visits = async (app: LoadedApp, addresses: string[], headers?: Record<string, string>) =>
  Object.fromEntries(
    await Promise.all(addresses.map(async (a) => [a, await visit(app, a, headers)] as const)),
  )

describe('openapi.md, "Security schemes"', () => {
  const printed = samples(section('openapi.md', '## Security schemes'))
  const files = {
    ...printed,
    // Two endpoints of the reader's own. The second names no scheme, so it takes `defaultSecurity`: a token.
    'src/routes/api/customers/+server.ts': `export const GET = route({ security: ['bearer', 'apiKey'] }, async () => json(['SECRET']))
      export const DELETE = route({ security: ['bearer', 'apiKey'] }, async () => json('SECRET'))`,
    'src/routes/api/invoices/+server.ts': `export const GET = route({}, async () => json(['SECRET']))`,
    'src/lib/auth.ts': `
      export const userOfToken = async (token) => (token === 'token-of-ann' ? { id: 'ann' } : undefined)
      export const userOfKey = async (key) => (key === 'key-of-ci' ? { id: 'ci' } : undefined)`,
  }
  const config = printed['fyrqo.config.ts'] ?? ''
  const line = /^.*securityCheck: 'enforce'.*\n/m

  test('the config prints the setting the page calls optional', () => {
    expect(config).toMatch(line)
  })

  for (const [mode, text] of [
    ["securityCheck: 'enforce'", config],
    ['securityCheck left out', config.replace(line, '')],
  ] as const)
    describe(mode, () => {
      let app: LoadedApp
      beforeAll(async () => {
        app = await start({ ...files, 'fyrqo.config.ts': text })
      })
      const ask = async (what: string, headers: Record<string, string> = {}): Promise<Response> => {
        const [method = '', path = ''] = what.split(' ')
        return app(new Request(`http://localhost${path}`, { method, headers }))
      }
      const status = async (what: string, headers?: Record<string, string>): Promise<number> =>
        (await ask(what, headers)).status

      test('no route answers without a verified credential', async () => {
        const wrong = [
          {},
          { authorization: 'Bearer wrong' },
          { authorization: 'Bearer ' },
          { authorization: 'Basic YW5uOng=' },
          { authorization: 'token-of-ann' },
          { 'x-api-key': 'wrong' },
          { 'x-api-key': '' },
          { 'x-api-key': 'token-of-ann' },
          { authorization: 'Bearer key-of-ci' },
          { authorization: 'Bearer wrong', 'x-api-key': 'wrong' },
        ]
        const got: Record<string, number> = {}
        for (const route of [
          'GET /api/me',
          'HEAD /api/me',
          'GET /api/customers',
          'DELETE /api/customers',
          'GET /api/invoices',
        ])
          for (const headers of wrong)
            got[`${route} ${JSON.stringify(headers)}`] = await status(route, headers)
        expect(got).toEqual(Object.fromEntries(Object.keys(got).map((k) => [k, 401])))
        const wrongToken = { authorization: 'Bearer wrong' }
        const refused = await ask('GET /api/me', wrongToken)
        expect(refused.headers.get('content-type')).toStartWith('application/problem+json')
        const key = 'ApiKey name="X-Api-Key", in="header"'
        expect(refused.headers.get('www-authenticate')).toBe(`Bearer, ${key}`)
        const tokenOnly = await ask('GET /api/invoices', wrongToken)
        expect(tokenOnly.headers.get('www-authenticate')).toBe('Bearer')
      })

      test('each accepted credential opens the routes that name it', async () => {
        const token = { authorization: 'Bearer token-of-ann' }
        const key = { 'x-api-key': 'key-of-ci' }
        expect(await (await ask('GET /api/me', token)).json()).toEqual({ id: 'ann' })
        expect(await (await ask('GET /api/me', key)).json()).toEqual({ id: 'ci' })
        expect(await status('HEAD /api/me', key)).toBe(200)
        expect(await status('GET /api/me', { authorization: 'bearer token-of-ann' })).toBe(200)
        expect(await status('GET /api/me', { authorization: 'Bearer wrong', ...key })).toBe(200)
        // A route the list does not name takes a token only.
        expect(await status('GET /api/invoices', token)).toBe(200)
        expect(await status('GET /api/invoices', key)).toBe(401)
        expect(await status('DELETE /api/customers', token)).toBe(200)
      })

      test('the typed client learns from the 401 what to send, a token or a key', async () => {
        type Api = { '/api/me': { get: { response: { id: string } } } }
        const id = async (give: AuthHook): Promise<unknown[]> => {
          const client = testClient<Api>(app, { auth: credentials(give) })
          const ask = async (): Promise<unknown> => {
            const answer = await client.get('/api/me', { throw: false })
            return answer.ok ? answer.data : answer.status
          }
          return [await ask(), await ask()]
        }
        // `'enforce'` answers before the app's code runs, so the client may ask again at once.
        const first = (user: { id: string }) => (mode.endsWith("'enforce'") ? user : 401)
        const [ann, ci] = [{ id: 'ann' }, { id: 'ci' }]
        expect(await id(({ type }) => (type === 'http' ? 'token-of-ann' : null))).toEqual([
          first(ann),
          ann,
        ])
        expect(await id(({ type }) => (type === 'apiKey' ? 'key-of-ci' : null))).toEqual([
          first(ci),
          ci,
        ])
      })

      test('the public route needs none', async () => {
        expect(await status('OPTIONS /api/me')).toBe(204)
        expect(await status('OPTIONS /api/me', { 'x-api-key': 'wrong' })).toBe(204)
      })
    })
})

test('openapi.md, "The reference page": closed at each address, and the build does not warn', async () => {
  const root = write({
    'fyrqo.config.ts': `import { apiDocs, openapi, sessions } from 'fyrqo/plugins'
      export default defineConfig({
        plugins: [
          sessions(),
          openapi({ info: { title: 'SECRET', version: '1.0.0' } }),
          apiDocs({ clients: ['billing'] }),
        ],
        clients: { billing: { openapi: './billing.json' } },
        i18n: { source: 'en', locales: ['en', 'es'] },
      })`,
    'billing.json': JSON.stringify({
      openapi: '3.1.0',
      info: { title: 'SECRET billing', version: '1.0.0' },
      paths: {},
    }),
    ...samples(section('openapi.md', '### The reference page')),
    'src/routes/api/notes/+server.ts': 'export const GET = route({}, async () => json([]))',
  })
  const config = await loadConfig(root, 'production')
  expect(config.i18n && pathCheckWarning(config, config.i18n)).toBeUndefined()

  const app = await load(root)
  const open = ['403', '403', '200 SECRET']
  const everybody = (status: string): string[] => [status, status, status]
  const expected = {
    'GET /openapi.json': open,
    'GET /openapi.json?x=1': open,
    'GET /docs/api': open,
    'GET /docs/api/billing': open,
    'GET /%64ocs/api': open,
    'GET /docs/%61pi/billing': open,
    'HEAD /docs/api': ['403', '403', '200'],
    'GET /docs/api/': everybody('308'),
    'GET /es/docs/api': everybody('404'),
    'GET /es/openapi.json': everybody('404'),
    'GET /DOCS/API': everybody('404'),
    'GET /api/notes': everybody('200'),
  }
  expect(await visits(app, Object.keys(expected))).toEqual(expected)
})

describe('middleware.md, "Protect a section"', () => {
  const text = section('middleware.md', '## Protect a section')
  const layout = samples(text)['src/routes/admin/+layout.tsx'] ?? ''
  const own = { findUser: 'src/lib/users.ts' }
  const first = samples(intro('middleware.md'))
  const files = {
    ...first,
    'src/routes/admin/+layout.tsx': layout,
    'src/routes/v1/admin/+layout.tsx': layout.replace("'/admin'", "'/v1/admin'"),
    'src/lib/users.ts': `const users = { 1: { name: 'Ann', role: 'admin' }, 2: { name: 'Bob', role: 'member' } }
      export const findUser = async (id) => users[id]`,
    'src/routes/login/+page.tsx': 'export default function Login() { return <p>Sign in</p> }',
    'src/routes/admin/+page.tsx': SECRET,
    'src/routes/admin/users/+page.tsx': `export const action = () => ({ saved: true })\n${SECRET}`,
    'src/routes/admin/export/+server.ts': `export const GET = () => json('SECRET')`,
    'src/routes/v1/admin/report/+server.ts': `export const GET = () => json('SECRET')`,
    'src/locales/es.po':
      'msgctxt "route"\nmsgid "admin"\nmsgstr "gestión"\n\nmsgctxt "route"\nmsgid "users"\nmsgstr "usuarios"\n',
  }
  const translated = `i18n: { source: 'en', locales: ['en', 'es'], translatePaths: true`
  const from = (i18n: string, more: Record<string, string> = {}): Promise<LoadedApp> =>
    start(
      {
        ...files,
        ...more,
        'fyrqo.config.ts': `import { sessions } from 'fyrqo/plugins'
          export default defineConfig({ plugins: [sessions()], api: { version: { header: 'Api-Version' } }, ${i18n} })`,
      },
      own,
    )

  /** Signed out: to the login page. A member: refused. An admin: the section. */
  const guarded = (addresses: string[]) =>
    Object.fromEntries(addresses.map((a) => [a, ['303', '403', '200 SECRET']]))

  test('every address of the section is closed: plain, prefixed, translated, encoded', async () => {
    const app = await from(`${translated} }`)
    const addresses = [
      'GET /admin',
      'GET /admin/users',
      'POST /admin/users',
      'GET /admin/users?tab=1',
      'GET /admin/export',
      'GET /%61dmin/users',
      'GET /es/admin',
      'GET /es/admin/users',
      'GET /es/gesti%C3%B3n',
      'GET /es/gesti%C3%B3n/usuarios',
      'POST /es/gesti%C3%B3n/usuarios',
      'GET /es/gesti%c3%b3n/usuarios',
      'GET /es/%67esti%C3%B3n/usuarios',
      'GET /es/admin/export',
    ]
    expect(await visits(app, addresses)).toEqual(guarded(addresses))
    const signIn = await app(new Request('http://localhost/admin'))
    expect(signIn.headers.get('location')).toBe('/login')
  })

  test('with a prefix for every locale', async () => {
    const app = await from(`${translated}, routing: 'prefix' }`)
    const addresses = [
      'GET /en/admin/users',
      'GET /es/admin/users',
      'GET /es/gesti%C3%B3n/usuarios',
    ]
    expect(await visits(app, addresses)).toEqual(guarded(addresses))
  })

  test('with a domain for each locale, whatever the port', async () => {
    const app = await from(
      `${translated}, routing: 'domain', domains: { 'acme.dev': 'en', 'acme.es': 'es' } }`,
    )
    const addresses = [
      'GET http://acme.dev/admin/users',
      'GET http://acme.es/admin/users',
      'GET http://acme.es/gesti%C3%B3n/usuarios',
      'GET http://acme.es:3000/gesti%C3%B3n/usuarios',
      'GET http://other.example/admin/users',
    ]
    expect(await visits(app, addresses)).toEqual(guarded(addresses))
  })

  test('a version picked by the header', async () => {
    const app = await from(`${translated} }`)
    const version = { 'api-version': '1' }
    const addresses = ['GET /v1/admin/report', 'GET /admin/report', 'GET /es/v1/admin/report']
    expect(await visits(app, addresses, version)).toEqual(guarded(addresses))
  })

  test('the route by its name, as the page reads it: in `before`, and in `handle`', async () => {
    const [, id] = /`(ctx\.route\.id)`, in `handle` and in every other hook/.exec(text) ?? []
    const hooks = `export const handle = async ({ ctx, resolve }) => {
        ctx.locals.user = { role: 'admin' }
        const id = ${id}
        const response = await resolve(ctx)
        response.headers.set('x-handle', id)
        return response
      }
      export const before = [(ctx) => ctx.setHeader('x-before', ${id})]`
    const names = async (app: LoadedApp, url: string, headers: Record<string, string> = {}) => {
      const request = new Request(new URL(url, 'http://localhost'), {
        headers: { accept: 'text/html', 'accept-language': 'en', ...headers },
      })
      const { headers: got } = await app(request)
      return [got.get('x-before'), got.get('x-handle')]
    }
    const users = ['/admin/users', '/admin/users']

    const prefixed = await from(`${translated} }`, { 'src/hooks.ts': hooks })
    for (const url of [
      '/admin/users?tab=1',
      '/es/admin/users',
      '/es/gesti%C3%B3n/usuarios',
      '/es/%67esti%c3%b3n/usuarios',
    ])
      expect([url, ...(await names(prefixed, url))]).toEqual([url, ...users])
    // The version a header picks is in the name.
    expect(await names(prefixed, '/admin/report', { 'api-version': '1' })).toEqual([
      '/v1/admin/report',
      '/v1/admin/report',
    ])

    const domains = await from(
      `${translated}, routing: 'domain', domains: { 'acme.dev': 'en', 'acme.es': 'es' } }`,
      { 'src/hooks.ts': hooks },
    )
    for (const url of [
      'http://acme.dev/admin/users',
      'http://acme.es/gesti%C3%B3n/usuarios',
      'http://acme.es:3000/gesti%C3%B3n/usuarios',
    ])
      expect([url, ...(await names(domains, url))]).toEqual([url, ...users])
  })

  test('the account page of the first samples: a sign-in, then the name `handle` shares', async () => {
    const guest = signedOut(await from(`${translated} }`))
    const refused = await guest.fetch('/account')
    expect([refused.status, refused.headers.get('location')]).toEqual([303, '/login'])
    const page = await (await guest.as({ userId: '2' }).fetch('/account')).text()
    expect(page).toContain('Hello Bob')
  })
})

describe('middleware.md, the hooks', () => {
  const hooks = section('middleware.md', '## Before and after hooks')
  const files = {
    'fyrqo.config.ts': CONFIG,
    ...samples(hooks.split('\n### ', 1)[0] ?? ''),
    'src/channels/chat.ts': `
      export const contract = channel({ client: {}, server: { hello: s.string() } })
      export const join = (conn) => conn.emit('hello', conn.locals.room)
      ${samples(section('middleware.md', '### Channel connections'))['src/channels/chat.ts']}`,
    'src/lib/users.ts': `
      const users = { 1: { id: '1', rooms: ['lobby', 'staff'] }, 2: { id: '2', rooms: ['lobby'] } }
      export const findUser = async (id) => users[id]`,
    'src/lib/rooms.ts': `export const mayJoin = async (user, room) => user.rooms.includes(room)`,
  }
  let app: LoadedApp
  let db: Database
  beforeAll(async () => {
    const root = write(files)
    db = withTables(root, 'CREATE TABLE visits (route); CREATE TABLE orders (user, sku)')
    app = await load(root)
  })
  const order = (client: Visitor, headers: Record<string, string> = {}) =>
    client.fetch('/orders', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ sku: 'lamp' }),
    })

  test('an order is made for the user of the session, and for nobody else', async () => {
    const guest = signedOut(app)
    expect((await order(guest)).status).toBe(401)
    // What a visitor writes into a cookie of its own is no identity.
    expect((await order(guest, { cookie: 'user=1; userId=1' })).status).toBe(401)
    expect((await order(guest.as({ userId: '2' }))).status).toBe(201)
    expect(db.query('SELECT * FROM orders').all()).toEqual([{ user: '2', sku: 'lamp' }])
  })

  test('a channel lets a user into the rooms that user may join', async () => {
    const open = async (client: Visitor, room: string): Promise<number> => {
      const response = await client.fetch(`/_fyrqo/ch/chat?room=${room}`, {
        headers: { accept: 'text/event-stream' },
      })
      await response.body?.cancel()
      return response.status
    }
    const guest = signedOut(app)
    expect(await open(guest, 'lobby')).toBe(401)
    expect(await open(guest.as({ userId: '2' }), 'lobby')).toBe(200)
    expect(await open(guest.as({ userId: '2' }), 'staff')).toBe(403)
    expect(await open(guest.as({ userId: '1' }), 'staff')).toBe(200)
  })
})

const printed = (heading: string, name: string): Record<string, string> => ({
  [name]: samples(section('sessions.md', heading))[name] ?? '',
})
const signInPage = printed('## Sessions', 'src/routes/login/+page.tsx')

test('sessions.md: the guards know an admin by what the sign-in stored', async () => {
  const root = write({
    'fyrqo.config.ts': CONFIG,
    ...signInPage,
    ...printed('## Guards', 'src/routes/admin/+layout.tsx'),
    'src/routes/admin/+page.tsx': SECRET,
    ...printed('## Audit events', 'src/routes/api/orders/[id]/refund/+server.ts'),
    'src/lib/auth.ts': `
      const users = { ann: { id: '1', role: 'admin' }, bob: { id: '2', role: 'member' } }
      export const signIn = async (form) =>
        form.get('password') === 'right' ? users[form.get('user')] : undefined`,
  })
  const db = withTables(
    root,
    `CREATE TABLE orders (id, refunded); INSERT INTO orders VALUES ('42', 0)`,
  )
  const app = await load(root)
  /** What a visitor gets, signed in through the form when it has a name: the section, then a refund. */
  const visit = async (user?: string, password = 'right'): Promise<string[]> => {
    const visitor = signedOut(app)
    const ask = async (path: string, init: RequestInit = {}): Promise<string> => {
      const headers = { accept: 'text/html', origin: 'http://localhost' }
      const response = await visitor.fetch(path, { ...init, headers })
      return `${response.status}${(await response.text()).includes('SECRET') ? ' SECRET' : ''}`
    }
    if (user) await ask('/login', { method: 'POST', body: new URLSearchParams({ user, password }) })
    return [await ask('/admin'), await ask('/api/orders/42/refund', { method: 'POST' })]
  }
  expect(await visit()).toEqual(['303', '403'])
  expect(await visit('bob')).toEqual(['403', '403'])
  expect(await visit('ann', 'wrong')).toEqual(['303', '403'])
  const refunded = () => db.query('SELECT refunded FROM orders').get()
  expect(refunded()).toEqual({ refunded: 0 })
  expect(await visit('ann')).toEqual(['200 SECRET', '200'])
  expect(refunded()).toEqual({ refunded: 1 })
})

test('sessions.md, "Step-up": a sign-in older than five minutes is asked again', async () => {
  const guard = Object.values(samples(section('sessions.md', '## Guards'))).find((code) =>
    code.includes('authAge()'),
  )
  const app = await start({
    'fyrqo.config.ts': CONFIG,
    'src/routes/transfer/+page.tsx': `import type { RequestContext } from 'fyrqo'
      ${guard}
      ${SECRET}`,
    ...signInPage,
    'src/lib/auth.ts': "export const signIn = async () => ({ id: '1', role: 'member' })",
  })
  const visitor = signedOut(app)
  const ask = async (): Promise<string[]> => {
    const answer = await visitor.fetch('/transfer')
    const seen = (await answer.text()).includes('SECRET')
    return [String(answer.status), seen ? 'SECRET' : (answer.headers.get('location') ?? '')]
  }
  expect(await ask()).toEqual(['303', '/login?step-up=1'])
  const headers = { origin: 'http://localhost' }
  await visitor.fetch('/login', { method: 'POST', headers, body: new URLSearchParams() })
  try {
    expect(await ask()).toEqual(['200', 'SECRET'])
    clock.advance('301s')
    expect(await ask()).toEqual(['303', '/login?step-up=1'])
  } finally {
    clock.restore()
  }
})

test('deployment.md, "Mutual TLS": the endpoint answers the certificate it names', async () => {
  const path = 'src/routes/api/invoices/[id]/+server.ts'
  const printed = samples(section('deployment.md', '#### Mutual TLS'))[path]
  const { serverEntry } = await buildApp(
    write({ 'fyrqo.config.ts': 'export default {}', [path]: printed ?? '' }),
  )
  const app: Server = await import(serverEntry)
  const ask = async (sans?: string[]): Promise<number> => {
    const peer = { subject: 'CN=billing', sans, fingerprint256: '4F', notAfter: '2027-03-01' }
    const platform = sans ? { tls: { peer } } : {}
    return (await app.handler(new Request('http://localhost/api/invoices/7'), platform)).status
  }
  expect(await ask()).toBe(403)
  expect(await ask(['URI:spiffe://prod/search'])).toBe(403)
  expect(await ask(['URI:spiffe://prod/billing'])).toBe(200)
})

test('rust-backend.md, "Outbound HTTP": a visitor picks the post, not another address of the service', async () => {
  const { serverEntry } = await buildApp(
    write({
      'fyrqo.config.ts': 'export default {}',
      ...samples(section('rust-backend.md', '## Outbound HTTP').split('\n## ', 1)[0] ?? ''),
    }),
  )
  const app: Server = await import(serverEntry)
  const cms = mockFetch({ 'https://cms.example/*': { title: 'A post' } })
  try {
    for (const slug of ['hello', '..%2Fdrafts%2Fmerger', 'hello%3Fstatus%3Ddraft', 'hello%23top'])
      await app.handler(new Request(`http://localhost/blog/${slug}`), {
        env: { CMS_URL: 'https://cms.example', CMS_TOKEN: 'token' },
      })
    expect(cms.calls.map((call) => call.url)).toEqual([
      'https://cms.example/posts/hello',
      'https://cms.example/posts/..%2Fdrafts%2Fmerger',
      'https://cms.example/posts/hello%3Fstatus%3Ddraft',
      'https://cms.example/posts/hello%23top',
    ])
  } finally {
    cms.restore()
  }
})

test("plugins.md: the Rust half is the example app's, whole", () => {
  const { 'server/src/lib.rs': printed = '' } = samples(section('plugins.md', '## Rust'))
  const [half = ''] = /^impl fyrqo::Plugin for Tenant \{[\s\S]*?^\}$/m.exec(printed) ?? []
  expect(half).toContain('fn before<')
  const example = join(import.meta.dir, '../../../../examples/rust-app/server/src/lib.rs')
  expect(readFileSync(example, 'utf8')).toContain(half)
})

describe('every page of the guide', () => {
  const found = (faults: (code: string) => string[]): string[] =>
    pages().flatMap((page) =>
      typescript(page)
        .flatMap(faults)
        .map((fault) => `${page}: ${fault}`),
    )

  test('has samples to read', () => {
    expect(pages().flatMap(typescript).length).toBeGreaterThan(400)
  })

  test('no sample decides by the path of the address, unless that is the only one', () => {
    const lines = (code: string): string[] =>
      pathChecks(
        [{ file: 'sample.tsx', source: code }],
        onlyAddresses([OPENAPI_PATH, API_DOCS_PATH]),
      ).map(({ line }) => code.split('\n')[line - 1] ?? '')
    expect(found(lines)).toEqual([])
  })

  test('a call puts what the visitor sent into an address encoded', () => {
    const raw = (code: string): string[] =>
      [...code.matchAll(/fetch\(\s*`([^`]*)`/g)].flatMap(([, address = '']) =>
        [...address.matchAll(/\$\{([^}]*(?:params|search|\.value)\b[^}]*)\}/g)]
          .map(([, value = '']) => value)
          .filter((value) => !value.startsWith('encodeURIComponent(')),
      )
    expect(found(raw)).toEqual([])
  })
})
