// What a page has to tell apart when a call fails (RFC 0055): no connection, too slow, given up, or what the API
// said. And the 401 of a session that ended, answered with a sign-in dialog.
import { afterAll, describe, expect, test } from 'bun:test'
import {
  ApiError,
  type ClientOptions,
  createClient,
  createDataClient,
  isNetworkError,
} from '../../src/openapi/client.ts'

interface Api {
  '/orders': { get: { response: { count: number } }; post: { response: { count: number } } }
}
type Fetch = (url: string | URL | Request, init?: RequestInit) => Promise<Response>
const client = (fetch: Fetch, options: ClientOptions = {}) =>
  createClient<Api>({
    baseUrl: 'https://api.example.com',
    ...options,
    fetch: Object.assign(fetch, { preconnect() {} }),
  })
const failureOf = (call: Promise<unknown>): Promise<unknown> =>
  call.then(
    () => 'no failure',
    (e: unknown) => e,
  )

const servers: { stop(now: boolean): unknown }[] = []
afterAll(() => {
  for (const server of servers) server.stop(true)
})

/** An answer as a browser has it: the signal of the request ends its body too, for as long as nobody has read it. */
function answered(status: number, body: unknown, signal: AbortSignal | null | undefined): Response {
  const bytes = new TextEncoder().encode(JSON.stringify(body))
  let sent = false
  const stream = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        signal?.addEventListener('abort', () => {
          if (!sent) controller.error(signal.reason)
        })
      },
      pull(controller) {
        sent = true
        controller.enqueue(bytes)
        controller.close()
      },
    },
    { highWaterMark: 0 },
  )
  return new Response(stream, { status, headers: { 'content-type': 'application/json' } })
}

describe('a session that has ended', () => {
  /** An API that wants a cookie, and a dialog that is open for `open` ms. */
  const signIn = (open: number, succeeds: boolean) => {
    const calls: RequestInit[] = []
    let signedIn = false
    let dialogs = 0
    const api = client(
      async (_url, init = {}) => {
        calls.push(init)
        return signedIn
          ? answered(200, { count: 3 }, init.signal)
          : answered(401, { title: 'Sign in' }, init.signal)
      },
      {
        timeout: 40,
        auth: {
          add: (request) => {
            request.init.credentials = 'include'
          },
          challenge: async () => {
            dialogs++
            await Bun.sleep(open)
            signedIn = succeeds
            return succeeds
          },
        },
      },
    )
    return { api, calls, dialogs: () => dialogs }
  }

  test('the call waits for the sign-in and goes again, with a new `timeout`', async () => {
    const { api, calls, dialogs } = signIn(80, true)
    expect(await api.post('/orders')).toEqual({ count: 3 })
    expect(calls.map((init) => init.credentials)).toEqual(['include', 'include'])
    expect(calls[0]?.signal?.aborted).toBe(true)
    expect(calls[1]?.signal?.aborted).toBe(false)
    expect(dialogs()).toBe(1)
  })

  test('a dialog that is closed leaves the 401, however long it was open', async () => {
    const { api, calls } = signIn(80, false)
    const error = await failureOf(api.get('/orders'))
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ status: 401, problem: { title: 'Sign in' } })
    expect(calls).toHaveLength(1)
  })
})

describe('`onError`', () => {
  const down: Fetch = async () => {
    throw new TypeError('down')
  }

  test('is awaited: the call fails after it', async () => {
    const order: string[] = []
    const onError = async (): Promise<void> => {
      await Bun.sleep(5)
      order.push('told')
    }
    await failureOf(client(down, { onError }).get('/orders'))
    order.push('failed')
    expect(order).toEqual(['told', 'failed'])
  })

  test('what it throws takes the place of the failure, and the hooks after it do not run', async () => {
    const later: unknown[] = []
    const onError = [
      (error: unknown) => {
        throw new Error('No connection', { cause: error })
      },
      (error: unknown) => later.push(error),
    ]
    const refused: Fetch = async () => new Response('{}', { status: 409 })
    for (const fetch of [down, refused]) {
      const api = client(fetch, { onError })
      expect(await failureOf(api.get('/orders'))).toMatchObject({ message: 'No connection' })
      // Also for a call that would have resolved with the answer.
      const quiet = failureOf(api.get('/orders', { throw: false }))
      expect(await quiet).toMatchObject({ message: 'No connection' })
    }
    expect(later).toEqual([])
  })

  test('does not hear what the app throws before the request', async () => {
    const heard: unknown[] = []
    const onRequest = (): void => {
      throw new Error('no token')
    }
    const api = client(down, { onRequest, onError: (error) => heard.push(error) })
    expect(await failureOf(api.get('/orders'))).toMatchObject({ message: 'no token' })
    expect(heard).toEqual([])
  })
})

describe('`isNetworkError`', () => {
  test('a server that nobody can reach, whatever the browser says of it', async () => {
    const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response() })
    const baseUrl = server.url.origin
    await server.stop(true)
    expect(isNetworkError(await failureOf(createClient<Api>({ baseUrl }).get('/orders')))).toBe(
      true,
    )

    for (const words of ['Failed to fetch', 'NetworkError when attempting…', 'Load failed']) {
      const seen: unknown[] = []
      const api = client(
        async () => {
          throw new TypeError(words)
        },
        {
          retry: ({ error, attempt }) => {
            seen.push(isNetworkError(error))
            return attempt < 2 ? 0 : undefined
          },
          onError: (error) => seen.push(isNetworkError(error)),
        },
      )
      expect(isNetworkError(await failureOf(api.get('/orders')))).toBe(true)
      expect(seen).toEqual([true, true, true])
    }
  })

  test('not a timeout, a call that was given up, an answer, or a mistake of the app', async () => {
    const never = (): Promise<Response> => new Promise(() => {})
    const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: never })
    servers.push(server)
    const slow = createClient<Api>({ baseUrl: server.url.origin })
    const late = await failureOf(slow.get('/orders', { timeout: 20 }))
    expect(late).toMatchObject({ name: 'TimeoutError' })
    const given = await failureOf(slow.get('/orders', { signal: AbortSignal.timeout(20) }))
    const leave = new AbortController()
    const left = failureOf(slow.get('/orders', { signal: leave.signal }))
    leave.abort(new TypeError('left the page'))

    const answers = (text: string, status = 200): Fetch => {
      return async () =>
        new Response(text, { status, headers: { 'content-type': 'application/json' } })
    }
    const hook = client(answers('{}'), {
      onResponse: () => {
        throw new TypeError('x is undefined')
      },
    })
    const broken: Fetch = async () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            controller.error(new TypeError('network error'))
          },
        }),
      )
    const others = [
      await failureOf(client(broken).get('/orders')),
      late,
      given,
      await left,
      await failureOf(client(answers('{}', 503)).get('/orders')),
      await failureOf(client(answers('{"count":')).get('/orders')),
      await failureOf(hook.get('/orders')),
      new TypeError('Failed to fetch'),
      'Failed to fetch',
      undefined,
    ]
    expect(others.map(isNetworkError)).toEqual(others.map(() => false))
  })

  test('the data client says the same', async () => {
    const fetch = async (): Promise<Response> => {
      throw new TypeError('down')
    }
    const api = createDataClient<Api>({
      baseUrl: 'https://api.example.com',
      fetch: Object.assign(fetch, { preconnect() {} }),
    })
    expect(isNetworkError(await failureOf(api.get('/orders')))).toBe(true)
  })
})
