/**
 * Computeds, effects and `app` stores in real requests: a page, a loader or an endpoint may be the first to use what
 * all of them share, and none may change it for the others or stay behind on it.
 */
import { describe, expect, spyOn, test } from 'bun:test'
import { Await, computed, effect, type JSX, type Signal, signal } from '#core'
import { memoryPubSub } from '#data'
import type { RequestContext, RouteDef } from '#router'
import { createHandler, type Hooks } from '../../src/server/handler.ts'
import { redirect } from '../../src/server/index.ts'
import {
  defineStore,
  linked,
  type StorageDriver,
  type StoreOptions,
  useStore,
} from '../../src/store/index.ts'

let n = 0
const uid = (name: string) => `${name}-computeds-${n++}`
const wait = (ms = 1) => new Promise((r) => setTimeout(r, ms))

/** A page that shows what `render` gives, between `|`. */
const page = (
  pattern: string,
  render: () => JSX.Element,
  loader?: () => Promise<object>,
): RouteDef => ({
  id: pattern,
  pattern,
  layouts: [],
  page: {
    ...(loader ? { loader } : {}),
    default: () => ['|', render(), '|'],
  },
})
const endpoint = (pattern: string, answer: (ctx: RequestContext) => unknown): RouteDef => ({
  id: pattern,
  pattern,
  layouts: [],
  endpoint: { GET: async (ctx) => Response.json((await answer(ctx)) ?? null) },
})

/** An app of `routes`: `at(path)` gives an endpoint's JSON, or what a page shows. */
function app(routes: RouteDef[], hooks: Hooks = {}) {
  const handler = createHandler({ manifest: { islands: {}, loader: '' }, routes, hooks })
  const send = (path: string, visitor = '') =>
    handler(new Request(`http://localhost${path}`, { headers: { 'x-visitor': visitor } }))
  return {
    send,
    at: async (path: string, visitor?: string): Promise<unknown> => {
      const response = await send(path, visitor)
      const text = await response.text()
      return response.headers.get('content-type')?.includes('json')
        ? JSON.parse(text)
        : (/\|(.*?)\|/.exec(text)?.[1] ?? text)
    },
  }
}

/** Shared by every request, and in no page's hand-off. */
const shared: StoreOptions<object> = { scope: 'app', handoff: false }

/** One visitor's store, set by a hook from the request. */
const user = defineStore(uid('user'), () => ({ name: signal('') }))
const visitors: Hooks = {
  handle: ({ ctx, resolve }) => {
    useStore(user).name.value = ctx.request.headers.get('x-visitor') ?? ''
    return resolve(ctx)
  },
}

