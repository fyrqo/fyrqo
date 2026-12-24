/**
 * A returned answer counts like a thrown one: `redirect()`, `error()` and `notFound()` answer the request in every
 * place where the framework takes a value back from the app.
 */
import { describe, expect, spyOn, test } from 'bun:test'
import { Await, type AwaitProps, Suspense } from '../../src/core/index.ts'
import { contract, implement } from '../../src/openapi/contract.ts'
import { parseSearch, route } from '../../src/openapi/route.ts'
import { s } from '../../src/openapi/schema.ts'
import { type ChannelModule, Hub, open, type Session } from '../../src/realtime/server.ts'
import type { Codec } from '../../src/router/codecs.ts'
import type {
  Before,
  EndpointModule,
  ErrorProps,
  LayoutModule,
  PageModule,
} from '../../src/router/index.ts'
import { createHandler, type Hooks } from '../../src/server/handler.ts'
import {
  defer,
  error,
  type HttpError,
  notFound,
  redirect,
  sequence,
} from '../../src/server/index.ts'
import { type Plugin, pluginHost, serverLifecycle } from '../../src/server/plugins.ts'
import { c, esc, renderToString, SSRNode } from '../../src/server/runtime.ts'

/** What app code runs in the place under test. */
type Fn = () => unknown

const ANSWERS: Record<string, () => Response | HttpError> = {
  'redirect()': () => redirect('/login'),
  'error()': () => error(403, 'Not yours'),
  'notFound()': () => notFound(),
}

const html = (text: string) => new SSRNode(text) as never

interface Parts {
  layout?: Partial<LayoutModule>
  page?: Partial<PageModule>
  endpoint?: EndpointModule
  errorPage?: Fn
  hooks?: Hooks
  plugins?: Plugin[]
  channel?: ChannelModule
}

interface Seen {
  status: number
  location: string | null
  body: string
}

/** Sends one request to an app with a route at `/x` under one layout, and the parts given. */
async function ask(parts: Parts, init: RequestInit = {}, path = '/x'): Promise<Seen> {
  const page: PageModule = { default: () => html('<p>the page</p>'), ...parts.page }
  const routes = [
    {
      id: '/x',
      pattern: '/x' as const,
      layouts: [
        {
          default: (p: { children?: unknown }) => html(`<main>${esc(p.children)}</main>`),
          ...parts.layout,
        },
      ],
      ...(parts.endpoint ? { endpoint: parts.endpoint } : { page }),
      error: {
        page: {
          default: (p: ErrorProps) =>
            (parts.errorPage?.() ?? html(`<p>error ${p.status}: ${p.message}</p>`)) as never,
        },
        layouts: [],
      },
    },
  ]
  const handler = createHandler({
    manifest: { islands: {}, loader: '' },
    routes,
    parseSearch,
    plugins: pluginHost(parts.plugins, routes),
    hooks: { audit: () => {}, ...parts.hooks },
    ...(parts.channel ? { channels: { room: parts.channel } } : {}),
  })
  const response = await handler(
    new Request(`http://localhost${path}`, { headers: { accept: 'text/html' }, ...init }),
  )
  return {
    status: response.status,
    location: response.headers.get('location'),
    // A stream that opened never ends: its status says enough.
    body: response.headers.get('content-type') === 'text/event-stream' ? '' : await response.text(),
  }
}

const ok = () => new Response('the endpoint')
const post = { method: 'POST', body: new URLSearchParams({ name: 'ada' }) }
const sameSite = { ...post, headers: { accept: 'text/html', origin: 'http://localhost' } }
const fields = { body: s.object({ name: s.string() }) }

/** A Standard Schema whose validation gives what `fn` does. */
const schema = (fn: Fn) => ({
  '~standard': {
    version: 1 as const,
    vendor: 'test',
    validate: async () => ({ value: await fn() }),
  },
})

