import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  type ApiPaths,
  type Client,
  type ClientOptions,
  createClient,
  type RoutePaths,
} from '#openapi/client'
import { build } from '../build.ts'
import { loadConfig } from '../config.ts'

/** Anything that answers a request: an app's `handler`, a service, `{ fetch }`. */
export type App =
  | ((request: Request) => Response | Promise<Response>)
  | { fetch: (request: Request) => Response | Promise<Response> }

export interface TestClientOptions extends Omit<ClientOptions, 'fetch'> {
  /** Keep cookies the app sets and send them back, like a browser. Default `true`. */
  cookies?: boolean
  /** Follow redirects. Default `false`: a test usually checks the redirect itself. */
  followRedirects?: boolean
}

/** The in-process client, plus the raw `fetch` and the cookie jar. */
export type TestClient<P> = Client<P> & {
  /** A plain request to the app (a path, or a `Request`), through the cookie jar. */
  fetch(input: string | Request, init?: RequestInit): Promise<Response>
  /** The cookies the app has set so far. */
  cookies: Map<string, string>
}

/**
 * Calls the app in-process, through real routing, hooks, validation and rules, with no port. Typed like
 * `createClient`: `await testClient(app).GET('/api/posts/{id}', { params: { id: 1 } })`.
 */
export function testClient<P = ApiPaths & RoutePaths>(
  app: App,
  options: TestClientOptions = {},
): TestClient<P> {
  const handle = typeof app === 'function' ? app : (r: Request) => app.fetch(r)
  const base = options.baseUrl ?? 'http://localhost'
  const jar = new Map<string, string>()
  const keep = options.cookies !== false
  const send = async (request: Request, hops = 0): Promise<Response> => {
    if (keep && jar.size > 0 && !request.headers.has('cookie'))
      request.headers.set('cookie', [...jar].map(([k, v]) => `${k}=${v}`).join('; '))
    const response = await handle(request)
    if (keep)
      for (const line of response.headers.getSetCookie()) {
        const [pair = '', ...attrs] = line.split(';')
        const at = pair.indexOf('=')
        if (at < 1) continue
        const name = pair.slice(0, at).trim()
        const expired = attrs.some((a) => /^\s*max-age\s*=\s*(0|-)/i.test(a))
        if (expired) jar.delete(name)
        else jar.set(name, pair.slice(at + 1).trim())
      }
    const to = response.headers.get('location')
    if (
      options.followRedirects &&
      to &&
      response.status >= 300 &&
      response.status < 400 &&
      hops < 10
    ) {
      const method = response.status === 303 || request.method === 'POST' ? 'GET' : request.method
      return send(new Request(new URL(to, request.url), { method }), hops + 1)
    }
    return response
  }
  const fetcher = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
    send(new Request(typeof input === 'string' ? new URL(input, base) : input, init))
  const asFetch: typeof fetch = Object.assign(fetcher, { preconnect: () => {} })
  const client = createClient<P>({ ...options, baseUrl: base, fetch: asFetch })
  return Object.assign(client, { fetch: fetcher, cookies: jar })
}

/**
 * Builds the app at `root` (development build, in a temporary folder) and returns its handler, for
 * `testClient(await loadApp())`. Default: the working directory.
 */
export async function loadApp(
  root = process.cwd(),
): Promise<(request: Request) => Promise<Response>> {
  const config = await loadConfig(root, 'dev')
  const result = await build(config, {
    dev: true,
    outDir: mkdtempSync(join(tmpdir(), 'fyrqo-test-')),
  })
  const mod: unknown = await import(result.serverEntry)
  const handler: unknown = mod && typeof mod === 'object' ? Reflect.get(mod, 'handler') : undefined
  if (typeof handler !== 'function') throw new Error('[fyrqo/test] the built app has no handler')
  return (request) => Promise.resolve(handler(request))
}
