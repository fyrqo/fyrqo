import { MOCK_FETCH_KEY } from '#config/keys'
import type { AppPaths } from '#openapi/client'
import { compilePattern } from '#router'

/** What a matched key gives a function answer: the request, and the path's parameters (`{id}`, `[id]`). */
export interface MockMatch {
  params: Record<string, string>
}

/** An answer: a `Response`, JSON (any other value), or a function of the request that gives either. */
export type MockAnswer<T = unknown> =
  Response | T | ((request: Request, match: MockMatch) => Response | T | Promise<Response | T>)

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete'

/** `'GET /api/users/{id}'` for each operation of the app's typed paths. */
type OperationKey<P> = {
  [K in keyof P & string]: {
    [M in keyof P[K] & Method]: `${Uppercase<M>} ${K}`
  }[keyof P[K] & Method]
}[keyof P & string]

/** The response type of the operation `Key` names. */
type ResponseOf<P, Key> = Key extends `${infer M} ${infer K}`
  ? K extends keyof P
    ? Lowercase<M> extends keyof P[K]
      ? P[K][Lowercase<M>] extends { response: infer R }
        ? R
        : unknown
      : unknown
    : unknown
  : unknown

/**
 * The table `mockFetch` answers from. A key naming one of the app's own operations (`'GET /api/users/{id}'`)
 * must answer with its response type; any other key (another service, a path the app doesn't type) takes any
 * answer.
 */
export type MockRoutes<P = AppPaths> = {
  [Key in OperationKey<P>]?: MockAnswer<ResponseOf<P, Key>>
} & Record<string, MockAnswer>

export interface MockedFetch {
  /** Every request made while the mock was on, in order. */
  calls: Request[]
  /** Puts the real `fetch` back. */
  restore(): void
}

const toResponse = (value: unknown): Response =>
  value instanceof Response ? value : Response.json(value)

interface Entry {
  method: string | undefined
  origin: string | undefined
  path: string
  answer: unknown
  /** For a path with parameters: its pattern, compiled as the router compiles route ids. */
  pattern: { regex: RegExp; keys: string[] } | undefined
}

/** One table key: `GET /api/x`, `https://host/path/*`, `/api/users/{id}`. */
function entry(key: string, answer: unknown): Entry {
  const m = /^([A-Z]+)\s+(.+)$/.exec(key)
  const url = (m?.[2] ?? key).trim()
  const abs = /^([a-z][a-z\d+.-]*:\/\/[^/]+)(\/.*)?$/i.exec(url)
  const path = abs ? (abs[2] ?? '/') : url
  // `{id}` (an OpenAPI path) is `[id]` (a route id): one pattern syntax, the router's.
  const route = path.replace(/\{(\w+)\}/g, '[$1]')
  const pattern = /\[/.test(route) && !route.includes('?') ? compilePattern(route) : undefined
  return { method: m?.[1], origin: abs?.[1]?.toLowerCase(), path, answer, pattern }
}

/** The parameters when `entry` answers `url`, or `undefined`. */
function matchEntry(e: Entry, url: URL): Record<string, string> | undefined {
  if (e.origin !== undefined && e.origin !== url.origin) return undefined
  // A key with a query matches the path and query exactly; one without matches the path, whatever the query.
  const target = e.path.includes('?') ? url.pathname + url.search : url.pathname
  if (e.pattern) {
    const found = e.pattern.regex.exec(url.pathname)
    if (!found) return undefined
    return Object.fromEntries(
      e.pattern.keys.map((k, i) => [k, decodeURIComponent(found[i + 1] ?? '')]),
    )
  }
  if (e.path.endsWith('*')) return target.startsWith(e.path.slice(0, -1)) ? {} : undefined
  return target === e.path ? {} : undefined
}

/**
 * Answers `fetch` calls from a table, for `resource` and for server code that calls other services:
 * `mockFetch({ 'GET /api/users/{id}': (r, { params }) => ({ id: params.id }), 'https://api.example.com/*': … })`.
 * A key is a method and URL, or a URL (any method); a path may have parameters (`{id}` or `[id]`) or end in `*`.
 * A key without an origin matches any origin. Keys of the app's own operations are typed by their responses. A
 * request no key matches fails with a 501 that names it, so a missing mock is never a silent network call.
 */
export function mockFetch<P = AppPaths>(routes: MockRoutes<P>): MockedFetch {
  const real = globalThis.fetch
  const calls: Request[] = []
  const table = Object.entries(routes).map(([key, answer]) => entry(key, answer))
  const mocked = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = new Request(
      typeof input === 'string' && input.startsWith('/')
        ? new URL(input, 'http://localhost')
        : input,
      init,
    )
    calls.push(request.clone())
    const url = new URL(request.url)
    for (const e of table) {
      if (e.method && e.method !== request.method) continue
      const params = matchEntry(e, url)
      if (params === undefined) continue
      const { answer } = e
      return toResponse(typeof answer === 'function' ? await answer(request, { params }) : answer)
    }
    return new Response(`[fyrqo/test] no mock for ${request.method} ${request.url}`, {
      status: 501,
    })
  }
  globalThis.fetch = Object.assign(mocked, { preconnect: () => {}, [MOCK_FETCH_KEY]: true })
  return {
    calls,
    restore: () => {
      globalThis.fetch = real
    },
  }
}