/** A page that waits for a value its loader deferred: what `fn` gives. */
const waiting = (fn: Fn, shown: Partial<AwaitProps<unknown>> = {}): Partial<PageModule> => ({
  loader: () => ({ stats: defer(Promise.resolve().then(fn)) }),
  default: (p) =>
    Await({
      value: (p.data as { stats: Promise<unknown> }).stats,
      children: () => html('<p>the page</p>'),
      ...shown,
    }),
})

/** Each place that takes a value back from the app, with a function of the app in it. */
const PLACES: Record<string, (fn: Fn) => Promise<Seen>> = {
  'a page loader': (fn) => ask({ page: { loader: fn } }),
  'a layout loader': (fn) => ask({ layout: { loader: fn } }),
  'a layout loader, as JSON': (fn) => ask({ layout: { loader: fn } }, { headers: {} }),
  'a deferred value': (fn) => ask({ page: waiting(fn) }),
  'a page guard': (fn) => ask({ page: { guard: fn } }),
  'a layout guard': (fn) => ask({ layout: { guard: fn } }),
  'an endpoint guard': (fn) => ask({ endpoint: { guard: fn, GET: ok } }),
  'a layout guard over an endpoint': (fn) =>
    ask({ layout: { guard: fn }, endpoint: { GET: ok } }, { headers: {} }),
  '`before` of the app': (fn) => ask({ hooks: { before: [fn as Before] } }),
  '`before` of a layout': (fn) => ask({ layout: { before: [fn as Before] } }),
  '`before` of a page': (fn) => ask({ page: { before: [fn as Before] } }),
  '`before` of an endpoint': (fn) => ask({ endpoint: { before: [fn as Before], GET: ok } }),
  '`before` of a method': (fn) => ask({ endpoint: { GET: route({ before: [fn as Before] }, ok) } }),
  '`before` in a sequence': (fn) =>
    ask({ hooks: { before: [sequence(() => ({ locals: { a: 1 } }), fn as Before)] } }),
  'an action': (fn) => ask({ page: { action: fn } }, sameSite),
  'an action made with route()': (fn) =>
    ask({ page: { action: route(fields, async () => fn() as Response) } }, sameSite),
  'an action made with implement()': (fn) =>
    ask(
      {
        page: {
          action: implement(contract({ method: 'POST', path: '/x', ...fields }), async () => fn()),
        },
      },
      sameSite,
    ),
  '`before` of an action': (fn) =>
    ask({ page: { action: route({ ...fields, before: [fn as Before] }, ok) } }, sameSite),
  'an endpoint': (fn) => ask({ endpoint: { GET: fn as never } }),
  'an endpoint made with route()': (fn) =>
    ask({ endpoint: { GET: route({}, async () => fn() as Response) } }),
  'an endpoint, with codecs': (fn) =>
    ask({ hooks: { codecs: [] }, endpoint: { GET: fn as never } }),
  'an endpoint made with route(), with codecs': (fn) =>
    ask({ hooks: { codecs: [] }, endpoint: { GET: route({}, async () => fn() as Response) } }),
  '`after` of the app': (fn) => ask({ hooks: { after: [fn as never] } }),
  '`after` of a method': (fn) => ask({ endpoint: { GET: route({ after: [fn as never] }, ok) } }),
  '`handle`': (fn) => ask({ hooks: { handle: fn as never } }),
  '`derive` of a plugin': (fn) => ask({ plugins: [{ name: 'own', derive: fn as never }] }),
  '`before` of a plugin': (fn) => ask({ plugins: [{ name: 'own', before: fn as never }] }),
  '`after` of a plugin': (fn) => ask({ plugins: [{ name: 'own', after: fn as never }] }),
  'a `search` schema': (fn) => ask({ page: { search: schema(fn) } }),
  'a body schema': (fn) =>
    ask({ endpoint: { POST: route({ body: schema(fn) }, ok) } }, { ...post, headers: {} }),
  'a `head` function': (fn) => ask({ page: { head: fn as never } }),
  'a `head` function of a layout': (fn) => ask({ layout: { head: fn as never } }),
  'a page component': (fn) => ask({ page: { default: fn as never } }),
  'a layout component': (fn) => ask({ layout: { default: fn as never } }),
  'a component of the page': (fn) =>
    ask({ page: { default: () => html(`<p>the ${esc(c(fn, undefined))}</p>`) } }),
  '`before` of a channel': (fn) =>
    ask({ channel: { before: [fn as Before] } }, EVENTS, '/_fyrqo/ch/room'),
  '`join` of a channel': (fn) => ask({ channel: { join: fn } }, EVENTS, '/_fyrqo/ch/room'),
}
const EVENTS = { headers: { accept: 'text/event-stream' } }

