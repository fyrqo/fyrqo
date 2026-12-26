/**
 * What the server answers by itself: an API gets every error as one shape of JSON, with the text of `error()`, and a
 * visitor gets the app's error page. The same cases on the Rust runtime: `crates/fyrqo/tests/own_answers.rs`.
 */
import { describe, expect, spyOn, test } from 'bun:test'
import type { EndpointModule, PageModule, RouteDef } from '#router'
import type { AppOptions } from '../../src/server/app-types.ts'
import { createHandler, error, json } from '../../src/server/index.ts'
import { SSRNode } from '../../src/server/runtime.ts'

const HTML = { accept: 'text/html,*/*;q=0.8' }
const FORM = { 'content-type': 'application/x-www-form-urlencoded' }
const ELSEWHERE = { ...FORM, origin: 'https://elsewhere.test' }
const PAGE = 'text/html; charset=utf-8'
const PROBLEM = 'application/problem+json'

const view: PageModule = { default: () => new SSRNode('the page') as never }
const posts: PageModule = { ...view, action: () => ({ ok: true }) }
const route = (path: string, more: Partial<RouteDef>): RouteDef => ({
  id: path,
  pattern: path,
  layouts: [],
  ...more,
})

function app(
  routes: RouteDef[],
  options: AppOptions = {},
  failed: (error: unknown) => void = () => {},
) {
  const boundary = {
    page: { default: (p: { status: number; message: string }) => `${p.status}: ${p.message}` },
    layouts: [],
  }
  const handler = createHandler({
    routes: routes.map((r) => ({ ...r, error: boundary as never })),
    fallbacks: [{ id: '/', pattern: '/', error: boundary as never }],
    manifest: { islands: {}, loader: '' },
    options,
    hooks: { handleError: ({ error }) => failed(error) },
  })
  return (path: string, method = 'GET', headers: Record<string, string> = {}, body?: BodyInit) =>
    handler(new Request(`http://localhost${path}`, { method, headers, ...(body ? { body } : {}) }))
}

/** The JSON of an error, whoever gave it. */
const problem = (status: number, title: string, detail: string): object => ({
  type: 'about:blank',
  title,
  status,
  detail,
  message: detail,
})