describe('an `app` store that a page uses first', () => {
  test('lives on: its computeds, effects, storage, sync and subscribers follow every later write', async () => {
    const saved: string[] = []
    const storage: StorageDriver = {
      get: () => undefined,
      set: (key) => {
        saved.push(key)
      },
      remove: () => {},
    }
    const shop = defineStore(
      uid('shop'),
      () => {
        const prices = signal([10])
        const count = computed(() => prices.value.length)
        const total = computed(() => prices.value.reduce((sum, price) => sum + price, 0))
        const log: string[] = []
        effect(() => {
          log.push(`${count.value} for ${total.value}`)
        })
        return { prices, count, total, history: () => log }
      },
      { ...shared, sync: true, persist: { storage } },
    )
    const broker = memoryPubSub()
    const sent: string[] = []
    broker.subscribe(`fyrqo:store:${shop.id}`, (message) => sent.push(message))
    const { at } = app(
      [
        page('/shop', () => {
          const { count, total } = useStore(shop)
          return `${count.value} for ${total.value}`
        }),
        endpoint('/add', () => {
          const store = useStore(shop)
          store.prices.value = [...store.prices.value, 5]
          return [store.count.value, store.total.value]
        }),
      ],
      { drivers: { pubsub: () => broker } },
    )
    expect(await at('/shop')).toBe('1 for 10')
    const store = useStore(shop)
    let heard = 0
    store.$subscribe(() => heard++)
    try {
      expect(await at('/add')).toEqual([2, 15])
      await wait(5)
      expect(await at('/shop')).toBe('2 for 15')
      expect(await at('/add')).toEqual([3, 20])
      await wait(5)
      expect(store.history()).toEqual(['1 for 10', '2 for 15', '3 for 20'])
      expect([saved.length, sent.length, heard]).toEqual([2, 2, 2])
    } finally {
      store.$dispose()
    }
  })

  test('a `linked` of it shows what another request wrote, until its source changes', async () => {
    const board = defineStore(
      uid('board'),
      () => {
        const tabs = signal(['new', 'open'])
        const titles = computed(() => tabs.value.map((tab) => tab.toUpperCase()))
        const active = linked<string[], string>(
          () => titles.value,
          (all, previous) =>
            all.find((title) => title === previous?.value) ?? `${all[0]} (${all.length})`,
        )
        return { tabs, active }
      },
      shared,
    )
    const { at } = app([
      page('/board', () => useStore(board).active.value),
      endpoint('/activate', () => {
        useStore(board).active.value = 'OPEN'
        return useStore(board).active.value
      }),
      endpoint('/tabs', () => {
        const store = useStore(board)
        store.tabs.value = store.tabs.value.length === 2 ? ['mine', 'open', 'done'] : ['done']
        return store.active.value
      }),
    ])
    expect(await at('/board')).toBe('NEW (2)')
    expect(await at('/activate')).toBe('OPEN')
    expect(await at('/board')).toBe('OPEN')
    expect(await at('/tabs')).toBe('OPEN')
    expect(await at('/board')).toBe('OPEN')
    expect(await at('/tabs')).toBe('DONE (1)')
    expect(await at('/board')).toBe('DONE (1)')
    useStore(board).$dispose()
  })
})

describe('a computed of a module or an `app` store', () => {
  test('is worked out once for all endpoints, and once per page, however often it is read', async () => {
    let runs = 0
    const catalog = defineStore(
      uid('catalog'),
      () => ({ items: signal(Array.from({ length: 500 }, (_, id) => ({ id, name: `#${id}` }))) }),
      shared,
    )
    const byId = computed(() => {
      runs++
      return new Map(useStore(catalog).items.value.map((item) => [item.id, item]))
    })
    const names = () => useStore(catalog).items.value.map(({ id }) => byId.value.get(id)?.name)
    const { at } = app([
      endpoint('/items', () => names().length),
      endpoint('/rename', () => {
        useStore(catalog).items.value = [{ id: 0, name: 'zero' }]
      }),
      page('/list', () => names().length),
      page('/first', () => names()[0]),
    ])
    await Promise.all([at('/items'), at('/items'), at('/items')])
    expect(runs).toBe(1)
    expect(await at('/list')).toBe('500')
    expect(runs).toBe(2)
    await at('/rename')
    expect(await at('/items')).toBe(1)
    expect(await at('/items')).toBe(1)
    expect(runs).toBe(3)
    expect(await at('/first')).toBe('zero')
    useStore(catalog).$dispose()
  })

  test('is each visitor’s own when it reads a store of the request, also when requests overlap', async () => {
    const greeting = signal('Hello')
    let runs = 0
    let asked = 0
    const hello = computed(() => {
      runs++
      return `${greeting.value} ${useStore(user).name.value}`
    })
    const title = computed(() => `${hello.value}!`)
    const answer = async (): Promise<string[]> => {
      const before = title.value
      await wait(asked++ % 3)
      return [before, title.value]
    }
    const { at } = app(
      [
        endpoint('/hello', answer),
        page(
          '/page',
          () => title.value,
          async () => ({ greetings: await answer() }),
        ),
        endpoint('/rename', () => {
          useStore(user).name.value = 'Eve'
          return title.value
        }),
      ],
      visitors,
    )
    const names = ['Ann', 'Bob', 'Cid', 'Dee']
    const own = names.map((name) => [`Hello ${name}!`, `Hello ${name}!`])
    expect(await Promise.all(names.map((name) => at('/hello', name)))).toEqual(own)
    // One run per request, the very first one included.
    expect(runs).toBe(names.length)
    expect(await Promise.all(names.map((name) => at('/page', name)))).toEqual(
      names.map((name) => `Hello ${name}!`),
    )
    expect(await at('/rename', 'Bob')).toBe('Hello Eve!')
    expect(await at('/hello', 'Ann')).toEqual(['Hello Ann!', 'Hello Ann!'])
    expect(title.value).toBe('Hello !')
  })
})