/** Synchronous in the app: a promise would not be a `head` or a layout's HTML. */
const SYNC = new Set(['a `head` function', 'a `head` function of a layout'])

describe('a returned answer counts like a thrown one', () => {
  for (const [place, run] of Object.entries(PLACES))
    for (const [name, make] of Object.entries(ANSWERS))
      test(`${name} in ${place}`, async () => {
        const thrown = await run(() => {
          throw make()
        })
        expect(thrown.status).toBe(make().status)
        expect(thrown.body).not.toContain('the ')
        expect(await run(make)).toEqual(thrown)
        if (!SYNC.has(place)) expect(await run(async () => make())).toEqual(thrown)
      })
})

describe('a refused guard is audited', () => {
  /** What `audit` got for a request whose layout has this guard. */
  const audited = async (fn: Fn) => {
    const events: unknown[] = []
    await ask({
      layout: { guard: fn },
      hooks: { audit: (e) => void events.push([e.event, e.details]), handleError: () => {} },
    })
    return events
  }

  test('with its status, returned or thrown', async () => {
    for (const make of Object.values(ANSWERS)) {
      const denied = [['guard.denied', { route: '/x', status: make().status }]]
      expect(await audited(make)).toEqual(denied)
      expect(
        await audited(() => {
          throw make()
        }),
      ).toEqual(denied)
    }
    expect(await audited(() => false)).toEqual([['guard.denied', { route: '/x', status: 403 }]])
  })

  test('a guard that goes on, or breaks, is not a refusal', async () => {
    expect(await audited(() => undefined)).toEqual([])
    expect(await audited(() => new Error('no connection'))).toEqual([])
  })
})

describe('what counts as an answer', () => {
  test('data that looks like one is data', async () => {
    const row = { name: 'ada', message: 'hello', status: 404 }
    const seen: unknown[] = []
    const page = {
      loader: () => row,
      default: (p: { data: unknown }) => {
        seen.push(p.data)
        return html('<p>the page</p>')
      },
    }
    expect((await ask({ page })).status).toBe(200)
    expect(seen).toEqual([row])
  })

  test('an error a loader caught and returns is data; one a guard, a hook, `derive` or `head` returns is a 500', async () => {
    const failed = new Error('no connection')
    expect(await ask({ page: { loader: () => failed } })).toMatchObject({ status: 200 })
    const log = spyOn(console, 'error').mockImplementation(() => {})
    expect(await ask({ page: { guard: () => failed } })).toMatchObject({ status: 500 })
    expect(await ask({ hooks: { before: [() => failed as never] } })).toMatchObject({ status: 500 })
    expect(await ask({ page: { head: () => failed as never } })).toMatchObject({ status: 500 })
    const derives: Plugin = { name: 'own', derive: () => failed }
    expect(await ask({ plugins: [derives] })).toMatchObject({ status: 500 })
    const refused = await ask({ channel: { join: () => failed } }, EVENTS, '/_fyrqo/ch/room')
    expect(refused).toMatchObject({ status: 500 })
    expect(log.mock.calls.length).toBe(5)
    log.mockRestore()
  })

  test('an error page that returns an answer has failed: the plain page with the first status', async () => {
    const refuse = { loader: () => error(403, 'Not yours') }
    const thrown = await ask({
      page: refuse,
      errorPage: () => {
        throw notFound()
      },
    })
    expect(thrown).toMatchObject({ status: 403 })
    expect(await ask({ page: refuse, errorPage: () => notFound() })).toEqual(thrown)
  })

  test('a component rendered on its own throws the answer it returns', () => {
    const alone = { resolveIsland: () => undefined, islands: [], dev: false }
    expect(() => renderToString(() => c(() => notFound(), undefined), alone)).toThrow('Not found')
  })
})

