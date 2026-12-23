/** Promises that loaders and actions hand to a page: a failure is shown by the page or told to `handleError`, once. */
import { describe, expect, spyOn, test } from 'bun:test'
import { LOADER_PROMISE_VALUES } from '#config/defaults'
import { Await, ErrorBoundary, Suspense } from '#core'
import type { LayoutModule, PageModule, RequestContext, RouteDef } from '#router'
import { createHandler, defer, notFound, redirect } from '../../src/server/index.ts'
import { c, esc, SSRNode } from '../../src/server/runtime.ts'

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
const fails = async (ms: number, what: unknown = new Error('down')): Promise<string> => {
  await sleep(ms)
  throw what
}
const html = (...parts: unknown[]): never =>
  new SSRNode(parts.map((p) => (typeof p === 'string' ? p : esc(p))).join('')) as unknown as never
/** A component call, with the loose types of compiled code. */
const call = c as (component: unknown, props: object) => never
const show = (value: unknown, error?: (e: unknown) => never): never =>
  call(Await, { value, children: (v: unknown) => html(`<p>${v}</p>`), ...(error ? { error } : {}) })
const region = (children: () => unknown): never =>
  call(Suspense, {
    fallback: html('Loading'),
    get children() {
      return children()
    },
  })

interface Site {
  loader?: (ctx: RequestContext) => unknown
  view?: (props: { data: never; form: never }) => unknown
  layout?: LayoutModule['loader']
  action?: PageModule['action']
  error?: NonNullable<RouteDef['error']>
  renderTimeout?: number
}

/** An app with one page at `/`, and what its `handleError` hears. */
function site({ loader, view, layout, action, error, renderTimeout }: Site) {
  const heard: string[] = []
  const handler = createHandler({
    manifest: { islands: {}, loader: '' },
    ...(renderTimeout ? { options: { renderTimeout } } : {}),
    hooks: {
      handleError: ({ error, where, status }) => {
        heard.push(`${where} ${status} ${error instanceof Error ? error.message : String(error)}`)
      },
    },
    routes: [
      {
        id: '/',
        pattern: '/',
        layouts: layout
          ? [{ loader: layout, default: ({ children }) => html('<main>', children, '</main>') }]
          : [],
        page: {
          ...(loader ? { loader } : {}),
          ...(action ? { action } : {}),
          default: (view ?? (() => html('page'))) as never,
        },
        ...(error ? { error } : {}),
      },
    ],
  })
  const get = async (init: RequestInit = {}): Promise<{ status: number; text: string }> => {
    const r = await handler(
      new Request('http://localhost/', { headers: { accept: 'text/html' }, ...init }),
    )
    return { status: r.status, text: await r.text() }
  }
  return { get, heard, handler }
}

/** The runtime's own log is not what these tests read. */
const quietly = async (run: () => Promise<void>): Promise<void> => {
  const log = spyOn(console, 'error').mockImplementation(() => {})
  try {
    await run()
  } finally {
    log.mockRestore()
  }
}

describe('a promise of a loader that fails', () => {
  test('before the page waits for it: <Await error> and an error boundary show it, nobody else hears', () =>
    quietly(async () => {
      const both = site({
        loader: async () => {
          const early = [defer(fails(1)), defer(fails(1, 'text'))]
          await sleep(10)
          return { early }
        },
        view: ({ data: { early } }: { data: { early: unknown[] } }) =>
          html(
            show(early[0], () => html('Sorry')),
            call(ErrorBoundary, {
              fallback: (e: unknown) => html(`Caught ${e}`),
              get children() {
                return show(early[1])
              },
            }),
          ),
      })
      const { status, text } = await both.get()
      expect([status, text.includes('Sorry'), text.includes('Caught text')]).toEqual([
        200,
        true,
        true,
      ])
      await sleep(5)
      expect(both.heard).toEqual([])
    }))

  test('outside a region it is the page that fails, and it is told once', () =>
    quietly(async () => {
      const page = site({
        loader: () => ({ stats: defer(fails(1)) }),
        view: ({ data }: { data: { stats: unknown } }) => show(data.stats),
      })
      expect((await page.get()).status).toBe(500)
      await sleep(5)
      expect(page.heard).toEqual(['request 500 down'])
    }))

  test('a component that waits for it itself: told once, as the failure of its region', () =>
    quietly(async () => {
      const page = site({
        loader: () => ({ stats: defer(fails(5)) }),
        view: ({ data }: { data: { stats: Promise<string> } }) => {
          const Stats = async (): Promise<never> => html(await data.stats)
          return region(() => call(Stats, {}))
        },
      })
      expect((await page.get()).text).toContain('Loading')
      await sleep(5)
      expect(page.heard).toEqual(['stream 200 down'])
    }))

  test('after its region gave up waiting: told when it fails', () =>
    quietly(async () => {
      const page = site({
        renderTimeout: 10,
        loader: () => ({ stats: defer(fails(40)) }),
        view: ({ data }: { data: { stats: unknown } }) => region(() => show(data.stats)),
      })
      expect((await page.get()).text).toContain('Loading')
      expect(page.heard).toEqual(['stream 200 Timed out waiting for data while rendering'])
      await sleep(50)
      expect(page.heard.slice(1)).toEqual(['stream 200 down'])
    }))

  test('with an answer (`error()`, `redirect()`) that comes too late: told to nobody', () =>
    quietly(async () => {
      const page = site({
        layout: () => {
          throw redirect('/login')
        },
        loader: () => 'never runs',
      })
      expect((await page.get()).status).toBe(303)
      const late = site({
        loader: () => ({ a: defer(fails(1, notFound())), b: defer(fails(1, redirect('/x'))) }),
      })
      expect((await late.get()).status).toBe(200)
      await sleep(5)
      expect([...page.heard, ...late.heard]).toEqual([])
    }))

  test('of a request whose client left: told to nobody', () =>
    quietly(async () => {
      const leaving = new AbortController()
      const page = site({
        loader: ({ request }) => {
          const work = new Promise((_, reject) => {
            request.signal.addEventListener('abort', () => reject(request.signal.reason))
          })
          return { stats: defer(work) }
        },
      })
      await page.get({ signal: leaving.signal })
      leaving.abort()
      await sleep(5)
      expect(page.heard).toEqual([])
    }))

  test('on an error page: its layouts hand out promises of their own', () =>
    quietly(async () => {
      let menu = 0
      const layout = () => ({ menu: defer(fails(1, `menu ${++menu}`)) })
      const page = site({
        loader: async () => {
          await sleep(10)
          throw notFound()
        },
        layout,
        error: {
          page: { default: () => html('Not here') as never },
          layouts: [
            {
              loader: layout,
              default: ({ data, children }) =>
                html(
                  children,
                  show(Reflect.get(Object(data), 'menu'), (e) => html(`No ${e}`)),
                ),
            },
          ],
        },
      })
      const { status, text } = await page.get()
      expect([status, text.includes('Not here'), text.includes('No menu 2')]).toEqual([
        404,
        true,
        true,
      ])
      await sleep(5)
      // The page that was never rendered had asked for it too.
      expect(page.heard).toEqual(['stream 200 menu 1'])
    }))
})

