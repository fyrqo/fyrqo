/**
 * A client that went away (its request's signal aborted) is not an error of the app's (RFC 0031 §9): the abort, or an
 * `AbortError` of work made with the signal, reaches neither `handleError` nor the error log, and the answer is a 499
 * nobody reads. Any other error is reported as before, the client gone or not. The real sockets are in
 * `test/serve/disconnect.test.ts`.
 */
import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import type { EndpointModule, RouteDef } from '#router'
import type { HandleError } from '../../src/server/handler.ts'
import { createHandler } from '../../src/server/index.ts'

const manifest = { islands: {}, loader: 'LOADER()', css: { inline: '' } }

const endpoints: Record<string, EndpointModule> = {
  // The abort itself, as `await signal` or a stream would reject.
  '/reason': {
    GET: async (ctx) => {
      throw ctx.request.signal.reason
    },
  },
  // An `AbortError` of other work made with the signal (an outbound `fetch`).
  '/abort-error': {
    GET: async () => {
      throw new DOMException('This operation was aborted', 'AbortError')
    },
  },
  // The same in work that goes on beside the answer.
  '/deferred': {
    GET: async (ctx) => {
      ctx.defer(async () => {
        throw new DOMException('This operation was aborted', 'AbortError')
      })
      return new Response('ok')
    },
  },
  // The app's own failure, after the client left.
  '/fails': {
    GET: async () => {
      throw new Error('the database is down')
    },
  },
}

function app(dev: boolean, reported: unknown[]): ReturnType<typeof createHandler> {
  const routes: RouteDef[] = Object.entries(endpoints).map(([pattern, endpoint]) => ({
    id: pattern,
    pattern,
    layouts: [],
    endpoint,
  }))
  const handleError: HandleError = ({ error }) => {
    reported.push(error)
  }
  return createHandler({ manifest, routes, options: { dev }, hooks: { handleError } })
}

/** A request whose client has gone. */
function gone(path: string, reason?: unknown): Request {
  const c = new AbortController()
  c.abort(reason)
  return new Request(`http://localhost${path}`, { signal: c.signal })
}

let errors: ReturnType<typeof spyOn>
let infos: ReturnType<typeof spyOn>
beforeEach(() => {
  errors = spyOn(console, 'error').mockImplementation(() => {})
  infos = spyOn(console, 'info').mockImplementation(() => {})
})
afterEach(() => {
  errors.mockRestore()
  infos.mockRestore()
})

test('the abort of a request whose client left is not reported, and nobody reads its 499', async () => {
  const reported: unknown[] = []
  const handle = app(false, reported)
  for (const r of [
    gone('/reason'),
    gone('/reason', new Error('socket closed')),
    gone('/abort-error'),
  ]) {
    const res = await handle(r)
    expect(res.status).toBe(499)
    expect(await res.text()).toBe('')
  }
  expect(reported).toEqual([])
  expect(errors).not.toHaveBeenCalled()
  expect(infos).not.toHaveBeenCalled()
})

test('deferred work that ends with its client is not reported either', async () => {
  const reported: unknown[] = []
  const handle = app(false, reported)
  await handle(gone('/deferred'))
  await Bun.sleep(1)
  expect(reported).toEqual([])
  expect(errors).not.toHaveBeenCalled()
  // With the client still there, the same error is the app's.
  await handle(new Request('http://localhost/deferred'))
  await Bun.sleep(1)
  expect(reported).toHaveLength(1)
  expect(errors).toHaveBeenCalledTimes(1)
})

test('in development, one quiet line says the client disconnected', async () => {
  const handle = app(true, [])
  await handle(gone('/reason'))
  expect(errors).not.toHaveBeenCalled()
  expect(infos.mock.calls).toEqual([['[fyrqo] GET /reason: the client disconnected']])
})

test('another error is reported as before, the client gone or not', async () => {
  const reported: unknown[] = []
  const handle = app(false, reported)
  for (const r of [gone('/fails'), new Request('http://localhost/fails')]) {
    expect((await handle(r)).status).toBe(500)
  }
  expect(reported.map((e) => (e instanceof Error ? e.message : e))).toEqual([
    'the database is down',
    'the database is down',
  ])
  expect(errors).toHaveBeenCalledTimes(2)
})

test('an AbortError while the client is still there is the app’s (its own timeout, say)', async () => {
  const reported: unknown[] = []
  const res = await app(false, reported)(new Request('http://localhost/abort-error'))
  expect(res.status).toBe(500)
  expect(reported).toHaveLength(1)
})