describe('a deferred value', () => {
  test('that settles to an answer shows `error`, or leaves the fallback of a region already sent', async () => {
    for (const make of Object.values(ANSWERS)) {
      const answer = make()
      const shown = await ask({
        page: waiting(() => answer, { error: (e) => html(`<p>its error: ${e === answer}</p>`) }),
      })
      expect(shown.status).toBe(200)
      expect(shown.body).toContain('<p>its error: true</p>')

      const log = spyOn(console, 'error').mockImplementation(() => {})
      const region = waiting(() => answer)
      const sent = await ask({
        page: {
          ...region,
          default: (p) =>
            Suspense({
              fallback: html('<p>loading</p>'),
              get children() {
                return region.default?.(p)
              },
            }) as never,
        },
      })
      log.mockRestore()
      expect(sent.status).toBe(200)
      expect(sent.body).toContain('<p>loading</p>')
      expect(sent.body).not.toContain('<p>the page</p>')
    }
  })
})

describe('a codec', () => {
  const type = 'application/x-test'
  /** Sends a body in the app's own type to an endpoint that returns what it read, asking for the same type. */
  const through = (codec: Partial<Codec>) =>
    ask(
      {
        hooks: {
          codecs: [{ type, decode: () => ({ name: 'ada' }), encode: () => 'ok', ...codec }],
        },
        endpoint: { POST: route(fields, async (_ctx, { body }) => body as never) },
      },
      { method: 'POST', body: 'x', headers: { 'content-type': type, accept: type } },
    )

  test('that returns an error fails as one that throws it', async () => {
    const failed = (): never => error(403, 'broken') as never
    const throws = (): never => {
      throw failed()
    }
    expect(await through({})).toMatchObject({ status: 200, body: 'ok' })
    expect((await through({ decode: throws })).status).toBe(400)
    expect(await through({ decode: failed })).toEqual(await through({ decode: throws }))
    expect((await through({ encode: throws })).status).toBe(403)
    expect(await through({ encode: failed })).toEqual(await through({ encode: throws }))
  })
})

describe('a message on an open channel', () => {
  /** What the client gets for one frame to a channel whose `run` does what `fn` does. */
  async function sent(frame: object, fn: Fn): Promise<unknown[]> {
    const got: unknown[] = []
    const url = new URL('http://localhost/_fyrqo/ch/room')
    const opened = (await open('room', { run: fn }, {}, url, undefined, new Hub())) as Session
    opened.attach((text) => got.push(JSON.parse(text)))
    await opened.receive(JSON.stringify(frame), 1024)
    return got.slice(1)
  }
  const call = { t: 'rpc', id: 1, m: 'run', d: null }
  const event = { t: 'emit', e: 'run', d: null }

  test('an answer that a call or an event returns fails it as a thrown one does', async () => {
    const log = spyOn(console, 'error').mockImplementation(() => {})
    for (const make of Object.values(ANSWERS))
      for (const frame of [call, event]) {
        const thrown = await sent(frame, () => {
          throw make()
        })
        expect(thrown).toMatchObject([{ t: 'error' }])
        // An event has no result: a response it gives (`(conn, msg) => fetch(…)`) is not looked at.
        const ignored = frame === event && make() instanceof Response
        expect(await sent(frame, make)).toEqual(ignored ? [] : thrown)
      }
    log.mockRestore()
    expect(await sent(call, () => ({ status: 404, message: 'data' }))).toMatchObject([{ t: 'rpc' }])
  })
})

describe('work after the answer', () => {
  test('an error it returns is reported, as a thrown one is', async () => {
    const reported: unknown[] = []
    const failed = error(502, 'the mail server')
    const work: Promise<unknown>[] = []
    const handler = createHandler({
      manifest: { islands: {}, loader: '' },
      routes: [
        {
          id: '/x',
          pattern: '/x',
          layouts: [],
          endpoint: {
            GET: (ctx) => {
              ctx.defer(() => failed)
              ctx.defer(async () => new Response('sent'))
              return new Response('ok')
            },
          },
        },
      ],
      hooks: { handleError: (e) => void reported.push([e.where, e.error]) },
    })
    await handler(new Request('http://localhost/x'), {
      waitUntil: (p: Promise<unknown>) => work.push(p),
    })
    await Promise.all(work)
    expect(reported).toEqual([['background', failed]])
  })
})

