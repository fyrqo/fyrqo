import { SQLITE_PATH } from '#config/defaults'
import { canonicalPath } from '#config/paths'
import type { FileStore, StoredFile } from '#data'
import { memoryKv, safeKey, sqlite } from '#data'
import { sendersBy } from '#realtime/senders'
import type {
  AppDatabase,
  AppDbs,
  AppFiles,
  AppKv,
  AppKvs,
  Locale,
  Params,
  Platform,
  RequestContext,
  RouteId,
  RouteInfo,
  RouteLocals,
  RouteParams,
  SearchParams,
  Session,
  SessionValues,
} from '#router'
import { hostPlatform, requestLocals } from '#router'
import { platformTls } from '#server'
import { createCookies, headerSetter } from '#server/cookies'
import { Claim, Owners } from '#server/session'
import { type ContextJobs, contextJobs, registerJobs, type SentJobs } from './jobs.ts'

/** Files kept in memory, for tests (`ctx.files`). */
export function memoryFiles(): FileStore {
  const files = new Map<string, { bytes: ArrayBuffer; type?: string; etag: string }>()
  let version = 0
  return {
    async get(key) {
      const f = files.get(safeKey(key))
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
      const name = safeKey(key)
      const bytes = await new Response(
        body instanceof Uint8Array ? body.slice() : body,
      ).arrayBuffer()
      files.set(name, {
        bytes,
        etag: `"${++version}"`,
        ...(options.type ? { type: options.type } : {}),
      })
    },
    async delete(key) {
      files.delete(safeKey(key))
    },
    async list(prefix = '') {
      return [...files.keys()].filter((k) => k.startsWith(prefix)).sort()
    },
  }
}

export interface ContextOptions<P extends Params = Params> {
  /** Default `http://localhost/`. A path is taken relative to it. */
  url?: string | URL
  /** `ctx.path`. Default: the URL's path. A page's address in another language needs it: a context knows no languages. */
  path?: string
  /** Default `GET`, or `POST` with a `body`. */
  method?: string
  headers?: HeadersInit
  /** A plain object is sent as JSON; `FormData`, `URLSearchParams` and strings as they are. */
  body?: BodyInit | Record<string, unknown> | unknown[]
  /** Cookies sent with the request. */
  cookies?: Record<string, string>
  params?: P
  /** `ctx.route.id`: the route's id (`'/blog/[slug]'`). Default: the URL's path. */
  route?: NonNullable<RouteInfo['id']>
  search?: Record<string, unknown>
  locals?: Record<string, unknown>
  /** What the host would pass, as far as the test needs it. */
  platform?: Platform | Record<string, unknown>
  /** Default: in memory, fresh for each context. */
  kv?: AppKv
  /** Default: a temporary SQLite database, fresh for each context. Give your own driver to test with it. */
  db?: AppDatabase
  /** Default: in memory, fresh for each context. */
  files?: AppFiles
  /** `ctx.kvs`, the named KV stores. Default: none. */
  kvs?: AppKvs
  /** `ctx.dbs`, the named databases. Default: none. */
  dbs?: AppDbs
  /**
   * The app's jobs, by name (`{ 'send-receipt': sendReceipt }`, each module's default export): sends are checked by
   * their schemas and queued in memory, and `runJobs(ctx)` runs them with this context's stores. Or a `Jobs` of your
   * own. Default: each send is recorded, and nothing runs. `ctx.jobs.sent()` lists the sends either way.
   */
  jobs?: ContextJobs
  /** `ctx.channels`: senders of your own, to see what is sent. Default: nobody is connected. */
  channels?: RequestContext['channels']
  locale?: string
  /** What `ctx.session` holds. A session is always there in tests, configured or not. */
  session?: Partial<SessionValues>
}

/**
 * The options of a context for the route they name: `params`, `search` and `locals` are the route's. `params` is
 * required when the route has any.
 */
export type RouteContextOptions<R extends RouteId> = Omit<
  ContextOptions,
  'route' | 'params' | 'search' | 'locals'
> & {
  /** `ctx.route.id`, the route's id (`'/blog/[slug]'`): the context fits a loader written for it. */
  route: R
  search?: Partial<SearchParams<R>>
  locals?: Partial<RouteLocals<R>> & Record<string, unknown>
} & (Record<never, never> extends RouteParams<R>
    ? { params?: RouteParams<R> }
    : { params: RouteParams<R> })

/**
 * A session in memory, for tests: what it holds is `values`, and `regenerate` and `destroy` act on it. With `kv`, the
 * sessions of an owner end there as they do in an app.
 */
