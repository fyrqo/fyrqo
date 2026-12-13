/** An answer: a `Response`, JSON (any other value), or a function of the request that gives either. */
export type MockAnswer =
  | Response
  | unknown
  | ((request: Request) => Response | unknown | Promise<Response | unknown>)

export interface MockedFetch {
  /** Every request made while the mock was on, in order. */
  calls: Request[]
  /** Puts the real `fetch` back. */
  restore(): void
}

const toResponse = (value: unknown): Response =>
  value instanceof Response ? value : Response.json(value)

/**
 * Answers `fetch` calls from a table, for `resource` and for server code that calls other services:
 * `mockFetch({ 'GET /api/user': { name: 'Ann' }, 'https://api.example.com/*': (r) => new Response('ok') })`.
 * A key is a method and URL, or a URL (any method); a URL may end in `*`. Relative URLs match the path. A request
 * no key matches fails with a 501 that names it, so a missing mock is never a silent network call.
 */
export function mockFetch(routes: Record<string, MockAnswer>): MockedFetch {
  const real = globalThis.fetch
  const calls: Request[] = []
  const table = Object.entries(routes).map(([key, answer]) => {
    const m = /^([A-Z]+)\s+(.+)$/.exec(key)
    return { method: m?.[1], url: (m?.[2] ?? key).trim(), answer }
  })
  const match = (request: Request): MockAnswer | undefined => {
    const url = new URL(request.url)
    for (const r of table) {
      if (r.method && r.method !== request.method) continue
      const target = r.url.startsWith('/') ? url.pathname + url.search : url.href
      const ok = r.url.endsWith('*') ? target.startsWith(r.url.slice(0, -1)) : target === r.url
      if (ok) return r.answer
    }
    return undefined
  }
  const mocked = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = new Request(
      typeof input === 'string' && input.startsWith('/')
        ? new URL(input, 'http://localhost')
        : input,
      init,
    )
    calls.push(request.clone())
    const answer = match(request)
    if (answer === undefined)
      return new Response(`[fyrqo/test] no mock for ${request.method} ${request.url}`, {
        status: 501,
      })
    return toResponse(typeof answer === 'function' ? await answer(request) : answer)
  }
  globalThis.fetch = Object.assign(mocked, { preconnect: () => {} })
  return {
    calls,
    restore: () => {
      globalThis.fetch = real
    },
  }
}
