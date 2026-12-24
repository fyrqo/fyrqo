import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { NAVIGATION_KEY } from '#config/keys'
import { MISSING_CREDENTIAL_TYPE } from '../../src/config/api.ts'
import { type AuthScheme, challenges, credentials } from '../../src/openapi/auth.ts'
import {
  ApiError,
  type ClientRequest,
  createClient,
  type ErrorStatus,
  isApiError,
} from '../../src/openapi/client.ts'
import { contract } from '../../src/openapi/contract.ts'
import type { ProblemBody } from '../../src/openapi/errors.ts'
import type { ApiErrorOf, ApiResult } from '../../src/openapi/helpers.ts'
import { backoff } from '../../src/openapi/retry.ts'
import { Problem } from '../../src/openapi/route.ts'
import { s } from '../../src/openapi/schema.ts'

/** Compile-time equality: `true` only when A and B are the same type. */
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
const same = <A, B>(_: Equal<A, B>): void => {}
type ProblemOrNull = ProblemBody | null

const User = s.object({ id: s.string(), name: s.string() })
const NotFound = s.object({ type: s.string(), title: s.string(), id: s.string() })
const getUser = contract({
  method: 'GET',
  path: '/api/users/[id]',
  params: s.object({ id: s.string() }),
  responses: { 200: User, 404: NotFound, 409: Problem },
})
const createUser = contract({
  method: 'POST',
  path: '/api/users',
  body: s.object({ name: s.string() }),
  responses: { 201: User },
})

type Answer = Response | (() => Response | Promise<Response>)

/** A fetch that answers from a list, one per call, and records what it was sent. */
function scripted(answers: Answer[]) {
  const seen: { url: string; init: RequestInit }[] = []
  const fetch = (async (url: string, init: RequestInit) => {
    seen.push({ url, init })
    const next = answers.shift()
    if (next === undefined) throw new Error('no more answers')
    return typeof next === 'function' ? next() : next
  }) as typeof globalThis.fetch
  return { fetch, seen }
}

const problemJson = (status: number, body: object, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/problem+json', ...headers },
  })

// Jitter is random: a test that needs a known draw spies on Math.random, and every test gives it back, since other
// files share this process (CI's coverage run) and Math.random() returning undefined broke their tab and port ids.
let random: ReturnType<typeof spyOn<Math, 'random'>> | undefined
const draw = (value: number): void => {
  random ??= spyOn(Math, 'random')
  random.mockReturnValue(value)
}
afterEach(() => {
  random?.mockRestore()
  random = undefined
})

