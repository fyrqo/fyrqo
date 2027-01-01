import { expect, test } from 'bun:test'
import { memoryKv } from '#data'
import { type LiveContext, type LivePagesOptions, type LiveTranslator, livePages } from '#i18n'

const page = (body: string) => `<html lang="de"><body>${body}</body></html>`
const html = (body: string, headers: Record<string, string> = {}) =>
  new Response(page(body), { headers: { 'content-type': 'text/html; charset=utf-8', ...headers } })

/** An app with one page, whose work after the answers can be awaited. */
function app(options: Partial<LivePagesOptions> = {}) {
  const kv = memoryKv()
  const asked: string[][] = []
  const errors: unknown[] = []
  let works: Promise<unknown>[] = []
  const translator: LiveTranslator = Object.assign(
    async ({ messages }: Parameters<LiveTranslator>[0]) => {
      asked.push(messages.map((m) => m.id))
      return { translations: messages.map((m) => m.id.toUpperCase()) }
    },
    { tags: true },
  )
  const handle = livePages({ translator, pages: ['/blog/**'], from: 'en', ...options })
  const visit = async (
    answer: Response,
    path = '/de/blog/a',
    id: string | null = '/blog/[slug]',
  ) => {
    const ctx: LiveContext = {
      request: new Request(`https://x.dev${path}`),
      url: new URL(`https://x.dev${path}`),
      locale: 'de',
      route: { id },
      kv,
      platform: undefined,
      defer: (task) => {
        works.push(Promise.resolve(task()).catch((e) => errors.push(e)))
      },
    }
    return handle({ ctx, resolve: async () => answer })
  }
  const rest = async () => {
    await Promise.all(works)
    works = []
  }
  return { kv, asked, errors, visit, rest }
}

test('the first reader gets the original at once, the next one the translation from the store', async () => {
  const { asked, visit, rest } = app()
  const first = await visit(
    html('<p>Hello <b>you</b></p>', { 'cache-control': 'public, s-maxage=60', etag: '"a"' }),
  )
  expect(await first.text()).toContain('<html lang="en"><body><p>Hello <b>you</b></p>')
  expect(first.headers.get('cache-control')).toBe('no-cache')
  await rest()
  for (let i = 0; i < 3; i++) {
    const next = await visit(
      html('<p>Hello <b>you</b></p>', { 'cache-control': 'public, s-maxage=60', etag: '"a"' }),
    )
    expect(await next.text()).toBe(page('<p>HELLO <b>YOU</b></p>'))
    expect(next.headers.get('cache-control')).toBe('public, s-maxage=60')
    expect([next.headers.get('etag'), next.headers.get('x-robots-tag')]).toEqual([null, 'noindex'])
  }
  await rest()
  expect(asked).toEqual([['Hello <0>you</0>']])
})

test('after an edit only the text that changed is translated, and the others show at once', async () => {
  const { asked, visit, rest } = app()
  await visit(html('<h1>Title</h1><p>One</p><p>Two</p>'))
  await rest()
  const edited = await visit(html('<h1>Title</h1><p>One</p><p>Three</p>'))
  expect(await edited.text()).toContain('<h1>TITLE</h1><p>ONE</p><p>Three</p>')
  await rest()
  expect(await (await visit(html('<h1>Title</h1><p>One</p><p>Three</p>'))).text()).toContain(
    '<p>THREE</p>',
  )
  expect(asked).toEqual([['Title', 'One', 'Two'], ['Three']])
})

test('many readers at once start one translation, and a text that stands twice is sent once', async () => {
  const { asked, visit, rest } = app()
  await Promise.all(
    Array.from({ length: 20 }, () => visit(html('<h1>Same</h1><p>Same</p><p>Other</p>'))),
  )
  await rest()
  expect(asked).toEqual([['Same', 'Other']])
})

test('with `wait` the first reader gets the translation, or the original when it takes longer', async () => {
  const { visit } = app({ wait: 1000 })
  expect(await (await visit(html('<p>Hello</p>'))).text()).toContain('HELLO')
  const slow = app({ wait: 5, translator: () => new Promise(() => {}) })
  expect(await (await slow.visit(html('<p>Hello</p>'))).text()).toContain('Hello')
})

test('a translator that fails costs no page, is told of, and is not asked again at once', async () => {
  let calls = 0
  const { errors, visit, rest } = app({
    translator: async () => {
      calls++
      throw new Error('down')
    },
  })
  for (let i = 0; i < 5; i++) {
    expect((await visit(html('<p>Hello</p>'))).status).toBe(200)
    await rest()
  }
  expect([calls, errors.length]).toEqual([1, 1])
  expect(String(errors[0])).toContain('/blog/[slug] was not translated into de')
})