describe('an error of an API', () => {
  const orders: EndpointModule = {
    GET: () => {
      throw error(404, 'No such order')
    },
    POST: () => json({ ok: true }),
  }
  const once: Record<string, object> = { '/api/busy': { limit: 1, window: 60 } }
  const ask = app(
    [
      route('/api/orders', { endpoint: orders }),
      route('/api/orders/[id]', { endpoint: { GET: () => json(1) } }),
      route('/api/busy', { endpoint: orders }),
      route('/api/small', { endpoint: { ...orders, rules: { bodyLimit: 4 } } }),
      route('/api/slow', { endpoint: { GET: () => new Promise(() => {}), rules: { timeout: 5 } } }),
      route('/api/pay', { endpoint: { ...orders, idempotent: {} } }),
      route('/api/broken', {
        endpoint: {
          GET: () => {
            throw new Error('the password is wrong')
          },
        },
      }),
      route('/', { page: view }),
    ],
    { rateLimit: once as never },
  )
  const key = (value: string) => ({ 'idempotency-key': value, 'content-type': 'text/plain' })

  test('is JSON in one shape, whether the app gave it or the server', async () => {
    const log = spyOn(console, 'error').mockImplementation(() => {})
    await ask('/api/busy', 'POST')
    await ask('/api/pay', 'POST', key('k1'), 'one')
    const stream = new Response('longer than four').body ?? undefined
    const cases: [Response, object, Record<string, string>?][] = [
      [await ask('/api/orders'), problem(404, 'Not Found', 'No such order')],
      [await ask('/api/nothing'), problem(404, 'Not Found', 'Not found')],
      [await ask('/api/orders/%E0'), problem(400, 'Bad Request', 'Malformed URL')],
      [await ask('/api/broken'), problem(500, 'Internal Server Error', 'Something went wrong')],
      [await ask('/api/slow'), problem(504, 'Gateway Timeout', 'Gateway Timeout')],
      [
        await ask('/api/orders', 'PUT'),
        problem(405, 'Method Not Allowed', 'Method Not Allowed'),
        { allow: 'GET, POST' },
      ],
      [
        await ask('/api/orders', 'POST', ELSEWHERE, 'a=1'),
        problem(403, 'Forbidden', 'Cross-site form submission'),
      ],
      [
        await ask('/api/busy', 'POST'),
        problem(429, 'Too Many Requests', 'Too Many Requests'),
        { 'ratelimit-policy': '"/api/busy";q=1;w=60' },
      ],
      [
        await ask('/api/small', 'POST', { 'content-length': '5' }, '12345'),
        problem(413, 'Content Too Large', 'Payload Too Large'),
        { connection: 'close' },
      ],
      [
        await ask('/api/small', 'POST', {}, stream),
        problem(413, 'Content Too Large', 'Payload Too Large'),
        { connection: 'close' },
      ],
      [
        await ask('/api/pay', 'POST', key('two words'), 'one'),
        problem(400, 'Bad Request', 'Malformed Idempotency-Key'),
      ],
      [
        await ask('/api/pay', 'POST', key('k1'), 'two'),
        problem(422, 'Unprocessable Content', 'Idempotency-Key reused for a different request'),
      ],
    ]
    log.mockRestore()
    for (const [i, [res, body, headers = {}]] of cases.entries()) {
      expect([res.headers.get('content-type'), await res.json()]).toEqual([PROBLEM, body])
      expect(Object(body).status).toBe(res.status)
      for (const [name, value] of Object.entries(headers)) expect(res.headers.get(name)).toBe(value)
      // What the server refuses a request with is about that request alone.
      if (i > 4) expect(res.headers.get('cache-control')).toBe('no-store')
    }
    expect(Number(cases[7]?.[0].headers.get('retry-after'))).toBeGreaterThan(0)
  })

  test('says of a body that is no JSON just that, and not what a parser says', async () => {
    const notes: EndpointModule = { POST: async (ctx) => json(await ctx.request.json()) }
    const reads = app([route('/api/notes', { endpoint: notes })])
    for (const body of ['{"text":', 'text=a', '']) {
      const res = await reads('/api/notes', 'POST', { 'content-type': 'application/json' }, body)
      expect(res.status).toBe(400)
      expect(await res.json()).toEqual(problem(400, 'Bad Request', 'Invalid JSON'))
    }
  })

  test('says so too without a type, and of a body that is no form', async () => {
    const reads = app([
      route('/api/json', {
        endpoint: { POST: async (ctx) => json(await ctx.request.json()) },
      }),
      route('/api/form', {
        endpoint: { POST: async (ctx) => json((await ctx.request.formData()).get('a')) },
      }),
      route('/api/twice', {
        endpoint: {
          POST: async (ctx) => {
            await ctx.request.text()
            return json((await ctx.request.formData()).get('a'))
          },
        },
      }),
    ])
    const form = 'application/x-www-form-urlencoded'
    const cases: [string, string, string, number, string?][] = [
      ['/api/json', 'text/plain', '{', 400, 'Invalid JSON'],
      ['/api/json', '', '{', 400, 'Invalid JSON'],
      ['/api/json', 'text/plain', '1', 200],
      ['/api/form', form, 'a=1', 200],
      ['/api/form', form, '', 200],
      ['/api/form', 'text/plain', 'a=1', 400, 'Expected a form'],
      ['/api/form', '', 'a=1', 400, 'Expected a form'],
      ['/api/form', 'application/json', '{}', 400, 'Expected a form'],
      ['/api/form', 'multipart/form-data', '--x', 400, 'Invalid multipart form'],
      ['/api/form', 'multipart/form-data; boundary=x', '--x\r\nzz', 400, 'Invalid multipart form'],
    ]
    for (const [path, type, body, status, says] of cases) {
      const res = await reads(path, 'POST', { 'content-type': type }, body)
      expect([path, type, res.status]).toEqual([path, type, status])
      if (says) expect(await res.json()).toEqual(problem(400, 'Bad Request', says))
    }
    const log = spyOn(console, 'error').mockImplementation(() => {})
    // A mistake of the app stays one.
    expect((await reads('/api/twice', 'POST', { 'content-type': form }, 'a=1')).status).toBe(500)
    log.mockRestore()
  })

  test('is the error page for a visitor who opens the address, as long as the app has pages', async () => {
    const res = await ask('/api/orders', 'GET', HTML)
    expect([res.status, res.headers.get('content-type')]).toEqual([404, PAGE])
    expect(await res.text()).toContain('404: No such order')
    // A cache that keeps the JSON of a 404 has to know that a browser gets something else.
    for (const path of ['/api/orders', '/api/nothing', '/nowhere'])
      expect((await ask(path)).headers.get('vary')).toBe('Accept')
    const alone = app([route('/api/orders', { endpoint: orders }), route('/', { page: view })], {
      routes: { include: [{ path: '/api' }] },
    })
    for (const headers of [HTML, {}]) {
      const same = await alone('/api/orders', 'GET', headers)
      expect([same.headers.get('content-type'), same.headers.get('vary')]).toEqual([PROBLEM, null])
    }
  })
})