describe('typed errors', () => {
  test('throw: false resolves to a result narrowed by ok and status', async () => {
    const { fetch } = scripted([
      Response.json({ id: 'u1', name: 'Ann' }),
      problemJson(404, { type: 'about:blank', title: 'Not Found', id: 'u2' }),
      new Response('Bad gateway', { status: 502 }),
    ])
    const api = createClient<Record<never, never>>({ baseUrl: 'http://x', fetch })
    const ok = await api.call(getUser, { params: { id: 'u1' }, throw: false })
    same<typeof ok, ApiResult<typeof getUser>>(true)
    expect(ok).toMatchObject({ ok: true, status: 200, data: { id: 'u1', name: 'Ann' } })
    if (ok.ok) same<typeof ok.data, { id: string; name: string }>(true)
    const missing = await api.call(getUser, { params: { id: 'u2' }, throw: false })
    expect(missing).toMatchObject({ ok: false, status: 404, problem: { id: 'u2' } })
    if (!missing.ok && missing.status === 404)
      same<typeof missing.problem, { type: string; title: string; id: string }>(true)
    if (!missing.ok && missing.status === 409) same<typeof missing.problem.status, number>(true)
    // A status the contract doesn't declare: the plain problem, `null` without a JSON body.
    const other = await api.call(getUser, { params: { id: 'u3' }, throw: false })
    expect(other).toMatchObject({ ok: false, status: 502, problem: null })
    expect(other.response.status).toBe(502)
    if (!other.ok && other.status === 502) same<typeof other.problem, ProblemOrNull>(true)
  })

  test('the default still throws ApiError; isApiError types it by the endpoint', async () => {
    const { fetch } = scripted([
      problemJson(404, { type: 'about:blank', title: 'Not Found', id: 'u2', detail: 'No u2' }),
    ])
    const api = createClient<Record<never, never>>({ baseUrl: 'http://x', fetch })
    const user = await api.call(getUser, { params: { id: 'u2' } }).catch((e: unknown) => e)
    expect(user).toBeInstanceOf(ApiError)
    expect(String(user)).toBe('ApiError: No u2')
    if (isApiError<typeof getUser>(user)) {
      same<typeof user, ApiErrorOf<typeof getUser>>(true)
      expect(user.status).toBe(404)
      if (user.status === 404) same<typeof user.problem.id, string>(true)
    } else throw new Error('expected an ApiError')
    // Untyped: the plain problem.
    if (isApiError(user)) same<typeof user.problem, ProblemOrNull>(true)
    expect(isApiError(new Error('x'))).toBe(false)
  })

  test('statuses: a finite union, so an undeclared one is told apart from a declared one', () => {
    same<404 extends ErrorStatus ? true : false, true>(true)
    same<200 extends ErrorStatus ? true : false, false>(true)
    const narrowed = (r: ApiResult<typeof createUser, 'POST'>): void => {
      if (r.ok) same<typeof r.data, { id: string; name: string }>(true)
      else if (r.status === 404) same<typeof r.problem, ProblemOrNull>(true)
    }
    expect(narrowed).toBeFunction()
  })

  test('an empty body is `undefined`; text stays text', async () => {
    const { fetch } = scripted([new Response(null, { status: 204 }), new Response('hi')])
    // biome-ignore lint/suspicious/noExplicitAny: the untyped client.
    const api = createClient<any>({ baseUrl: 'http://x', fetch })
    expect(await api.delete('/a')).toBeUndefined()
    expect(await api.get('/b')).toBe('hi')
  })
})

describe('pages fetched ahead of a change', () => {
  test('are let go of when a request that changes something has worked', async () => {
    const before = Reflect.get(globalThis, NAVIGATION_KEY)
    let dropped = 0
    Reflect.set(globalThis, NAVIGATION_KEY, { drop: () => dropped++ })
    const { fetch } = scripted([
      Response.json({}),
      problemJson(422, { type: 'about:blank', title: 'No', status: 422 }),
      Response.json({}),
      new Response(null, { status: 204 }),
      problemJson(409, { type: 'about:blank', title: 'No', status: 409 }),
      Response.json({}),
    ])
    // biome-ignore lint/suspicious/noExplicitAny: the untyped client.
    const api = createClient<any>({ baseUrl: 'http://x', fetch })
    const counts: number[] = []
    const change = { throw: false }
    try {
      for (const call of [
        () => api.get('/votes'),
        () => api.post('/votes', change),
        () => api.post('/votes', change),
        () => api.put('/votes'),
        () => api.patch('/votes', change),
        () => api.delete('/votes'),
      ]) {
        await call()
        counts.push(dropped)
      }
    } finally {
      Reflect.set(globalThis, NAVIGATION_KEY, before)
    }
    expect(counts).toEqual([0, 0, 1, 2, 2, 3])
  })
})

describe('timeout', () => {
  /** A fetch that never answers, failing with the signal's reason once it aborts. */
  const hanging = (seen: (AbortSignal | undefined)[]) =>
    ((_url: string, init: RequestInit) => {
      seen.push(init.signal ?? undefined)
      return new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal?.reason))
      })
    }) as typeof globalThis.fetch

  test('each try fails with a TimeoutError after `timeout` ms; a call can set its own', async () => {
    const seen: (AbortSignal | undefined)[] = []
    // biome-ignore lint/suspicious/noExplicitAny: the untyped client.
    const api = createClient<any>({ baseUrl: 'http://x', fetch: hanging(seen), timeout: 10 })
    const err = await api.get('/slow').catch((e: unknown) => e)
    expect(err).toMatchObject({ name: 'TimeoutError' })
    const started = performance.now()
    await api.get('/slow', { timeout: 30 }).catch(() => {})
    expect(performance.now() - started).toBeGreaterThanOrEqual(25)
  })

  test("composed with the caller's signal: an abort wins, and is never retried", async () => {
    const seen: (AbortSignal | undefined)[] = []
    // biome-ignore lint/suspicious/noExplicitAny: the untyped client.
    const api = createClient<any>({
      baseUrl: 'http://x',
      fetch: hanging(seen),
      timeout: 1000,
      retry: backoff({ limit: 5 }),
    })
    const controller = new AbortController()
    const pending = api.get('/slow', { signal: controller.signal }).catch((e: unknown) => e)
    controller.abort(new DOMException('stop', 'AbortError'))
    expect(await pending).toMatchObject({ name: 'AbortError' })
    expect(seen).toHaveLength(1)
  })
})

