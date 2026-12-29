/**
 * End-to-end: routes with `revalidate` in a server in Duoryn. The JavaScript makes the copies and the program gives out the
 * fresh ones. Each request is asked of the same app on Bun alone too, in the same order, and the answers are the same.
 * Skipped without the compiler (`FYRQO_DUORYN`) and where Duoryn has no program for the system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { type Both, bothServers, got, hasDuoryn } from './fixtures/duoryn-both.ts'

/** What a page and an endpoint say is how often they were made, so a copy is known from a new answer. */
const FILES = {
  'src/made.ts': `const made = new Map<string, number>()
export const times = (name: string): number => {
  made.set(name, (made.get(name) ?? 0) + 1)
  return made.get(name) ?? 0
}`,
  'src/hooks.ts': `import type { RequestContext } from 'fyrqo/server'
const look = (ctx: RequestContext) => {
  ctx.setHeader('x-hook', 'seen')
  if (ctx.request.headers.get('x-new') === 'cookie') ctx.cookies.set('seen', 'yes')
  if (ctx.request.headers.get('x-new') === 'private') ctx.setHeader('cache-control', 'private, max-age=1')
}
export const before = [look]`,
  'src/routes/news/+page.tsx': `import type { PageProps, RequestContext } from 'fyrqo/router'
import { times } from '../../made.ts'
export const revalidate = { after: 600, tags: ['news'] }
export const loader = ({ url }: RequestContext<'/news'>) => {
  const all: Map<string, number> = new Map([[url.search, times('news' + url.search)]])
  return { n: [...all.values()][0] ?? 0, at: url.search }
}
export default ({ data }: PageProps<'/news'>) => <p>news {data.n} at {data.at}: ü €</p>
`,
  'src/routes/list/+page.tsx': `import type { PageProps, RequestContext } from 'fyrqo/router'
import { times } from '../../made.ts'
export const revalidate = { after: 600, query: ['page', 'sort'] }
export const loader = ({ url }: RequestContext<'/list'>) => ({ n: times('list' + url.search), at: url.search })
export default ({ data }: PageProps<'/list'>) => <p>list {data.n} at {data.at}</p>
`,
  'src/routes/post/[slug]/+page.tsx': `import type { PageProps, RequestContext } from 'fyrqo/router'
import { times } from '../../../made.ts'
export const revalidate = 600
export const cache = 'public, max-age=5'
export const loader = ({ params }: RequestContext<'/post/[slug]'>) => ({ n: times(params.slug) })
export default ({ params, data }: PageProps<'/post/[slug]'>) => <p>{params.slug} {data.n}</p>
`,
  'src/routes/first/+page.tsx': `export const prerender = true
export const revalidate = 600
export default () => <p>made by the build</p>
`,
  'src/routes/club/+layout.tsx': `import type { Guard, LayoutProps } from 'fyrqo/router'
import { redirect } from 'fyrqo/server'
export const guard: Guard = (ctx) => {
  if (ctx.cookies.get('member') !== 'yes') redirect('/news')
}
export default ({ children }: LayoutProps) => <main>{children}</main>
`,
  'src/routes/club/+page.tsx': `import { times } from '../../made.ts'
export const revalidate = 600
export const loader = () => ({ n: times('club') })
export default ({ data }: { data: { n: number } }) => <p>club {data.n}</p>
`,
  'src/routes/quick/+server.ts': `import { json } from 'fyrqo/server'
import { times } from '../../made.ts'
export const revalidate = { after: 1, stale: false }
export const GET = () => json({ n: times('quick') })
`,
  'src/routes/feed/+server.ts': `import type { EndpointHandler } from 'fyrqo/router'
import { json, revalidatePath, revalidateTag } from 'fyrqo/server'
import { times } from '../../made.ts'
export const revalidate = { after: 600, tags: ['news', 'feed'] }
export const GET: EndpointHandler = (ctx) => {
  ctx.setHeader('x-made', 'by the handler')
  return json({ n: times('feed'), at: ctx.url.search })
}
export const POST: EndpointHandler = async ({ url }) => {
  const tag = url.searchParams.get('tag')
  if (tag) await revalidateTag(tag)
  const path = url.searchParams.get('path')
  if (path) await revalidatePath(path)
  return json({ dropped: tag ?? path })
}
`,
  'src/routes/own/+server.ts': `import type { EndpointHandler } from 'fyrqo/router'
import { json } from 'fyrqo/server'
import { times } from '../../made.ts'
export const revalidate = 600
export const GET: EndpointHandler = (ctx) => {
  ctx.setHeader('cache-control', 'private')
  return json({ n: times('own') })
}
`,
}

