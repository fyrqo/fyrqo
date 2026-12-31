// A page of one app that calls the API of another with the visitor's session cookie (RFC 0055): two servers on two
// origins, and between them a `fetch` with the rules of a browser.
import { afterAll, beforeAll, expect, test } from 'bun:test'
import type { CorsOptions } from '#spec'
import { createClient, createDataClient } from '../../src/openapi/client.ts'
import { createHandler } from '../../src/server/handler.ts'

const manifest = { islands: {}, loader: '' }
const { env } = process
const before = env.SESSION_SECRET
beforeAll(() => {
  env.SESSION_SECRET = 'k'.repeat(32)
})
const servers: { stop(now: boolean): unknown }[] = []
afterAll(() => {
  if (before === undefined) delete env.SESSION_SECRET
  else env.SESSION_SECRET = before
  for (const server of servers) server.stop(true)
})

const listen = (fetch: (request: Request) => Response | Promise<Response>): string => {
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch })
  servers.push(server)
  return server.url.origin
}

/** The app whose page makes the calls. */
const web = listen(() => new Response('<!doctype html><p>shop'))

/** The API: signing in opens a session, and the rest answers for it. */
const api = (cors?: CorsOptions): string =>
  listen(
    createHandler({
      manifest,
      routes: [
        {
          id: '/session',
          pattern: '/session',
          layouts: [],
          endpoint: {
            GET: (ctx) => Response.json({ user: ctx.session.get('userId') ?? null }),
            POST: async (ctx) => {
              const { user } = await ctx.request.json()
              ctx.session.set('userId', user)
              return Response.json({ user })
            },
          },
        },
        {
          id: '/files',
          pattern: '/files',
          layouts: [],
          endpoint: {
            POST: async (ctx) => {
              const form = await ctx.request.formData()
              return Response.json({
                by: ctx.session.get('userId') ?? null,
                name: form.get('name'),
              })
            },
          },
        },
      ],
      options: { session: {}, ...(cors ? { cors } : {}) },
    }),
  )

const SIMPLE = /^(?:text\/plain|multipart\/form-data|application\/x-www-form-urlencoded)\b/

/** `fetch` in a page of `web`: the Fetch standard's part on CORS and credentials, with the cookies of one visitor. */
function browser() {
  const jar = new Map<string, string>()
  const preflights: string[] = []
  const page = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init)
    const include = init?.credentials === 'include'
    /** Whether the page may have the answer. */
    const allowed = ({ headers }: Response): boolean => {
      const origin = headers.get('access-control-allow-origin')
      return include
        ? origin === web && headers.get('access-control-allow-credentials') === 'true'
        : origin === web || origin === '*'
    }
    const type = request.headers.get('content-type')
    if (!['GET', 'HEAD', 'POST'].includes(request.method) || (type && !SIMPLE.test(type))) {
      preflights.push(request.method)
      const answer = await fetch(request.url, {
        method: 'OPTIONS',
        headers: {
          origin: web,
          'access-control-request-method': request.method,
          'access-control-request-headers': 'content-type',
        },
      })
      if (!answer.ok || !allowed(answer)) throw new TypeError('Failed to fetch')
    }
    request.headers.set('origin', web)
    request.headers.set('sec-fetch-site', 'same-site')
    if (include && jar.size)
      request.headers.set('cookie', [...jar].map((pair) => pair.join('=')).join('; '))
    const answer = await fetch(request)
    if (include)
      for (const cookie of answer.headers.getSetCookie()) {
        const [name = '', value = ''] = (cookie.split(';')[0] ?? '').split(/=(.*)/s)
        jar.set(name, value)
      }
    if (!allowed(answer)) throw new TypeError('Failed to fetch')
    return answer
  }
  return { fetch: Object.assign(page, { preconnect() {} }), jar, preflights }
}

interface Session {
  user: string | null
}
type Api = {
  '/session': {
    get: { response: Session }
    post: { body: { user: string }; response: Session }
  }
  '/files': { post: { body: { name: string; file: Blob }; response: { by: string; name: string } } }
}

test("`init: { credentials: 'include' }` brings the session cookie to an API on another origin", async () => {
  const { fetch, jar, preflights } = browser()
  const options = { baseUrl: api({ origins: [web], credentials: true }), fetch }
  const shop = createClient<Api>({ ...options, init: { credentials: 'include' } })
  expect(await shop.post('/session', { body: { user: 'ada' } })).toEqual({ user: 'ada' })
  // JSON is asked for first, and what the server allows is enough.
  expect(preflights).toEqual(['POST'])
  expect(jar.size).toBe(1)
  expect(await shop.get('/session')).toEqual({ user: 'ada' })
  // A form of the page is not one of a stranger: an origin in `cors` is trusted.
  const data = createDataClient<Api>({ ...options, init: { credentials: 'include' } })
  const body = { name: 'a.txt', file: new Blob(['a']) }
  expect(await data.post('/files', { body })).toEqual({ by: 'ada', name: 'a.txt' })
  // Without it, the browser keeps the cookie to itself.
  expect(await createClient<Api>(options).get('/session')).toEqual({ user: null })
})

test('the API has to allow credentials, and the origin', async () => {
  const { fetch } = browser()
  const call = (cors?: CorsOptions, credentials: RequestCredentials = 'include') =>
    createClient<Api>({ baseUrl: api(cors), fetch, init: { credentials } }).get('/session')
  await expect(call()).rejects.toThrow('Failed to fetch')
  await expect(call({ origins: [web] })).rejects.toThrow('Failed to fetch')
  await expect(call({ origins: ['https://other.example'], credentials: true })).rejects.toThrow()
  expect(await call({ origins: [web] }, 'omit')).toEqual({ user: null })
})

test('`init` goes to `fetch` with each try, below what the call says itself', async () => {
  const seen: RequestInit[] = []
  const recorded = async (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    if (init) seen.push(init)
    return Response.json(seen.length, { status: seen.length === 1 ? 503 : 200 })
  }
  const init = { credentials: 'include', cache: 'no-store', method: 'PUT' } as const
  const client = createClient<Api>({
    baseUrl: 'https://api.example.com',
    fetch: Object.assign(recorded, { preconnect() {} }),
    init,
    retry: ({ attempt }) => (attempt < 2 ? 0 : undefined),
    // A hook has the last word, for one call.
    onRequest: ({ init, attempt }) => {
      if (attempt === 1) init.credentials = 'omit'
    },
  })
  await client.get('/session')
  expect(seen).toMatchObject([
    { method: 'GET', credentials: 'include', cache: 'no-store' },
    { method: 'GET', credentials: 'omit', cache: 'no-store' },
  ])
  // The next call starts from what the app wrote.
  expect(init.credentials).toBe('include')
})