describe('retry', () => {
  test('none unless the app sets `retry` (RFC 0031 §9): one try, whatever the failure', async () => {
    const { fetch, seen } = scripted([
      problemJson(503, { title: 'Busy' }, { 'retry-after': '0' }),
      problemJson(503, { title: 'Busy' }),
    ])
    const api = createClient<Record<never, never>>({ baseUrl: 'http://x', fetch })
    await expect(api.call(getUser, { params: { id: 'u1' } })).rejects.toThrow('Busy')
    expect(seen).toHaveLength(1)
    let tries = 0
    const failing = ((_url: string, _init: RequestInit) => {
      tries++
      return Promise.reject(new TypeError('fetch failed'))
    }) as typeof globalThis.fetch
    const offline = createClient<Record<never, never>>({ baseUrl: 'http://x', fetch: failing })
    await expect(offline.call(getUser, { params: { id: 'u1' } })).rejects.toThrow('fetch failed')
    expect(tries).toBe(1)
  })

  test('retryable statuses of idempotent methods, waiting what Retry-After asks', async () => {
    draw(0)
    const { fetch, seen } = scripted([
      problemJson(503, { title: 'Busy' }, { 'retry-after': '0' }),
      new Response('', { status: 502 }),
      Response.json({ id: 'u1', name: 'Ann' }),
    ])
    const api = createClient<Record<never, never>>({ baseUrl: 'http://x', fetch, retry: backoff() })
    expect(await api.call(getUser, { params: { id: 'u1' } })).toEqual({ id: 'u1', name: 'Ann' })
    expect(seen).toHaveLength(3)
  })

  test('POST only with an Idempotency-Key; never past the limit; `retry: false` per call', async () => {
    draw(0)
    const busy = () => problemJson(503, { title: 'Busy' })
    const a = scripted([busy(), busy()])
    const api = createClient<Record<never, never>>({
      baseUrl: 'http://x',
      fetch: a.fetch,
      retry: backoff(),
    })
    await expect(api.call(createUser, { body: { name: 'a' } })).rejects.toThrow('Busy')
    expect(a.seen).toHaveLength(1)
    const b = scripted([busy(), busy(), busy(), busy()])
    const keyed = createClient<Record<never, never>>({
      baseUrl: 'http://x',
      fetch: b.fetch,
      retry: backoff({ limit: 2 }),
    })
    const r = await keyed.call(createUser, {
      body: { name: 'a' },
      headers: { 'Idempotency-Key': '"k1"' },
      throw: false,
    })
    expect(r).toMatchObject({ ok: false, status: 503 })
    expect(b.seen).toHaveLength(3)
    const c = scripted([busy()])
    const off = createClient<Record<never, never>>({
      baseUrl: 'http://x',
      fetch: c.fetch,
      retry: backoff(),
    })
    await expect(off.call(getUser, { params: { id: 'u' }, retry: false })).rejects.toThrow('Busy')
    expect(c.seen).toHaveLength(1)
  })

  test('network failures and timeouts are retried; other errors are not', async () => {
    draw(0)
    const { fetch, seen } = scripted([
      () => {
        throw new TypeError('Failed to fetch')
      },
      () => {
        throw new DOMException('slow', 'TimeoutError')
      },
      Response.json({ ok: 1 }),
      () => {
        throw new RangeError('a bug')
      },
    ])
    // biome-ignore lint/suspicious/noExplicitAny: the untyped client.
    const api = createClient<any>({ baseUrl: 'http://x', fetch, retry: backoff({ limit: 3 }) })
    expect(await api.get('/a')).toEqual({ ok: 1 })
    expect(seen).toHaveLength(3)
    await expect(api.get('/a')).rejects.toThrow('a bug')
    expect(seen).toHaveLength(4)
  })

  test('so is an answer that breaks off or that ends too late, but not what a POST got', async () => {
    draw(0)
    /** An answer that fails after its headers and the start of its body. */
    const broken = (error: Error) => () =>
      new Response(
        new ReadableStream({
          pull(body) {
            body.enqueue(new TextEncoder().encode('{"ok":'))
            body.error(error)
          },
        }),
        { headers: { 'content-type': 'application/json' } },
      )
    const cut = broken(new TypeError('terminated'))
    const late = broken(new DOMException('slow', 'TimeoutError'))
    const cutOff = () => new Response('{"ok":', { headers: { 'content-type': 'application/json' } })
    const { fetch, seen } = scripted([cut, late, Response.json({ ok: 1 }), cut, cutOff])
    const failures: unknown[] = []
    const policy = backoff({ limit: 3 })
    // biome-ignore lint/suspicious/noExplicitAny: the untyped client.
    const api = createClient<any>({
      baseUrl: 'http://x',
      fetch,
      retry: (failure) => {
        failures.push([failure.response?.status, String(failure.error)])
        return policy(failure)
      },
    })
    expect(await api.get('/a')).toEqual({ ok: 1 })
    expect(seen).toHaveLength(3)
    // The server may have done what it was asked: a policy sees that it said so.
    expect(failures).toEqual([
      [200, 'TypeError: terminated'],
      [200, 'TimeoutError: slow'],
    ])
    await expect(api.post('/a', { body: {} })).rejects.toThrow('terminated')
    // JSON that is whole and wrong comes again the same.
    await expect(api.get('/a')).rejects.toThrow(SyntaxError)
    expect(seen).toHaveLength(5)
  })

  test('backoff: exponential ceilings with full jitter, capped; long Retry-After gives up', () => {
    const policy = backoff({ limit: 10, delay: 100, maxDelay: 1000, maxRetryAfter: 5000 })
    const failure = (attempt: number, response?: Response) => ({
      attempt,
      method: 'GET',
      headers: new Headers(),
      response,
      error: undefined,
    })
    const busy = (after?: string) =>
      new Response('', { status: 503, headers: after ? { 'retry-after': after } : {} })
    draw(1)
    expect([1, 2, 3, 4, 5].map((n) => policy(failure(n, busy())))).toEqual([
      100, 200, 400, 800, 1000,
    ])
    draw(0.5)
    expect(policy(failure(2, busy()))).toBe(100)
    expect(policy(failure(1, busy('3')))).toBe(3000)
    expect(policy(failure(1, busy('6')))).toBeUndefined()
    expect(policy(failure(11, busy()))).toBeUndefined()
    expect(policy(failure(1, new Response('', { status: 400 })))).toBeUndefined()
    expect(policy({ ...failure(1), method: 'PATCH' })).toBeUndefined()
  })

  test('a wait is cut short when the caller aborts', async () => {
    const { fetch, seen } = scripted([problemJson(503, { title: 'Busy' }, { 'retry-after': '30' })])
    // biome-ignore lint/suspicious/noExplicitAny: the untyped client.
    const api = createClient<any>({ baseUrl: 'http://x', fetch, retry: backoff() })
    const controller = new AbortController()
    const pending = api.get('/a', { signal: controller.signal }).catch((e: unknown) => e)
    await Bun.sleep(5)
    controller.abort(new DOMException('stop', 'AbortError'))
    expect(await pending).toMatchObject({ name: 'AbortError' })
    expect(seen).toHaveLength(1)
  })
})