/** Node and Deno make no `Response` that has both such a status and a body; Bun does. */
test('an error() with a status that has no body is an answer without one', async () => {
  const wrong: unknown[] = []
  for (const status of [204, 205, 304]) {
    const fails = () => {
      throw error(status, 'words')
    }
    const ask = app(
      [
        route('/api', { endpoint: { GET: fails } }),
        route('/', { page: { ...view, loader: fails } }),
      ],
      {},
      (e) => wrong.push(e),
    )
    for (const r of [await ask('/api'), await ask('/'), await ask('/', 'GET', HTML)])
      expect([r.status, r.body, r.headers.get('content-type')]).toEqual([status, null, null])
  }
  expect(wrong).toEqual([])
})

test('an error() with a status that no answer can have is a mistake of the code', async () => {
  const log = spyOn(console, 'error').mockImplementation(() => {})
  for (const status of [99, 150, 600, 1000]) {
    const fails = () => {
      throw error(status, 'words')
    }
    const told: string[] = []
    const ask = app(
      [
        route('/api', { endpoint: { GET: fails } }),
        route('/', { page: { ...view, loader: fails } }),
      ],
      {},
      (e) => told.push(String(e)),
    )
    const answers = [await ask('/api'), await ask('/'), await ask('/', 'GET', HTML)]
    expect(answers.map((r) => [r.status, r.headers.get('content-type')])).toEqual([
      [500, PROBLEM],
      [500, PROBLEM],
      [500, PAGE],
    ])
    for (const r of answers.slice(0, 2))
      expect<unknown>(await r.json()).toEqual(
        problem(500, 'Internal Server Error', 'Something went wrong'),
      )
    expect(await answers[2]?.text()).toContain('500: Something went wrong')
    const why = `RangeError: The status of a response is 200 to 599, not ${status}`
    expect(told).toEqual([why, why, why])
  }
  log.mockRestore()
})

