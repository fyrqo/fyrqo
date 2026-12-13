import type { Database, FileStore, KvStore, StoredFile } from '#data'
import { memoryKv, sqlite } from '#data'
import type { Locale, Params, Platform, RequestContext } from '#router'

/** Files kept in memory, for tests (`ctx.files`). */
export function memoryFiles(): FileStore {
  const files = new Map<string, { bytes: ArrayBuffer; type?: string; etag: string }>()
  let version = 0
  return {
    async get(key) {
      const f = files.get(key)
      if (!f) return null
      const body = new Response(f.bytes).body ?? new ReadableStream()
      const stored: StoredFile = {
        body,
        size: f.bytes.byteLength,
        etag: f.etag,
        text: () => new Response(body).text(),
        json: <T>(): Promise<T> => new Response(body).json(),
        ...(f.type ? { type: f.type } : {}),
      }
      return stored
    },
    async put(key, body, options = {}) {
      const bytes = await new Response(
        body instanceof Uint8Array ? body.slice() : body,
      ).arrayBuffer()
      files.set(key, {
        bytes,
        etag: `"${++version}"`,
        ...(options.type ? { type: options.type } : {}),
      })
    },
    async delete(key) {
      files.delete(key)
    },
    async list(prefix = '') {
      return [...files.keys()].filter((k) => k.startsWith(prefix)).sort()
    },
  }
}

export interface ContextOptions<P extends Params = Params> {
  /** Default `http://localhost/`. A path is taken relative to it. */
  url?: string | URL
  /** Default `GET`, or `POST` with a `body`. */
  method?: string
  headers?: HeadersInit
  /** A plain object is sent as JSON; `FormData`, `URLSearchParams` and strings as they are. */
  body?: BodyInit | Record<string, unknown> | unknown[]
  /** Cookies sent with the request. */
  cookies?: Record<string, string>
  params?: P
  search?: Record<string, unknown>
  locals?: Record<string, unknown>
  platform?: Platform
  /** Default: in memory, fresh for each context. */
  kv?: KvStore
  /** Default: a temporary SQLite database, fresh for each context. */
  db?: Database
  /** Default: in memory, fresh for each context. */
  files?: FileStore
  locale?: string
}

/** A request context for a test, with what the code under test set on the response. */
export type TestContext<P extends Params = Params> = RequestContext<P> & {
  /** The headers `setHeader` added. */
  responseHeaders: Headers
}

const isBody = (b: unknown): b is BodyInit =>
  typeof b === 'string' ||
  b instanceof FormData ||
  b instanceof URLSearchParams ||
  b instanceof Blob ||
  b instanceof ArrayBuffer ||
  ArrayBuffer.isView(b) ||
  b instanceof ReadableStream

/**
 * A request context to call a `loader`, `action`, endpoint or hook directly:
 * `await loader(createContext({ params: { slug: 'hello' } }))`. Storage is in memory unless given.
 */
export function createContext(
  options?: ContextOptions<Record<string, never>>,
): TestContext<Record<string, never>>
export function createContext<P extends Params>(
  options: ContextOptions<P> & { params: P },
): TestContext<P>
export function createContext(options: ContextOptions = {}): TestContext {
  const url = new URL(options.url ?? '/', 'http://localhost/')
  const headers = new Headers(options.headers)
  let body: BodyInit | undefined
  if (options.body !== undefined) {
    if (isBody(options.body)) body = options.body
    else {
      body = JSON.stringify(options.body)
      if (!headers.has('content-type')) headers.set('content-type', 'application/json')
    }
  }
  if (options.cookies)
    headers.set(
      'cookie',
      Object.entries(options.cookies)
        .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
        .join('; '),
    )
  const request = new Request(url, {
    method: options.method ?? (body === undefined ? 'GET' : 'POST'),
    headers,
    ...(body === undefined ? {} : { body }),
  })
  const responseHeaders = new Headers()
  const ctx: TestContext = {
    request,
    url,
    params: options.params ?? {},
    search: options.search ?? {},
    platform: options.platform ?? {},
    locals: options.locals ?? {},
    setHeader: (name: string, value: string) => responseHeaders.set(name, value),
    kv: options.kv ?? memoryKv(),
    db: options.db ?? sqlite(':memory:'),
    files: options.files ?? memoryFiles(),
    locale: options.locale ?? 'en',
    responseHeaders,
  }
  return ctx
}

export type { Locale }