const HOST = { host: 'shop.example' }

/** An answer without the seconds since its copy was made. */
const seen = async (url: string, path: string, init: RequestInit = {}) => {
  const answer = await got(url, path, {
    ...init,
    headers: { ...HOST, ...Object.fromEntries(new Headers(init.headers)) },
  })
  const age = answer.headers.find(([name]) => name === 'age')
  if (age) {
    expect(Number(age[1])).toBeLessThan(60)
    age[1] = 'some'
  }
  return answer
}

const state = (answer: Awaited<ReturnType<typeof got>>): string | undefined =>
  answer.headers.find(([name]) => name === 'x-fyrqo-cache')?.[1]

type Case = readonly [path: string, init?: RequestInit]

/** Copies that the program has once two requests have asked for each. */
const KEPT: readonly Case[] = [
  ['/news'],
  ['/news?a=1&b=%20x'],
  ["/news?q='<b>'"],
  ['/list'],
  ['/list?page=2'],
  ['/list?page=2&sort=new'],
  ['/list?sort=new&page=2&utm=x'],
  ['/list?utm=1'],
  ['/post/one'],
  ['/post/%C3%BC'],
  ['/first'],
  ['/club', { headers: { cookie: 'member=yes' } }],
  ['/feed'],
  ['/feed?x=1'],
]

/** Requests in this order, of which some have to go to the JavaScript. */
const ASKED: readonly Case[] = [
  ['/news', { method: 'HEAD' }],
  ['/news', { headers: { 'accept-encoding': 'br' } }],
  ['/news', { headers: { cookie: 'member=yes' } }],
  ['/news', { headers: { authorization: 'Bearer x' } }],
  ['/news', { headers: { 'x-new': 'cookie' } }],
  ['/news', { headers: { 'x-new': 'private' } }],
  ['/news', { headers: { accept: 'application/json' } }],
  ['/news', { headers: { 'x-fyrqo-nav': '1' } }],
  ['/news', { headers: { host: 'other.example' } }],
  ['/news', { headers: { host: 'SHOP.example' } }],
  ['/news/'],
  ['/news?'],
  ['/news?a!b'],
  ['/news?a!b'],
  [`/news?${'q'.repeat(300)}`],
  [`/news?${'q'.repeat(300)}`],
  ['/n%65ws'],
  ['/list?p%61ge=2'],
  ['/list?page=2&page=3'],
  ['/list?page=2&page=3'],
  ['/list?page'],
  ['/list?page=a+b'],
  ['/list?page=a%20b'],
  ['/list?&page=2&'],
  ['/club'],
  ['/club', { headers: { cookie: 'member=no' } }],
  ['/own'],
  ['/own'],
  ['/feed', { headers: { accept: 'text/html' } }],
  ['/feed', { method: 'DELETE' }],
  ['/first', { headers: { cookie: 'a=b' } }],
]