describe('hooks', () => {
  test('onRequest before each try, onResponse may replace the answer, onError once at the end', async () => {
    draw(0)
    const { fetch, seen } = scripted([
      new Response('', { status: 401 }),
      new Response('', { status: 503 }),
      new Response('', { status: 503 }),
    ])
    const tries: number[] = []
    const errors: unknown[] = []
    // biome-ignore lint/suspicious/noExplicitAny: the untyped client.
    const api = createClient<any>({
      baseUrl: 'http://x',
      fetch,
      retry: backoff({ limit: 1 }),
      onRequest: [
        (r: ClientRequest) => {
          tries.push(r.attempt)
          r.init.headers.set('authorization', `Bearer t${r.attempt}`)
        },
        async (r: ClientRequest) => {
          r.url += '?traced'
        },
      ],
      // A 401 is answered by trying again with a fresh token: here, the next scripted answer.
      onResponse: async (res: Response, r: ClientRequest) =>
        res.status === 401 ? fetch(r.url, r.init) : undefined,
      onError: (e: unknown) => {
        errors.push(e)
      },
    })
    await expect(api.get('/a')).rejects.toBeInstanceOf(ApiError)
    expect(tries).toEqual([0, 1])
    expect(seen.map((x) => x.url)).toEqual([
      'http://x/a?traced',
      'http://x/a?traced',
      'http://x/a?traced',
    ])
    expect(seen.map((x) => new Headers(x.init.headers).get('authorization'))).toEqual([
      'Bearer t0',
      'Bearer t0',
      'Bearer t1',
    ])
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatchObject({ status: 503 })
  })

  test('onError also hears failures a `throw: false` call resolves with, and network errors', async () => {
    const errors: unknown[] = []
    const { fetch } = scripted([
      new Response('', { status: 500 }),
      () => {
        throw new TypeError('offline')
      },
    ])
    // biome-ignore lint/suspicious/noExplicitAny: the untyped client.
    const api = createClient<any>({ baseUrl: 'http://x', fetch, onError: (e) => errors.push(e) })
    expect(await api.get('/a', { throw: false })).toMatchObject({ ok: false, status: 500 })
    await expect(api.get('/a', { throw: false })).rejects.toThrow('offline')
    expect(errors.map((e) => (e instanceof Error ? e.name : e))).toEqual(['ApiError', 'TypeError'])
  })
})