export function memorySession(
  values: Partial<SessionValues> = {},
  kv: Pick<AppKv, 'get' | 'set'> = memoryKv(),
): Session {
  const isNew = Object.keys(values).length === 0
  const claim = new Claim(new Owners(() => kv), isNew ? null : {})
  const data: Record<string, unknown> = { ...values }
  let id = crypto.randomUUID()
  let signedIn: number | undefined
  return {
    get id() {
      return id
    },
    isNew,
    get: (key) => data[key],
    has: (key) => Object.hasOwn(data, key),
    set(key, value) {
      data[key] = value
    },
    delete(key) {
      delete data[key]
    },
    async regenerate(options) {
      if (options) await claim.renew(options)
      id = crypto.randomUUID()
      signedIn = Date.now()
    },
    destroy(options) {
      claim.drop(options?.everywhere)
      // The app's session waits for it when the answer is written. In memory it is done at once.
      if (claim.ending) void claim.settle()
      for (const k of Object.keys(data)) delete data[k]
      id = crypto.randomUUID()
      signedIn = undefined
    },
    authAge: () =>
      signedIn === undefined ? undefined : Math.floor((Date.now() - signedIn) / 1000),
  }
}

/**
 * A request context for a test, with what the code under test set on the response. `TestContext<'/blog/[slug]'>` is
 * a route's, `TestContext<{ slug: string }>` has these params.
 */
export type TestContext<R = Params> = Omit<RequestContext<R>, 'jobs'> & {
  /** Set, as past routing: a test context can be given to a hook. */
  route: RouteInfo<NonNullable<RouteInfo['id']>>
  /** `ctx.jobs`, plus `sent()`: what the code under test sent, in order. */
  jobs: RequestContext<R>['jobs'] & SentJobs
  /** The headers `setHeader` added. */
  responseHeaders: Headers
  /** What `ctx.audit` wrote, in order. */
  audits: { event: string; details: Record<string, unknown> }[]
  /** What the code under test handed to `ctx.defer`: `await Promise.all(ctx.deferred)` to let it finish. */
  deferred: Promise<unknown>[]
}

/** What is made: the URL's path stands for the route when a test names none. */
type AnyContext = Omit<TestContext, 'route'> & { route: RouteInfo<string> }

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
 * `await loader(createContext({ route: '/blog/[slug]', params: { slug: 'hello' } }))`. The route's name gives the
 * context the route's types; without it, code that takes any route's context accepts it. Storage is in memory unless
 * given.
 */
export function createContext<R extends RouteId>(options: RouteContextOptions<R>): TestContext<R>
export function createContext(
  options?: ContextOptions<Record<string, never>>,
): TestContext<Record<string, never>>
export function createContext<P extends Params>(
  options: ContextOptions<P> & { params: P },
): TestContext<P>
export function createContext(options: ContextOptions = {}): AnyContext {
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
  const audits: TestContext['audits'] = []
  const deferred: Promise<unknown>[] = []
  const platform = hostPlatform(options.platform ?? {})
  const kv = options.kv ?? memoryKv()
  const data = {
    kv,
    db: options.db ?? sqlite(SQLITE_PATH),
    files: options.files ?? memoryFiles(),
    kvs: options.kvs ?? {},
    dbs: options.dbs ?? {},
  }
  const requestId = crypto.randomUUID()
  const channels =
    options.channels ?? sendersBy(() => ({ to: () => ({ emit() {}, close() {} }), broadcast() {} }))
  const jobs = contextJobs({ jobs: options.jobs, data, platform, requestId, channels })
  const ctx: AnyContext = {
    request,
    url,
    path: options.path ?? canonicalPath(url.pathname, 'ignore'),
    params: options.params ?? {},
    route: { id: options.route ?? url.pathname },
    search: options.search ?? {},
    platform,
    // `platform: { tls: { peer } }` gives a test the client certificate a mutual-TLS connection would.
    tls: platformTls(platform),
    locals: requestLocals(options.locals),
    setHeader: headerSetter(responseHeaders),
    defer: (task) => {
      deferred.push(Promise.resolve().then(typeof task === 'function' ? task : () => task))
    },
    deferred,
    ...data,
    jobs: jobs.jobs,
    channels,
    locale: options.locale ?? 'en',
    cookies: createCookies(request, responseHeaders),
    requestId,
    session: memorySession(options.session, kv),
    responseHeaders,
    audits,
    audit: (event, details = {}) => {
      audits.push({ event, details })
    },
  }
  registerJobs(ctx, jobs.run)
  return ctx
}

export type { Locale }