describe('loaders that run together', () => {
  /** An app whose layout and page have these loaders. */
  const both = (layout: Fn, page: Fn) => ask({ layout: { loader: layout }, page: { loader: page } })
  const wait = (ms: number) => new Promise((done) => setTimeout(done, ms))

  test('a returned answer ends the wait: a slower loader that fails does not replace it', async () => {
    const slow = async () => {
      await wait(5)
      throw new Error('too late')
    }
    const to = { status: 303, location: '/login' }
    expect(await both(async () => redirect('/login'), slow)).toMatchObject(to)
    expect(await both(slow, async () => redirect('/login'))).toMatchObject(to)
    // Nobody waits for the slow one any more, and its failure is still nobody's unhandled rejection.
    expect(await both(slow, () => redirect('/login'))).toMatchObject(to)
    await wait(10)
  })

  test('loaders after one that answered at once do not run', async () => {
    let ran = 0
    const count = () => {
      ran++
    }
    await both(() => redirect('/login'), count)
    expect(ran).toBe(0)
    await both(() => ({}), count)
    expect(ran).toBe(1)
  })
})

describe('an app that starts and stops', () => {
  const start = (hooks: Hooks) =>
    createHandler({
      manifest: { islands: {}, loader: '' },
      routes: [],
      hooks,
      lifecycle: serverLifecycle,
    })

  test('an error that `init` or `onStart` returns stops the start', async () => {
    const failed = () => error(503, 'no database')
    await expect(start({ init: failed }).init?.()).rejects.toThrow('no database')
    await expect(start({ onStart: failed }).start?.()).rejects.toThrow('no database')
  })

  test('an error that `onStop` or `leave` returns is logged, as a thrown one is', async () => {
    const failed = error(502, 'the mail server')
    const log = spyOn(console, 'error').mockImplementation(() => {})
    const app = start({ onStop: () => failed })
    await app.start?.()
    await app.stop?.()
    const hub = new Hub()
    const url = new URL('http://localhost/_fyrqo/ch/room')
    const session = await open('room', { leave: () => failed }, {}, url, undefined, hub)
    await hub.close(session as Session)
    expect(log.mock.calls.map((call) => call[1])).toEqual([failed, failed])
    log.mockRestore()
  })
})

describe('a `Location` that the app wrote itself', () => {
  const to = (location: string) => () => new Response(null, { status: 303, headers: { location } })
  const utf8 = String.fromCharCode(...new TextEncoder().encode('/日本'))

  test('has its characters outside ASCII escaped, from every place', async () => {
    const endpoint: EndpointModule = { GET: to('/café?ü=1#é') }
    expect((await ask({ endpoint })).location).toBe('/caf%C3%A9?%C3%BC=1#%C3%A9')
    expect((await ask({ page: { loader: to('/café') } })).location).toBe('/caf%C3%A9')
    expect((await ask({ hooks: { handle: to('/café') } })).location).toBe('/caf%C3%A9')
    const session = { ...sameSite, headers: { ...sameSite.headers, 'x-fyrqo-nav': '1' } }
    const away = await ask({ page: { action: to('http://other.test/café') } }, session)
    expect(away).toMatchObject({ status: 204, location: 'http://other.test/caf%C3%A9' })
  })

  test('keeps the address of another server, whose bytes are UTF-8 already', async () => {
    expect((await ask({ endpoint: { GET: to(utf8) } })).location).toBe('/%E6%97%A5%E6%9C%AC')
    expect((await ask({ endpoint: { GET: to('/a%20b?q=%C3%A9') } })).location).toBe(
      '/a%20b?q=%C3%A9',
    )
  })
})