test('a lost tag is placed by the words, and what comes is never HTML', async () => {
  const { visit, rest } = app({
    translator: async ({ messages }) => ({
      translations: messages.map((m) =>
        m.id.includes('link') ? m.id.replace(/<\/?\d+>/g, '').toUpperCase() : '<script>x</script>',
      ),
    }),
  })
  const body = '<p>Read <a href="/x">the link</a> now</p><p>Bad</p>'
  await visit(html(body))
  await rest()
  expect(await (await visit(html(body))).text()).toBe(
    page('<p>READ <a href="/x">THE LINK</a> NOW</p><p>&lt;script&gt;x&lt;/script&gt;</p>'),
  )
})

test('your own words come first and ask nobody', async () => {
  const { asked, visit, rest } = app({ corrections: { de: { Sale: 'Im Angebot' } }, index: true })
  const answer = await visit(html('<b>Sale</b>'))
  expect(await answer.text()).toBe(page('<b>Im Angebot</b>'))
  expect(answer.headers.has('x-robots-tag')).toBe(false)
  await rest()
  expect(asked).toEqual([])
})

test('other routes, other answers and pages without foreign text are left alone', async () => {
  const { asked, visit, rest } = app()
  const json = Response.json({ text: 'Hello' })
  expect(await visit(json)).toBe(json)
  const account = html('<p>Your address</p>')
  expect(await visit(account, '/de/account', '/account')).toBe(account)
  const missing = new Response(page('<p>Gone</p>'), {
    status: 404,
    headers: { 'content-type': 'text/html' },
  })
  expect(await visit(missing)).toBe(missing)
  expect(await visit(html('<p>x</p>'), '/de/nowhere', null)).toBeInstanceOf(Response)
  await rest()
  expect(asked).toEqual([])
})

test('a long page is translated in several requests', async () => {
  const { asked, visit, rest } = app()
  const body = Array.from({ length: 120 }, (_, i) => `<p>Line ${'abc'[i % 3]}${i}</p>`).join('')
  await visit(html(body))
  await rest()
  expect(asked.map((a) => a.length)).toEqual([50, 50, 20])
  expect(await (await visit(html(body))).text()).toBe(
    page(body.replaceAll('Line ', 'LINE ').replace(/ [abc]/g, (c) => c.toUpperCase())),
  )
})

test('a page whose text changes all the time leaves only its last version for good', async () => {
  const ttls = new Map<string, number | undefined>()
  const kv = memoryKv()
  const store = () => ({
    get: kv.get,
    delete: kv.delete,
    set: async (key: string, value: unknown, options?: { ttl?: number }) => {
      ttls.set(key, options?.ttl)
      await kv.set(key, value, options)
    },
  })
  const { visit, rest } = app({ store })
  for (const n of [1, 2, 3]) {
    await visit(html(`<p>Read ${n} times</p>`))
    await rest()
  }
  // Another page of the list has texts of its own, and does not push the first one out.
  await visit(html('<p>Older news</p>'), '/de/blog/a?page=2')
  await rest()
  const records = [...ttls].filter(([key]) => /^live:[0-9a-f]+$/.test(key)).map(([, ttl]) => ttl)
  expect(records).toEqual([604_800, 604_800, undefined, undefined])
})

test('as the hook of a page or a layout it needs no list, and leaves errors and other answers alone', async () => {
  const asked: string[] = []
  const after = livePages({
    translator: async ({ messages }) => {
      asked.push(...messages.map((m) => m.id))
      return { translations: messages.map((m) => m.id.toUpperCase()) }
    },
    from: 'en',
    wait: 1000,
  })
  const kv = memoryKv()
  const url = new URL('https://x.dev/de/blog/a')
  const answer = (response: Response) =>
    after({
      ctx: {
        request: new Request(url),
        url,
        locale: 'de',
        route: { id: '/blog/[slug]' },
        kv,
        platform: undefined,
        defer: () => {},
      },
      response,
    })
  expect(await (await answer(html('<p>Hello</p>'))).text()).toContain('<p>HELLO</p>')
  const missing = new Response(page('<p>Not here</p>'), {
    status: 404,
    headers: { 'content-type': 'text/html' },
  })
  expect(await answer(missing)).toBe(missing)
  const data = Response.json({ text: 'Hello' })
  expect(await answer(data)).toBe(data)
  expect(asked).toEqual(['Hello'])
})
