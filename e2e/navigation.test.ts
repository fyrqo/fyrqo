/**
 * End-to-end: examples/basic built with client navigation and a stricter policy for one path, driven by
 * a real browser. Pages under the same header rules navigate in place; a page under its own policies is
 * reached by a document load in both directions, so the browser enforces the policies it was sent.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Browser, Page, Route } from 'playwright-core'
import { chromium } from 'playwright-core'
import { build } from '../packages/fyrqo/src/cli/build.ts'
import { loadConfig } from '../packages/fyrqo/src/cli/config.ts'
import { bunFiles } from '../packages/fyrqo/src/serve/hosts/bun.ts'
import { serveStatic } from '../packages/fyrqo/src/serve/index.ts'

const root = join(import.meta.dir, '..', 'examples', 'basic')
const temp = mkdtempSync(join(tmpdir(), 'fyrqo-nav-e2e-'))
const STRICT = "default-src 'self'; img-src 'none'"
let server: ReturnType<typeof Bun.serve> | undefined
let browser: Browser
let origin = ''

beforeAll(async () => {
  const base = await loadConfig(root)
  const result = await build({
    ...base,
    outDir: join(temp, 'dist'),
    app: { ...base.app, navigation: 'client' },
    headers: { ...base.headers, '/about': { 'Content-Security-Policy': STRICT } },
  })
  const { handler } = (await import(result.serverEntry)) as {
    handler: (r: Request) => Promise<Response>
  }
  server = Bun.serve({
    port: 0,
    async fetch(request) {
      return (
        (await serveStatic(
          request,
          { dir: result.clientDir, headers: result.headers },
          bunFiles,
        )) ?? handler(request)
      )
    },
  })
  origin = `http://localhost:${server.port}`
  browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
  })
})

afterAll(async () => {
  await browser?.close()
  server?.stop(true)
  rmSync(temp, { recursive: true, force: true })
})

/** Clicks a link to `path` (added to the page) and waits for the page to be there. */
async function follow(page: Page, path: string): Promise<void> {
  await page.evaluate((href) => {
    const a = document.createElement('a')
    a.href = href
    a.id = 'e2e-link'
    a.textContent = href
    document.querySelector('fyrqo-outlet')?.append(a)
  }, path)
  await page.click('#e2e-link')
  await page.waitForURL(`${origin}${path}`)
  // The URL changes before the new page is in: done once the link (not on the next page) is gone.
  await page.waitForSelector('#e2e-link', { state: 'detached' })
  await page.waitForFunction(() => !document.documentElement.dataset.nav)
}

/** A value kept on `window`: it survives client navigation and not a document load. */
const mark = (page: Page) => page.evaluate(() => Reflect.set(window, 'e2eMark', 1))
const marked = (page: Page) => page.evaluate(() => Reflect.get(window, 'e2eMark') === 1)

test('in place under the same rules; a document load across a policy boundary, both ways', async () => {
  const page = await browser.newPage()
  await page.goto(origin)
  await page.waitForFunction(() => document.querySelector('meta[name="fyrqo-nav"]') !== null)
  await page.waitForLoadState('networkidle')
  await mark(page)
  await follow(page, '/counter')
  expect(await marked(page)).toBe(true)
  await follow(page, '/about')
  expect(await marked(page)).toBe(false)
  await mark(page)
  await follow(page, '/counter')
  expect(await marked(page)).toBe(false)
  await page.close()
})

test('the stricter policy is enforced after an in-app visit, as after a direct one', async () => {
  const page = await browser.newPage()
  const blocked = async (): Promise<boolean> =>
    page.evaluate(
      () =>
        new Promise<boolean>((resolve) => {
          document.addEventListener('securitypolicyviolation', () => resolve(true), { once: true })
          const img = new Image()
          img.onload = () => resolve(false)
          img.src = '/favicon.svg'
          setTimeout(() => resolve(false), 2000)
        }),
    )
  await page.goto(`${origin}/about`)
  expect(await blocked()).toBe(true)
  await page.goto(origin)
  await page.waitForLoadState('networkidle')
  expect(await blocked()).toBe(false)
  await follow(page, '/about')
  expect(await blocked()).toBe(true)
  await page.close()
})

test('a script a host adds before the island loader does not start the islands a second time', async () => {
  const page = await browser.newPage()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  // What a CDN does to some pages only (Cloudflare's email decoder): one more script, before the loader.
  await page.route('**/host.js', (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body: 'window.hostRan = (window.hostRan || 0) + 1',
    }),
  )
  await page.route('**/counter?host=1', async (route) => {
    const response = await route.fetch()
    const html = await response.text()
    const at = html.lastIndexOf('<script type="module" async>')
    expect(at).toBeGreaterThan(0)
    await route.fulfill({
      response,
      body: `${html.slice(0, at)}<script src="/host.js"></script>${html.slice(at)}`,
    })
  })
  const count = async (): Promise<string | undefined> =>
    (await page.textContent('.counter output'))?.trim()
  await page.goto(`${origin}/counter`)
  await page.waitForFunction(() => document.querySelector('meta[name="fyrqo-nav"]') !== null)
  await page.waitForLoadState('networkidle')
  await page.click('.counter button:last-of-type')
  await page.waitForFunction(
    () => document.querySelector('.counter output')?.textContent?.trim() === '4',
  )
  await mark(page)
  // Same island, same props: it stays through both navigations. The second page has the host's script.
  await follow(page, '/counter?host=1')
  await page.waitForFunction(() => Reflect.get(window, 'hostRan') === 1)
  await follow(page, '/counter')
  expect(await marked(page)).toBe(true)
  // One island still: a click counts once, from where it was.
  await page.click('.counter button:last-of-type')
  await page.waitForTimeout(300)
  expect(await count()).toBe('5')
  expect(errors).toEqual([])
  await page.close()
})