test('a page shows what it wrote: in a store of the request, an `app` store and a plain signal', async () => {
  const setup = () => {
    const count = signal(1)
    const double = computed(() => count.value * 2)
    return { count, double, label: computed(() => `<${double.value}>`) }
  }
  const mine = defineStore(uid('mine'), setup)
  const ours = defineStore(uid('ours'), setup, shared)
  const plain = setup()
  const { at } = app([
    page('/write', () =>
      [useStore(mine), useStore(ours), plain]
        .map(({ count, label }) => {
          const before = label.value
          count.value++
          return `${before}${label.value}`
        })
        .join(' '),
    ),
  ])
  const shown = (text: string) => text.replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  expect(await at('/write')).toBe(shown('<2><4> <2><4> <2><4>'))
  expect(await at('/write')).toBe(shown('<2><4> <4><6> <4><6>'))
  expect([useStore(ours).label.value, plain.label.value]).toEqual(['<6>', '<6>'])
  useStore(ours).$dispose()
})

test('an effect runs in the request that made it, whoever writes', async () => {
  const news = signal('none')
  const inbox = defineStore(uid('inbox'), () => {
    const mail = signal<string[]>([])
    effect(() => {
      mail.value = [...mail.value, `${useStore(user).name.value}: ${news.value}`]
    })
    return { mail }
  })
  const { at } = app(
    [
      endpoint('/listen', async () => {
        const { mail } = useStore(inbox)
        while (news.value === 'none') await wait()
        return mail.value
      }),
      endpoint('/tell', () => {
        news.value = 'rain'
      }),
    ],
    visitors,
  )
  const listening = [at('/listen', 'Ann'), at('/listen', 'Bob')]
  await wait(5)
  await at('/tell', 'Eve')
  expect(await Promise.all(listening)).toEqual([
    ['Ann: none', 'Ann: rain'],
    ['Bob: none', 'Bob: rain'],
  ])
})