test('what a page refuses is the error page', async () => {
  const limited = { '/busy': { limit: 1, window: 60 } }
  const ask = app(
    [
      route('/about', { page: view }),
      route('/form', { page: posts }),
      route('/busy', { page: view }),
      route('/small', { page: { ...posts, rules: { bodyLimit: 4 } } }),
      route('/pay', { page: { ...posts, idempotent: {} } }),
    ],
    { rateLimit: limited as never },
  )
  const post = (path: string, headers = {}, body = 'a=1') =>
    ask(path, 'POST', { ...HTML, ...FORM, ...headers }, body)
  await ask('/busy', 'GET', HTML)
  await post('/pay', { 'idempotency-key': 'k1' })
  const cases: [Response, string, Record<string, string>?][] = [
    [await post('/about'), '405: Method Not Allowed', { allow: 'GET, HEAD' }],
    [await ask('/form', 'DELETE', HTML), '405: Method Not Allowed', { allow: 'GET, HEAD, POST' }],
    [await post('/form', ELSEWHERE), '403: Cross-site form submission'],
    [await ask('/busy', 'GET', HTML), '429: Too Many Requests'],
    [await post('/small', {}, 'name=ada'), '413: Payload Too Large', { connection: 'close' }],
    [
      await post('/pay', { 'idempotency-key': 'k1' }, 'a=2'),
      '422: Idempotency-Key reused for a different request',
    ],
  ]
  for (const [res, shown, headers = {}] of cases) {
    expect([res.headers.get('content-type'), res.headers.get('cache-control')]).toEqual([
      PAGE,
      'no-store',
    ])
    expect(shown).toStartWith(`${res.status}: `)
    expect(await res.text()).toContain(shown)
    for (const [name, value] of Object.entries(headers)) expect(res.headers.get(name)).toBe(value)
  }
  expect(cases[3]?.[0].headers.has('retry-after')).toBe(true)
})

test('the loader that fails first answers, and nobody waits for the others', async () => {
  const loader = () => {
    throw error(409, 'Out of date')
  }
  const waits = {
    default: (p: { children: unknown }) => p.children,
    loader: () => new Promise(() => {}),
  }
  const ask = app([route('/both', { page: { ...view, loader }, layouts: [waits as never] })])
  const res = await ask('/both', 'GET', HTML)
  expect([res.status, await res.text()]).toEqual([409, expect.stringContaining('409: Out of date')])
})

describe('a page and an endpoint at one address', () => {
  const endpoint = (own: EndpointModule): RouteDef[] => [
    route('/contact', { page: view, endpoint: own }),
  ]
  const accepts: Record<string, string>[] = [
    HTML,
    { accept: '*/*' },
    { accept: 'application/json' },
    {},
  ]

  test('the page answers whoever asks when the endpoint has no GET', async () => {
    const ask = app(endpoint({ POST: () => json({ sent: true }) }))
    for (const headers of accepts)
      for (const method of ['GET', 'HEAD']) {
        const res = await ask('/contact', method, headers)
        expect([res.status, res.headers.get('content-type')]).toEqual([200, PAGE])
        // There is one answer for all, so a cache needs one copy.
        expect(res.headers.has('vary')).toBe(false)
      }
    expect(await (await ask('/contact', 'POST', { accept: '*/*' })).json()).toEqual({ sent: true })
    // What the page answers is allowed too, its action beside an endpoint without a POST as well.
    expect((await ask('/contact', 'PUT')).headers.get('allow')).toBe('GET, POST')
    const both = route('/contact', {
      page: { ...view, action: () => ({}) },
      endpoint: { DELETE: () => json(true) },
    })
    expect((await app([both])('/contact', 'PUT')).headers.get('allow')).toBe('GET, POST, DELETE')
  })

  test('`Accept` picks between two, and caches learn of it whatever comes out', async () => {
    const answers: [EndpointModule['GET'], number][] = [
      [() => json({ contact: 1 }), 200],
      [
        () => {
          throw error(410, 'Gone')
        },
        410,
      ],
    ]
    for (const [GET, status] of answers) {
      const ask = app(endpoint({ GET: GET as never }))
      const shown = await Promise.all(accepts.map((headers) => ask('/contact', 'GET', headers)))
      expect(shown.map((res) => [res.status, res.headers.get('vary')])).toEqual([
        [200, 'Accept'],
        [status, 'Accept'],
        [status, 'Accept'],
        [status, 'Accept'],
      ])
    }
    const late = app([
      route('/contact', {
        page: { ...view, loader: () => new Promise(() => {}), rules: { timeout: 5 } },
        endpoint: { GET: () => json(1) },
      }),
    ])
    const res = await late('/contact', 'GET', HTML)
    expect([res.status, res.headers.get('vary')]).toEqual([504, 'Accept'])
  })
})