describe('credentials (RFC 0019 §5)', () => {
  /** Fyrqo's own refusal, before anything of the app ran: the one a call goes again on. */
  const unauthorized = (challenge: string) =>
    problemJson(
      401,
      { type: MISSING_CREDENTIAL_TYPE, title: 'Unauthorized' },
      { 'www-authenticate': challenge },
    )
  const authOf = (x: { init: RequestInit }) => new Headers(x.init.headers).get('authorization')

  test('the challenges of a WWW-Authenticate value, in order', () => {
    expect(
      challenges(
        'Bearer, Basic realm="a, b", ApiKey name="X-Api-Key", in="header", ApiKey name="k", in=query, Digest realm="d", qop="auth"',
      ),
    ).toEqual([
      { type: 'http', scheme: 'bearer' },
      { type: 'http', scheme: 'basic' },
      { type: 'apiKey', in: 'header', name: 'X-Api-Key' },
      { type: 'apiKey', in: 'query', name: 'k' },
      { type: 'http', scheme: 'digest' },
    ])
    // Escapes in a quoted value; an API key without a name, or in an unknown place, is no scheme.
    expect(challenges('ApiKey name="X-\\"Key\\""')).toEqual([
      { type: 'apiKey', in: 'header', name: 'X-"Key"' },
    ])
    expect(challenges('ApiKey in="header", ApiKey name="k", in="body"')).toEqual([])
    expect(
      challenges('name=unused, ApiKey name=token, in=query, ApiKey, ApiKey NAME=second'),
    ).toEqual([
      { type: 'apiKey', in: 'query', name: 'token' },
      { type: 'apiKey', in: 'header', name: 'second' },
    ])
    expect(challenges('')).toEqual([])
  })

  test('a 401 challenge gets the credential and goes again once; later calls carry it from the start', async () => {
    const { fetch, seen } = scripted([
      unauthorized('Bearer'),
      Response.json({ me: 1 }),
      Response.json({ me: 2 }),
      Response.json({ open: true }),
    ])
    const asked: AuthScheme[] = []
    // biome-ignore lint/suspicious/noExplicitAny: the untyped client.
    const api = createClient<any>({
      baseUrl: 'http://x',
      fetch,
      auth: credentials((scheme) => {
        asked.push(scheme)
        return 'tok'
      }),
    })
    expect(await api.get('/api/me')).toEqual({ me: 1 })
    expect(await api.get('/api/me')).toEqual({ me: 2 })
    // An operation that never answered 401 gets no credential.
    expect(await api.get('/api/open')).toEqual({ open: true })
    expect(seen.map(authOf)).toEqual([null, 'Bearer tok', 'Bearer tok', null])
    expect(asked.every((s) => s.type === 'http' && s.scheme === 'bearer')).toBe(true)
  })

  test('a POST the presence check refused goes again once: nothing of the app ran', async () => {
    const { fetch, seen } = scripted([
      unauthorized('Bearer'),
      Response.json({ id: 1 }, { status: 201 }),
    ])
    // biome-ignore lint/suspicious/noExplicitAny: the untyped client.
    const api = createClient<any>({ baseUrl: 'http://x', fetch, auth: credentials(() => 'tok') })
    expect(await api.post('/api/notes', { body: { text: 'hi' } })).toEqual({ id: 1 })
    expect(seen.map((x) => [x.init.method, authOf(x), x.init.body])).toEqual([
      ['POST', null, '{"text":"hi"}'],
      ['POST', 'Bearer tok', '{"text":"hi"}'],
    ])
  })

  test("another 401 (the app's own, after it may have written) is the answer; its scheme is remembered", async () => {
    const own = (body: string) =>
      new Response(body, { status: 401, headers: { 'www-authenticate': 'Bearer' } })
    const { fetch, seen } = scripted([
      problemJson(
        401,
        { type: 'about:blank', title: 'Unauthorized' },
        { 'www-authenticate': 'Bearer' },
      ),
      own('not json'),
      Response.json({ id: 2 }, { status: 201 }),
    ])
    // biome-ignore lint/suspicious/noExplicitAny: the untyped client.
    const api = createClient<any>({ baseUrl: 'http://x', fetch, auth: credentials(() => 'tok') })
    const r = await api.post('/api/notes', { throw: false })
    // Not sent again, and the problem is still readable.
    expect(r).toMatchObject({ ok: false, status: 401, problem: { title: 'Unauthorized' } })
    expect(seen).toHaveLength(1)
    // The next calls of the operation carry the credential from the start.
    await expect(api.post('/api/notes')).rejects.toMatchObject({ status: 401 })
    expect(await api.post('/api/notes')).toEqual({ id: 2 })
    expect(seen.map(authOf)).toEqual([null, 'Bearer tok', 'Bearer tok'])
  })

  test('only once per call: a second 401 is the answer', async () => {
    const { fetch, seen } = scripted([unauthorized('Bearer'), unauthorized('Bearer')])
    // biome-ignore lint/suspicious/noExplicitAny: the untyped client.
    const api = createClient<any>({ baseUrl: 'http://x', fetch, auth: credentials(() => 'bad') })
    await expect(api.get('/api/me')).rejects.toMatchObject({ status: 401 })
    expect(seen).toHaveLength(2)
  })

  test('no credential for any challenged scheme: the 401 is the answer, not sent again', async () => {
    const { fetch, seen } = scripted([unauthorized('Basic realm="api", Bearer')])
    const asked: string[] = []
    // biome-ignore lint/suspicious/noExplicitAny: the untyped client.
    const api = createClient<any>({
      baseUrl: 'http://x',
      fetch,
      auth: credentials((s) => {
        asked.push(s.type === 'http' ? s.scheme : s.name)
        return undefined
      }),
    })
    const r = await api.get('/api/me', { throw: false })
    expect(r).toMatchObject({ ok: false, status: 401 })
    expect(asked).toEqual(['basic', 'bearer'])
    expect(seen).toHaveLength(1)
  })

  test('the first scheme with a credential, put where it says: a header, the query or a cookie', async () => {
    const { fetch, seen } = scripted([
      unauthorized('Bearer, ApiKey name="X-Api-Key", in="header"'),
      Response.json(1),
      unauthorized('ApiKey name="api key", in="query"'),
      Response.json(2),
      unauthorized('ApiKey name="sid", in="cookie"'),
      Response.json(3),
    ])
    // biome-ignore lint/suspicious/noExplicitAny: the untyped client.
    const api = createClient<any>({
      baseUrl: 'http://x',
      fetch,
      headers: { cookie: 'a=1' },
      auth: credentials((s) => (s.type === 'apiKey' ? `k/${s.in}` : null)),
    })
    await api.get('/h')
    await api.get('/q', { query: { a: 1 } })
    await api.get('/c')
    expect(new Headers(seen[1]?.init.headers).get('x-api-key')).toBe('k/header')
    expect(seen[1] && authOf(seen[1])).toBeNull()
    expect(seen[3]?.url).toBe('http://x/q?a=1&api%20key=k%2Fquery')
    expect(new Headers(seen[5]?.init.headers).get('cookie')).toBe('a=1; sid=k%2Fcookie')
  })
})