describe.skipIf(!hasDuoryn)('answers with `revalidate`, in a server in Duoryn', () => {
  let app: ReturnType<typeof bothServers>
  let both: Both
  const same = async (path: string, init?: RequestInit) => {
    const alone = await seen(both.alone, path, init)
    expect(await seen(both.duo, path, init)).toEqual(alone)
    return alone
  }
  beforeAll(async () => {
    app = bothServers('duoryn-kept', FILES)
    both = await app.serve('kept', 'plugins: [etag(), compression(), metrics()]')
  }, 600_000)
  afterAll(() => app?.end())

  test('the program has all of these routes', () => {
    expect(both.log).toMatch(/Duoryn answers .*GET \/news/)
    for (const path of ['/list', '/post/[slug]', '/first', '/club', '/quick', '/feed', '/own'])
      expect(both.log).toContain(`GET ${path}`)
    expect(both.log).toContain('POST /feed: beside answers with `revalidate`')
  })

  test('it gives out what two requests have asked for', async () => {
    for (const [path, init] of KEPT) for (let i = 0; i < 2; i++) await same(path, init)
    const wanted: Awaited<ReturnType<typeof got>>[] = []
    for (const [path, init] of KEPT) wanted.push(await seen(both.alone, path, init))
    await both.withoutJavaScript(async () => {
      for (const [i, [path, init]] of KEPT.entries()) {
        const signal = AbortSignal.timeout(2000)
        const answer = await seen(both.duo, path, { ...init, signal })
        expect(answer).toEqual(wanted[i] ?? answer)
        expect(state(answer)).toBe('HIT')
      }
    })
  })

  test('and answers all others as the JavaScript does', async () => {
    for (const [path, init] of ASKED) await same(path, init)
  })

  test('who has a copy already is told so', async () => {
    const { headers } = await same('/news')
    const tag = headers.find(([name]) => name === 'etag')?.[1] ?? ''
    expect(tag).not.toBe('')
    await both.withoutJavaScript(async () => {
      const init = { headers: { 'if-none-match': tag }, signal: AbortSignal.timeout(2000) }
      const answer = await seen(both.duo, '/news', init)
      expect(answer.status).toBe(304)
    })
    const init = { headers: { 'if-none-match': tag } }
    expect((await same('/news', init)).status).toBe(304)
  })

  for (const drop of ['tag=news', 'path=/news', 'path=/feed', 'tag=none', 'path=/list?page=2'])
    test(`nobody gets a copy that ${drop} has dropped`, async () => {
      const paths = ['/news', '/news?a=1&b=%20x', '/feed', '/list', '/list?page=2']
      for (let i = 0; i < 3; i++) for (const path of paths) await same(path)
      await same(`/feed?${drop}`, { method: 'POST' })
      for (let i = 0; i < 3; i++) for (const path of paths) await same(path)
    })

  test('a copy is given out for as long as it is fresh', async () => {
    const first = await seen(both.duo, '/quick')
    for (let i = 0; i < 3; i++) expect((await seen(both.duo, '/quick')).body).toBe(first.body)
    await Bun.sleep(1100)
    const next = await seen(both.duo, '/quick')
    expect(state(next)).toBe('MISS')
    expect(next.body).not.toBe(first.body)
  })

  test('the counts have them', async () => {
    const hits = async (url: string) => {
      const text = await (await fetch(`${url}/_fyrqo/metrics`)).text()
      return Number(/fyrqo_isr_total\{state="HIT"\} (\d+)/.exec(text)?.[1])
    }
    const before = await hits(both.duo)
    expect(before).toBeGreaterThan(KEPT.length)
    await same('/news')
    expect(await hits(both.duo)).toBe(before + 1)
  })
})

/** Which languages and which form of an address an app has changes the names of its copies. */
const OTHERS = {
  'languages in the address':
    "i18n: { source: 'en', locales: ['en', 'de'], routing: 'prefix-except-source' }",
  'languages without an address': "i18n: { source: 'en', locales: ['en', 'de'], routing: 'none' }",
  'languages in the query': "i18n: { source: 'en', locales: ['en', 'de'], routing: 'query' }",
  'any slash at the end': "app: { trailingSlash: 'ignore' }",
  'a slash at the end': "app: { trailingSlash: 'always' }",
  'behind a proxy': 'server: { trustProxy: 1, forwardedHost: true }',
  'with sessions, limits and a shared policy':
    "plugins: [sessions(), rateLimit({ '/': { limit: 5000, window: 600 } }), logs(), requestId(), cors({ origins: ['https://a.example'] })]",
}

for (const [name, config] of Object.entries(OTHERS))
  describe.skipIf(!hasDuoryn)(`copies with ${name}`, () => {
    let app: ReturnType<typeof bothServers>
    let both: Both
    beforeAll(async () => {
      app = bothServers('duoryn-kept-others', FILES)
      both = await app.serve('others', config, { SESSION_SECRET: 'x'.repeat(40) })
    }, 600_000)
    afterAll(() => app?.end())

    test('are the same as on Bun', async () => {
      expect(both.log).toMatch(/Duoryn answers .*GET \/news/)
      const german = { headers: { 'accept-language': 'de' } }
      const proxied = { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'a.example' }
      const asked: readonly Case[] = [
        ['/news'],
        ['/news/'],
        ['/news', german],
        ['/de/news'],
        ['/de/news/'],
        ['/news?lang=de'],
        ['/news', { headers: { cookie: 'locale=de' } }],
        ['/news', { headers: proxied }],
        ['/news', { headers: { origin: 'https://a.example' } }],
        ['/list?page=2&lang=de'],
        ['/feed'],
        ['/feed', german],
        ['/de/feed'],
      ]
      const known = /^(x-request-id|date|ratelimit)$/
      for (let i = 0; i < 4; i++) {
        for (const [path, init] of asked) {
          const [alone, duo] = [
            await seen(both.alone, path, init),
            await seen(both.duo, path, init),
          ]
          for (const one of [alone, duo]) one.headers = one.headers.filter(([n]) => !known.test(n))
          expect({ path, init, ...duo }).toEqual({ path, init, ...alone })
        }
        if (i === 1)
          for (const url of [both.alone, both.duo])
            await seen(url, '/feed?path=/news', { method: 'POST' })
      }
    })
    test('and some come from the program', () =>
      both.withoutJavaScript(async () => {
        const path = name === 'a slash at the end' ? '/news/' : '/news'
        const answer = await seen(both.duo, path, { signal: AbortSignal.timeout(2000) })
        expect(state(answer)).toBe('HIT')
      }))
  })

