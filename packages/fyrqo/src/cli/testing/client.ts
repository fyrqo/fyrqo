import { SESSION_COOKIE, SESSION_SECRET_ENV } from '#config/defaults'
import { base64url } from '#config/text'
import { type AppPaths, type Client, type ClientOptions, createClient } from '#openapi/client'
import type { SessionValues } from '#router'
import { sealSession } from '#server/session'
import type { TestSession } from './app.ts'

export type { LoadAppOptions, LoadedApp, TestSession } from './app.ts'
export { loadApp } from './app.ts'

/** Anything that answers a request: an app's `handler`, a service, `{ fetch }`, or what `loadApp` built. */
export type App = (
  | ((request: Request) => Response | Promise<Response>)
  | { fetch: (request: Request) => Response | Promise<Response> }
) & {
  /** The app's session settings (`loadApp` gives them), for `as()`. */
  readonly session?: TestSession
}

export interface TestClientOptions extends Omit<ClientOptions, 'fetch'> {
  /** Keep cookies the app sets and send them back, like a browser. Default `true`. */
  cookies?: boolean
  /** Follow redirects. Default `false`: a test usually checks the redirect itself. */
  followRedirects?: boolean
  /**
   * The app's session cookie and key, for `as()`. Default: what `loadApp` read from the app's config, else the
   * default cookie name and the key in `SESSION_SECRET`.
   */
  session?: Partial<TestSession>
}

/** The in-process client, plus the raw `fetch`, the cookie jar and `as()`. */
export type TestClient<P> = Client<P> & {
  /** A plain request to the app (a path, or a `Request`), through the cookie jar. */
  fetch(input: string | Request, init?: RequestInit): Promise<Response>
  /** The cookies the app has set so far. */
  cookies: Map<string, string>
  /**
   * Another client, with a cookie jar of its own that holds a session with `values`, signed in now: the app reads
   * them from `ctx.session` as if the visitor had signed in. `testClient(app).as({ user: 'ann', role: 'admin' })`.
   */
  as(values: Partial<SessionValues>): TestClient<P>
}

/** At most this many redirects in a row are followed, as browsers stop a loop. */
const MAX_REDIRECTS = 10

/** The session settings `as()` seals with: the options', then the app's, then the defaults. */
function sessionOf(app: App, options: TestClientOptions): TestSession {
  const given = { ...app.session, ...options.session }
  const secret = given.secret ?? process.env[SESSION_SECRET_ENV]?.split(',')[0]?.trim()
  if (!secret)
    throw new Error(
      `[fyrqo/test] as() seals the session with the app's key: use loadApp(), or set ${SESSION_SECRET_ENV}, or pass { session: { secret } }`,
    )
  if (given.store === 'kv')
    throw new Error(
      "[fyrqo/test] as() writes the session into its cookie, and app.session.store 'kv' keeps it in ctx.kv: sign in through the app's own route instead",
    )
  return { cookie: given.cookie ?? SESSION_COOKIE, secret }
}

/** A sealed session cookie holding `values`, signed in now, in the format both runtimes open. */
async function sessionCookie(
  values: Partial<SessionValues>,
  session: TestSession,
): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  const id = base64url(crypto.getRandomValues(new Uint8Array(16)))
  return sealSession(
    { i: id, d: { ...values }, c: now, a: now, r: now },
    session.secret,
    session.cookie,
  )
}

/** Keeps the cookies of one response in `jar`; one with `Max-Age=0` (or below) leaves it. */
function keepCookies(jar: Map<string, string>, response: Response): void {
  for (const line of response.headers.getSetCookie()) {
    const [pair = '', ...attrs] = line.split(';')
    const at = pair.indexOf('=')
    if (at < 1) continue
    const name = pair.slice(0, at).trim()
    const expired = attrs.some((a) => /^\s*max-age\s*=\s*(0|-)/i.test(a))
    if (expired) jar.delete(name)
    else jar.set(name, pair.slice(at + 1).trim())
  }
}

/**
 * The request that follows a redirect, as `fetch` makes it: a GET without a body after a 303, and in place of a POST
 * after a 301 or 302. Any other one goes again as it was.
 */
function redirected(sent: Request, status: number, to: string): Request {
  const url = new URL(to, sent.url)
  const get = status === 303 ? sent.method !== 'HEAD' : status < 303 && sent.method === 'POST'
  if (!get) return new Request(url, sent)
  const headers = new Headers(sent.headers)
  for (const name of [...headers.keys()]) if (name.startsWith('content-')) headers.delete(name)
  return new Request(url, { headers })
}

/**
 * Calls the app in-process, through real routing, hooks, validation and rules, with no port. Typed like
 * `createClient`: `await testClient(app).get('/api/posts/{id}', { params: { id: 1 } })`.
 */
export function testClient<P = AppPaths>(app: App, options: TestClientOptions = {}): TestClient<P> {
  return clientWith<P>(app, options, new Map(), Promise.resolve())
}

function clientWith<P>(
  app: App,
  options: TestClientOptions,
  jar: Map<string, string>,
  /** Settles once the jar holds what it starts with (`as()` seals its cookie asynchronously). */
  ready: Promise<void>,
): TestClient<P> {
  const handle = typeof app === 'function' ? app : (r: Request) => app.fetch(r)
  const base = options.baseUrl ?? 'http://localhost'
  const keep = options.cookies !== false
  const send = async (request: Request, hops = 0): Promise<Response> => {
    await ready
    // As the caller made it, before the app reads it: a redirect may set a cookie, and the next request takes that one.
    const sent = options.followRedirects ? request.clone() : request
    if (keep && jar.size > 0 && !request.headers.has('cookie'))
      request.headers.set('cookie', [...jar].map(([k, v]) => `${k}=${v}`).join('; '))
    const response = await handle(request)
    if (keep) keepCookies(jar, response)
    const to = response.headers.get('location')
    if (
      options.followRedirects &&
      to &&
      response.status >= 300 &&
      response.status < 400 &&
      hops < MAX_REDIRECTS
    )
      return send(redirected(sent, response.status, to), hops + 1)
    return response
  }
  const fetcher = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
    send(new Request(typeof input === 'string' ? new URL(input, base) : input, init))
  const asFetch: typeof fetch = Object.assign(fetcher, { preconnect: () => {} })
  const client = createClient<P>({ ...options, baseUrl: base, fetch: asFetch })
  const as = (values: Partial<SessionValues>): TestClient<P> => {
    const session = sessionOf(app, options)
    const own = new Map<string, string>()
    const sealed = sessionCookie(values, session).then((cookie) => {
      own.set(session.cookie, cookie)
    })
    return clientWith<P>(app, options, own, sealed)
  }
  return Object.assign(client, { fetch: fetcher, cookies: jar, as })
}
