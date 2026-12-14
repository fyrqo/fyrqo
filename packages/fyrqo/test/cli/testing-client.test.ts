import { describe, expect, test } from 'bun:test'
import { testClient } from '../../src/cli/testing/client.ts'
import { mockFetch } from '../../src/cli/testing/fetch.ts'
import { SESSION_COOKIE, SESSION_SECRET_ENV } from '../../src/config/defaults.ts'
import { openSession } from '../../src/server/session.ts'

const secret = 'a-test-key-of-at-least-32-characters!'

/** An app that answers with the session its cookie `name` holds, opened as the server opens it. */
const sessionApp =
  (name: string) =>
  async (request: Request): Promise<Response> => {
    const raw = (request.headers.get('cookie') ?? '')
      .split('; ')
      .find((c) => c.startsWith(`${name}=`))
      ?.slice(name.length + 1)
    const payload = raw ? await openSession(raw, [secret], name) : null
    return Response.json(payload && { data: payload.d, signedIn: payload.r === payload.c })
  }

describe('testClient as()', () => {
  test('a client of its own with a session the app opens, signed in now', async () => {
    const app = Object.assign(sessionApp('sid'), { session: { cookie: 'sid', secret } })
    const anon = testClient(app)
    const admin = anon.as({ user: 'ann', role: 'admin' })
    expect(await (await admin.fetch('/')).json()).toEqual({
      data: { user: 'ann', role: 'admin' },
      signedIn: true,
    })
    // The first client keeps its own jar: still nobody.
    expect(await (await anon.fetch('/')).json()).toBeNull()
    expect(anon.cookies.size).toBe(0)
    expect(admin.cookies.has('sid')).toBe(true)
  })

  test('options win over the app; the default cookie name and SESSION_SECRET otherwise', async () => {
    const before = process.env[SESSION_SECRET_ENV]
    process.env[SESSION_SECRET_ENV] = `${secret},an-older-key-of-at-least-32-characters`
    try {
      const fromEnv = testClient(sessionApp(SESSION_COOKIE)).as({ n: 1 })
      expect(await (await fromEnv.fetch('/')).json()).toEqual({ data: { n: 1 }, signedIn: true })
      const app = Object.assign(sessionApp('mine'), { session: { cookie: 'theirs', secret } })
      const given = testClient(app, { session: { cookie: 'mine' } }).as({ n: 2 })
      expect(await (await given.fetch('/')).json()).toEqual({ data: { n: 2 }, signedIn: true })
    } finally {
      if (before === undefined) delete process.env[SESSION_SECRET_ENV]
      else process.env[SESSION_SECRET_ENV] = before
    }
  })

  test('says why when it has no key, or the session is kept in ctx.kv', () => {
    const before = process.env[SESSION_SECRET_ENV]
    delete process.env[SESSION_SECRET_ENV]
    try {
      expect(() => testClient(sessionApp('sid')).as({})).toThrow('use loadApp()')
    } finally {
      if (before !== undefined) process.env[SESSION_SECRET_ENV] = before
    }
    const kv = Object.assign(sessionApp('sid'), {
      session: { cookie: 'sid', secret, store: 'kv' as const },
    })
    expect(() => testClient(kv).as({})).toThrow("sign in through the app's own route")
  })
})

describe('mockFetch', () => {
  test('path parameters ({id} and [id]) reach the answer; a key without a query matches any query', async () => {
    const mock = mockFetch({
      'GET /api/users/{id}': (_r, { params }) => ({ id: params.id }),
      'GET https://files.example.com/[...path]': (_r, { params }) => ({ path: params.path }),
      'DELETE /api/posts/[slug]': new Response(null, { status: 204 }),
      '/search?q=exact': 'exact',
      '/search': 'any',
    })
    try {
      expect(await (await fetch('/api/users/a%20b?x=1')).json()).toEqual({ id: 'a b' })
      expect(await (await fetch('https://files.example.com/a/b.txt')).json()).toEqual({
        path: 'a/b.txt',
      })
      // Another origin is another service.
      expect((await fetch('https://other.example.com/a')).status).toBe(501)
      expect((await fetch('/api/posts/hi', { method: 'DELETE' })).status).toBe(204)
      expect(await (await fetch('/search?q=exact')).json()).toBe('exact')
      expect(await (await fetch('/search?q=other')).json()).toBe('any')
    } finally {
      mock.restore()
    }
  })

  test("keys of the app's own operations are typed by their responses", async () => {
    type Paths = {
      '/api/user': { get: { response: { name: string } } }
      '/api/users/{id}': { get: { params: { id: string }; response: { id: string } } }
    }
    const mock = mockFetch<Paths>({
      'GET /api/user': { name: 'Ann' },
      'GET /api/users/{id}': async (_r, { params }) => ({ id: params.id ?? '' }),
      // Not one of the app's operations: any answer.
      'https://api.example.com/*': { anything: true },
    })
    mock.restore()
    // @ts-expect-error: the operation answers `{ name: string }`.
    mockFetch<Paths>({ 'GET /api/user': { name: 1 } }).restore()
  })
})