describe('nothing of a request stays on a signal that lives on', () => {
  /** What a write to `source` has to tell. */
  const told = (source: Signal<number>): number => source.observers.size
  const work = (source: Signal<number>) => {
    const double = computed(() => source.value * 2)
    const own = computed(() => double.value + source.value)
    return () => computed(() => own.value + source.value).value
  }

  test('after an endpoint, a page, and a page that fails', async () => {
    const source = signal(1)
    const read = work(source)
    const { at, send } = app([
      page('/page', read, async () => ({ sum: computed(() => source.value).value })),
      page('/fails', () => {
        read()
        throw new Error('failed')
      }),
      endpoint('/sum', () => computed(() => source.value * 3).value),
    ])
    const errors = spyOn(console, 'error').mockImplementation(() => {})
    for (let i = 0; i < 3; i++) {
      expect(await at('/page')).toBe('4')
      expect(await at('/sum')).toBe(3)
      expect((await send('/fails')).status).toBe(500)
    }
    errors.mockRestore()
    expect(told(source)).toBe(0)
  })

  test('after a page that streams, to its end or until the client leaves', async () => {
    const source = signal(1)
    const read = work(source)
    let late = 0
    const { send } = app([
      page('/stream', () => {
        read()
        return Await({
          value: wait(5),
          fallback: '…',
          children: () => {
            late++
            return `late ${read()}`
          },
        })
      }),
    ])
    expect(await (await send('/stream')).text()).toContain('late 4')
    const reader = (await send('/stream')).body?.getReader()
    await reader?.read()
    await reader?.cancel()
    await wait(20)
    expect(late).toBeGreaterThan(0)
    expect(told(source)).toBe(0)
  })

  /** The server keeps a copy of what `route` answers, and makes it apart from the request. */
  const kept = ({ page, endpoint, ...route }: RouteDef): RouteDef => ({
    ...route,
    ...(page && { page: { ...page, revalidate: 60 } }),
    ...(endpoint && { endpoint: { ...endpoint, revalidate: 60 } }),
  })

  /** A request's store with an effect that follows `source`: what it made of it. */
  const following = (source: Signal<number>) => {
    const def = defineStore(uid('follows'), () => {
      const made = signal(0)
      effect(() => {
        made.value = source.value * 2
      })
      return { made }
    })
    return () => useStore(def).made.value
  }

  test("an effect of a request's store ends with the request", async () => {
    const source = signal(1)
    const read = following(source)
    const { at, send } = app(
      [
        page('/page', read, async () => ({ now: read() })),
        page('/fails', read, async () => {
          read()
          throw new Error('failed')
        }),
        endpoint('/data', read),
        {
          ...endpoint('/moved', read),
          endpoint: {
            GET: () => {
              read()
              return redirect('/data')
            },
          },
        },
        kept(page('/kept', read, async () => ({ now: read() }))),
        kept(
          page('/kept-moved', read, async () => {
            read()
            throw redirect('/page')
          }),
        ),
        kept(
          endpoint('/kept-fails', () => {
            read()
            throw new Error('failed')
          }),
        ),
      ],
      {
        handle: async ({ ctx, resolve }) => {
          const { body, headers, status } = await resolve(ctx)
          return new Response(body, { headers, status })
        },
      },
    )
    const errors = spyOn(console, 'error').mockImplementation(() => {})
    for (let i = 0; i < 3; i++) {
      expect(await at('/page')).toBe('2')
      expect(await at('/data')).toBe(2)
      expect((await send('/moved')).status).toBe(303)
      expect((await send('/fails')).status).toBe(500)
      expect(await at('/kept')).toBe('2')
      expect((await send('/kept-moved')).status).toBe(303)
      expect((await send('/kept-fails')).status).toBe(500)
    }
    errors.mockRestore()
    await wait()
    expect(told(source)).toBe(0)
  })

  test('but not before its page has streamed and its deferred work is done', async () => {
    const source = signal(1)
    const read = following(source)
    const found: number[] = []
    const { send } = app([
      page(
        '/stream',
        () =>
          Await({
            value: wait(5).then(() => source.update((n) => n + 1)),
            fallback: '…',
            children: () => `late ${read()}`,
          }),
        async () => ({ now: read() }),
      ),
      endpoint('/later', (ctx) => {
        read()
        ctx.defer(async () => {
          await wait(5)
          ctx.defer(async () => {
            await wait(5)
            source.value = 10
            found.push(read())
          })
        })
      }),
    ])
    expect(await (await send('/stream')).text()).toContain('late 4')
    await wait()
    expect(told(source)).toBe(0)
    await send('/later')
    expect(told(source)).toBe(1)
    await wait(30)
    expect([found, told(source)]).toEqual([[20], 0])
  })

  test('nor while the app streams a body itself', async () => {
    const source = signal(1)
    const read = following(source)
    const { send } = app([
      {
        ...endpoint('/feed', read),
        endpoint: {
          GET: () => {
            read()
            return new Response(
              new ReadableStream<string>({
                async start(controller) {
                  await wait(5)
                  source.value = 10
                  controller.enqueue(`${read()}`)
                  controller.close()
                },
              }).pipeThrough(new TextEncoderStream()),
              { headers: { 'content-type': 'text/event-stream' } },
            )
          },
        },
      },
    ])
    expect(await (await send('/feed')).text()).toBe('20')
  })
})