describe('an endpoint that returns data in place of a `Response`', () => {
  const returned: [unknown, string][] = [
    [[{ id: 1 }], 'an array'],
    [{ id: 1 }, 'an object'],
    ['text', 'a string'],
    [undefined, 'nothing'],
    [null, 'nothing'],
  ]
  const says = (what: string) =>
    `GET /users returned ${what}, not a Response. For data, return json(data).`

  test('is an error that says so, in dev on the answer and in production in the log', async () => {
    const log = spyOn(console, 'error').mockImplementation(() => {})
    for (const [value, what] of returned)
      for (const dev of [true, false]) {
        log.mockClear()
        const endpoint = { GET: () => value as never }
        const res = await app([route('/users', { endpoint })], { dev })('/users')
        expect(res.status).toBe(500)
        expect(Object(await res.json()).detail).toBe(dev ? says(what) : 'Something went wrong')
        expect(String(log.mock.calls[0]?.join(' '))).toContain(says(what))
      }
    log.mockRestore()
  })

  test('the `Response` of a package with a `fetch` of its own is one', async () => {
    const theirs = Object.create(new Response('theirs', { status: 201 }), {
      [Symbol.toStringTag]: { value: 'Response' },
    })
    expect(theirs instanceof Response).toBe(true)
    class Other {
      status = 201
      headers = new Headers({ 'x-from': 'them' })
      body = null
      get [Symbol.toStringTag](): string {
        return 'Response'
      }
    }
    const res = await app([route('/x', { endpoint: { GET: () => new Other() as never } })])('/x')
    expect([res.status, res.headers.get('x-from')]).toEqual([201, 'them'])
  })
})

describe('a rule of the config holds however an address is escaped', () => {
  const rest: EndpointModule = { GET: ({ params }) => json(params) }
  const ask = app(
    [
      route('/caf%C3%A9', { endpoint: rest }),
      route('/users/[name]', { endpoint: rest }),
      route('/api/[...rest]', { endpoint: rest }),
      route('/%C3%BCber', { endpoint: rest }),
    ],
    {
      rateLimit: { '/café': { limit: 1, window: 60 }, '/users/@me': { limit: 1, window: 60 } },
      headers: [{ path: '/café', set: { 'x-rule': 'yes' }, remove: [] }],
      rules: [{ path: '/café', rules: { off: [], from: { cache: '/café' }, cache: 'no-store' } }],
      routes: { exclude: [{ path: '/api/internal' }, { path: '/über' }] },
    },
  )

  test('a folder with other letters, written like the folder', async () => {
    const first = await ask('/café')
    expect([first.status, first.headers.get('x-rule'), first.headers.get('cache-control')]).toEqual(
      [200, 'yes', 'no-store'],
    )
    expect((await ask('/caf%c3%a9')).status).toBe(429)
    expect((await ask('/über')).status).toBe(404)
  })

  test('a value of a param, with a mark that need not be escaped, or a slash', async () => {
    expect((await ask('/users/@me')).status).toBe(200)
    expect((await ask('/users/%40me')).status).toBe(429)
    expect((await ask('/users/ann')).status).toBe(200)
    const spelled = ['internal/x', 'internal%2Fx', '%69nternal%2fx', '/internal/x', '%2Finternal/x']
    for (const path of [...spelled, 'files%2F..%2Finternal/x', 'files/.%2F..%5Cinternal'])
      expect([path, (await ask(`/api/${path}`)).status]).toEqual([path, 404])
    expect(await (await ask('/api/files%2Fx')).json()).toEqual({ rest: 'files/x' })
  })
})