describe('deprecated operations', () => {
  test('outside production, the first answer with Deprecation or Sunset is said once per operation', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const headers = { deprecation: '@1796083200', sunset: 'Wed, 30 Jun 2027 00:00:00 GMT' }
      const { fetch } = scripted([
        Response.json(1, { headers }),
        Response.json(2, { headers }),
        Response.json(3, { headers: { sunset: headers.sunset } }),
        Response.json(4),
      ])
      // biome-ignore lint/suspicious/noExplicitAny: the untyped client.
      const api = createClient<any>({ baseUrl: 'http://x', fetch })
      await api.get('/old')
      await api.get('/old')
      await api.post('/old')
      await api.get('/new')
      expect(warn.mock.calls.map((c) => String(c[0]))).toEqual([
        '[fyrqo] GET /old is deprecated since 2026-12-01T00:00:00.000Z, and goes away Wed, 30 Jun 2027 00:00:00 GMT (Deprecation, Sunset)',
        '[fyrqo] POST /old is deprecated, and goes away Wed, 30 Jun 2027 00:00:00 GMT (Deprecation, Sunset)',
      ])
    } finally {
      warn.mockRestore()
    }
  })
})

test('Accept survives overrides, bytes stay binary and malformed problem JSON stays an ApiError', async () => {
  const { fetch, seen } = scripted([
    new Response(Uint8Array.of(255, 0), {
      headers: { 'content-type': 'application/octet-stream', Deprecation: 'true' },
    }),
    new Response('one\ntwo', { headers: { 'content-type': 'application/x-ndjson' } }),
    new Response('bad', { status: 502, headers: { 'content-type': 'application/problem+json' } }),
  ])
  const api = createClient<{
    '/bytes': { get: { response: Blob } }
    '/feed': { get: { response: string } }
  }>({ fetch })
  const bytes = await api.get('/bytes', { headers: { accept: 'application/octet-stream' } })
  expect(new Uint8Array(await bytes.arrayBuffer())).toEqual(Uint8Array.of(255, 0))
  expect(new Headers(seen[0]?.init.headers).get('accept')).toBe('application/octet-stream')
  expect(await api.get('/feed')).toBe('one\ntwo')
  await expect(api.get('/bytes')).rejects.toBeInstanceOf(ApiError)
})

test("a body is JSON unless the call's or the client's headers name another type", async () => {
  const { fetch, seen } = scripted([1, 2, 3, 4].map(() => new Response(null, { status: 204 })))
  type Paths = {
    '/m': { patch: { body: { a: null }; response: unknown }; post: { response: unknown } }
  }
  const patch = 'application/merge-patch+json'
  const body = { a: null }
  const options = { baseUrl: 'https://x.example', fetch }
  const api = createClient<Paths>(options)
  await api.patch('/m', { body })
  await api.patch('/m', { body, headers: { 'Content-Type': patch } })
  const own = createClient<Paths>({ ...options, headers: [['content-type', patch]] })
  await own.patch('/m', { body })
  await api.post('/m')
  expect(seen.map(({ init }) => new Headers(init.headers).get('content-type'))).toEqual([
    'application/json',
    patch,
    patch,
    null,
  ])
})