test('leaving a page with islands for one without and coming back starts the loader once', async () => {
  const page = await browser.newPage()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  // Only the island loader listens for `pointerover` on the document while capturing: count its copies.
  await page.addInitScript(() => {
    const add = document.addEventListener.bind(document)
    document.addEventListener = (
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | AddEventListenerOptions,
    ): void => {
      if (type === 'pointerover' && options === true)
        Reflect.set(window, 'loaders', (Reflect.get(window, 'loaders') ?? 0) + 1)
      add(type, listener, options)
    }
  })
  const loaders = (): Promise<unknown> => page.evaluate(() => Reflect.get(window, 'loaders'))
  const count = async (): Promise<string | undefined> =>
    (await page.textContent('.counter output'))?.trim()
  await page.goto(`${origin}/counter`)
  await page.waitForFunction(() => document.querySelector('meta[name="fyrqo-nav"]') !== null)
  await page.waitForLoadState('networkidle')
  await mark(page)
  expect(await loaders()).toBe(1)
  for (let round = 0; round < 2; round++) {
    // The home page has no island, so no loader script: the page that has one brings it back.
    await follow(page, '/')
    await follow(page, '/counter')
    await page.click('.counter button:last-of-type')
    await page.waitForFunction(
      () => document.querySelector('.counter output')?.textContent?.trim() === '4',
    )
  }
  await page.waitForTimeout(300)
  expect(await count()).toBe('4')
  expect(await marked(page)).toBe(true)
  expect(await loaders()).toBe(1)
  expect(errors).toEqual([])
  await page.close()
})

test('Back to a place in a page is one load of that page after a deploy and while the server fails', async () => {
  const answers: [name: string, answer: (route: Route) => Promise<void>, shown: string][] = [
    [
      'a newer build',
      async (route) => {
        const response = await route.fetch()
        const body = (await response.text()).replaceAll(
          '&quot;build&quot;:&quot;',
          '&quot;build&quot;:&quot;next-',
        )
        await route.fulfill({ response, body })
      },
      'Counter',
    ],
    [
      'a proxy whose server is starting',
      (route) => route.fulfill({ status: 502, contentType: 'text/plain', body: 'Bad gateway' }),
      'Bad gateway',
    ],
    ['no connection', (route) => route.abort('connectionrefused'), 'ERR_CONNECTION_REFUSED'],
  ]
  for (const [name, answer, shown] of answers) {
    const page = await browser.newPage()
    await page.goto(`${origin}/counter#place`)
    await page.waitForLoadState('networkidle')
    await follow(page, '/')
    await mark(page)
    const asked: string[] = []
    await page.route('**/counter', (route) => {
      asked.push(route.request().resourceType())
      return answer(route)
    })
    // The address is already the one of the page to load: with its fragment it would only be scrolled to.
    await page.evaluate(() => history.back())
    await page.waitForFunction((text) => document.body?.textContent?.includes(text), shown)
    await page.waitForTimeout(500)
    // Chrome's own page about a lost connection asks again now and then.
    expect([name, ...new Set(asked)]).toEqual([name, 'fetch', 'document'])
    expect(asked.filter((type) => type === 'fetch')).toHaveLength(1)
    if (name !== 'no connection') expect(page.url()).toBe(`${origin}/counter#place`)
    await page.close()
  }
})

test('a page with client navigation goes into the back/forward cache and comes back from it', async () => {
  // Playwright turns the cache off by default; this browser keeps Chrome's.
  const cached = await chromium.launch({
    executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
    ignoreDefaultArgs: ['--disable-back-forward-cache'],
  })
  try {
    const page = await cached.newPage()
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Page.enable')
    const evicted: unknown[] = []
    cdp.on('Page.backForwardCacheNotUsed', (e) => evicted.push(e.notRestoredExplanations))
    await page.goto(`${origin}/`)
    await page.evaluate(() => {
      window.addEventListener('pageshow', (e) => Reflect.set(window, 'e2eRestored', e.persisted))
      scrollTo(0, 40)
    })
    // Off to another site and back, as Lighthouse checks it: the router must not write history as the page is
    // put away (`pagehide`), which makes Chrome evict it.
    await cdp.send('Page.navigate', { url: 'chrome://terms' })
    await page.waitForURL('chrome://terms/')
    await page.goBack({ waitUntil: 'commit' })
    // Restored: `pageshow` says so. Evicted: the page loads again, without the listener.
    await page.waitForFunction(() => document.readyState === 'complete')
    expect(evicted).toEqual([])
    expect(await page.evaluate(() => Reflect.get(window, 'e2eRestored'))).toBe(true)
  } finally {
    await cached.close()
  }
}, 30_000)