describe('a promise without `defer`', () => {
  const layout = () => sleep(10)
  const heardOf = async (data: () => unknown): Promise<string[]> => {
    const page = site({ loader: data, layout })
    expect((await page.get()).status).toBe(200)
    await sleep(5)
    return page.heard
  }

  test('is listened to in objects and lists, the outer values first', () =>
    quietly(async () => {
      expect(await heardOf(() => ({ a: fails(1, 'a') }))).toEqual(['stream 200 a'])
      expect(await heardOf(() => [fails(1, 'b')])).toEqual(['stream 200 b'])
      expect(
        await heardOf(() => ({ rows: [{ id: 1 }, { cells: [{ price: fails(1, 'c') }] }] })),
      ).toEqual(['stream 200 c'])
      const long = Array.from({ length: 2 * LOADER_PROMISE_VALUES }, () => ({ id: 1 }))
      expect(await heardOf(() => ({ long, last: fails(1, 'd') }))).toEqual(['stream 200 d'])
      const around: Record<string, unknown> = { e: fails(1, 'e') }
      around.self = around
      expect(await heardOf(() => around)).toEqual(['stream 200 e'])
    }))

  test('in what an action returns, while the loaders run', () =>
    quietly(async () => {
      const page = site({
        action: async () => ({ receipt: fails(1, 'receipt') }) as never,
        layout,
        view: ({ form }: { form: { receipt: unknown } }) =>
          show(form.receipt, () => html('No receipt')),
      })
      const { status, text } = await page.get({
        method: 'POST',
        headers: { accept: 'text/html', origin: 'http://localhost' },
      })
      expect([status, text.includes('No receipt'), page.heard]).toEqual([200, true, []])
    }))

  test('nothing else in the data is touched', async () => {
    const touched: string[] = []
    class Row {
      get price() {
        touched.push('price')
        return 1
      }
    }
    // A query builder runs its query when somebody waits for it.
    const query = {
      // biome-ignore lint/suspicious/noThenProperty: that is what a query builder is.
      then: () => {
        touched.push('query')
      },
    }
    expect(await heardOf(() => ({ row: new Row(), query }))).toEqual([])
    expect(touched).toEqual([])
  })
})

test('a loader that throws at once keeps the later ones from starting, and the earlier ones are not alone', () =>
  quietly(async () => {
    const ran: string[] = []
    const guarded = site({
      layout: () => {
        throw redirect('/login')
      },
      loader: () => ran.push('page'),
    })
    expect([(await guarded.get()).status, ran]).toEqual([303, []])
    const page = site({
      layout: () => fails(1),
      loader: () => {
        throw redirect('/login')
      },
    })
    expect((await page.get()).status).toBe(303)
    await sleep(5)
    expect(page.heard).toEqual([])
  }))

test('an async component beside one that throws at once is not alone', () =>
  quietly(async () => {
    const page = site({
      view: () => {
        const Slow = async (): Promise<never> => html(await fails(5))
        const Broken = (): never => {
          throw new Error('broken')
        }
        return html([call(Slow, {}), call(Broken, {})])
      },
    })
    expect((await page.get()).status).toBe(500)
    await sleep(10)
    expect(page.heard).toEqual(['request 500 broken'])
  }))

test('`defer` outside a page has only the log to tell', async () => {
  const log = spyOn(console, 'error').mockImplementation(() => {})
  try {
    const value = defer(fails(1))
    await sleep(5)
    expect(log.mock.calls.flat().map(String).join(' ')).toContain('outside a page: Error: down')
    await expect(value).rejects.toThrow('down')
  } finally {
    log.mockRestore()
  }
})