describe.skipIf(!hasDuoryn)('copies of several processes', () => {
  let app: ReturnType<typeof bothServers>
  let both: Both
  beforeAll(async () => {
    const own = 'export const times = (name: string): string => name + crypto.randomUUID()'
    const files = Object.entries(FILES).map(([name, text]) => [
      name,
      text
        .replaceAll('n: number', 'n: string')
        .replaceAll('?? 0', "?? ''")
        .replace("'sort'] }", "'sort'], tags: ['lists'] }"),
    ])
    app = bothServers('duoryn-kept-many', { ...Object.fromEntries(files), 'src/made.ts': own })
    both = await app.serve('many', '', { FYRQO_WORKERS: '3' })
  }, 600_000)
  afterAll(() => app?.end())

  /** All that visitors get of these pages now. */
  const all = async (): Promise<Set<string>> => {
    // Each request is a connection, and a system has only some 28,000 ports a minute for them.
    const asked = Array.from({ length: 24 }, (_, i) => (i % 2 ? '/news' : '/feed'))
    return new Set(await Promise.all(asked.map(async (path) => (await seen(both.duo, path)).body)))
  }
  const without = (before: Set<string>, now: Set<string>): void =>
    expect([...now].filter((body) => before.has(body))).toEqual([])

  test('none is given out once `revalidateTag()` has ended', async () => {
    for (let i = 0; i < 12; i++) {
      const before = await all()
      await seen(both.duo, '/feed?tag=news', { method: 'POST' })
      without(before, await all())
    }
  })

  test('also when visitors ask all the time', async () => {
    let over = false
    const busy = (async () => {
      while (!over) {
        await all()
        await Bun.sleep(5)
      }
    })()
    for (let i = 0; i < 12; i++) {
      const before = await all()
      await seen(both.duo, '/feed?tag=news', { method: 'POST' })
      without(before, await all())
    }
    over = true
    await busy
  })

  test('nor one of a process that has crashed', async () => {
    const workers = (): number[] =>
      readdirSync('/proc')
        .map(Number)
        .filter((pid) => {
          try {
            const env = readFileSync(`/proc/${pid}/environ`, 'utf8')
            const line = readFileSync(`/proc/${pid}/cmdline`, 'utf8')
            return env.includes('FYRQO_BEHIND_SOCKET=') && line.includes(both.build)
          } catch {
            return false
          }
        })
    expect(workers()).toHaveLength(3)
    for (let i = 0; i < 6; i++) {
      // Each of these has been drawn by one worker, which alone knows that it is there.
      const lists = Array.from({ length: 12 }, (_, page) => `/list?page=${i}-${page}`)
      const read = async (): Promise<Set<string>> => {
        const bodies = new Set<string>()
        for (const path of lists) bodies.add((await seen(both.duo, path)).body)
        return bodies
      }
      const before = new Set([...(await read()), ...(await read()), ...(await read())])
      const [pid = 0] = workers()
      process.kill(pid, 'SIGKILL')
      // One that this process had taken is lost with it, and its visitor is told so.
      const drop = () => seen(both.duo, '/feed?tag=lists', { method: 'POST' })
      const { status, body } = await drop()
      if (status === 502) expect((await drop()).status).toBe(200)
      else expect({ status, body }).toEqual({ status: 200, body: '{"dropped":"lists"}' })
      without(before, await read())
      for (let wait = 0; wait < 100 && workers().length < 3; wait++) await Bun.sleep(50)
    }
  }, 60_000)
})
