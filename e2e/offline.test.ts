/**
 * An installed app without a network, in a real browser: whose pages open, how much is stored, and what a new version
 * that arrives by half does to the one before. `e2e/fixtures/offline` is the app.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Browser, BrowserContext, Page } from 'playwright-core'
import { chromium } from 'playwright-core'
import { build } from '../packages/fyrqo/src/cli/build.ts'
import { loadConfig, type ResolvedConfig } from '../packages/fyrqo/src/cli/config.ts'
import { bunFiles } from '../packages/fyrqo/src/serve/hosts/bun.ts'
import { serveStatic } from '../packages/fyrqo/src/serve/index.ts'

const root = join(import.meta.dir, 'fixtures', 'offline')
const temp = mkdtempSync(join(tmpdir(), 'fyrqo-offline-e2e-'))
const env = { SESSION_SECRET: 'k'.repeat(32) }
const LIMIT = 60_000

type Answer = (path: string) => Response | undefined
interface Site {
  origin: string
  /** Answers in place of the app, while set. */
  instead: Answer | undefined
  stop(): void
}

let browser: Browser
/** The app as it is, and one that keeps a visitor's own pages. */
let shop: Site
let keeping: Site

/** Builds the app with `offline` as its options, and serves it. */
async function site(name: string, offline: object = {}): Promise<Site> {
  const config: ResolvedConfig = await loadConfig(root)
  const { pwa } = config
  if (!pwa?.offline) throw new Error('the app has no worker')
  const result = await build({
    ...config,
    outDir: join(temp, name),
    pwa: { ...pwa, offline: { ...pwa.offline, ...offline } },
  })
  const { handler } = (await import(result.serverEntry)) as {
    handler: (r: Request, platform: unknown) => Promise<Response>
  }
  const files = { dir: result.clientDir, headers: result.headers }
  const server = Bun.serve({
    port: 0,
    fetch: async (request) =>
      out.instead?.(new URL(request.url).pathname) ??
      (await serveStatic(request, files, bunFiles)) ??
      handler(request, { env }),
  })
  const out: Site = {
    origin: `http://localhost:${server.port}`,
    instead: undefined,
    stop: () => void server.stop(true),
  }
  return out
}

beforeAll(async () => {
  shop = await site('shop')
  keeping = await site('keeping', { keepPersonalPages: true })
  browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
  })
}, 120_000)

afterAll(async () => {
  await browser?.close()
  shop?.stop()
  keeping?.stop()
  rmSync(temp, { recursive: true, force: true })
})

/** Runs `fn` with a visitor whose browser has installed the worker of `at`. */
async function visitor(
  at: Site,
  fn: (page: Page, context: BrowserContext) => Promise<void>,
): Promise<void> {
  const context = await browser.newContext()
  try {
    const page = await context.newPage()
    await page.goto(at.origin)
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
    await page.reload()
    await fn(page, context)
  } finally {
    await context.close()
  }
}

/** Every address the worker holds a copy of. */
const stored = (page: Page): Promise<string[]> =>
  page.evaluate(async () => {
    const all: string[] = []
    for (const name of await caches.keys())
      for (const { url } of await (await caches.open(name)).keys())
        all.push(new URL(url).pathname + new URL(url).search)
    return all
  })

/** Waits for something the worker does behind an answer: it stores and deletes without making the page wait. */
async function until(check: () => Promise<boolean>): Promise<boolean> {
  for (let i = 0; i < 50; i++) {
    if (await check()) return true
    await Bun.sleep(100)
  }
  return false
}
const has = (page: Page, path: string, there = true): Promise<boolean> =>
  until(async () => (await stored(page)).includes(path) === there)

/** What a new tab shows at `path`, and its address. Without a network, nothing of it can come from the server. */
async function shown(context: BrowserContext, at: Site, path: string): Promise<[string, string]> {
  const tab = await context.newPage()
  try {
    await tab.goto(at.origin + path)
    return [(await tab.textContent('h1')) ?? '', new URL(tab.url()).pathname]
  } catch {
    return ['NO ANSWER', path]
  } finally {
    await tab.close()
  }
}

async function signIn(page: Page, at: Site): Promise<void> {
  await page.goto(`${at.origin}/login`)
  await page.fill('input[name=user]', 'Ada')
  await page.click('button')
  await page.waitForSelector('h1:text("Hello Ada")')
}

test(
  'nobody reads the pages of a visitor who has signed out',
  () =>
    visitor(shop, async (page, context) => {
      await signIn(page, shop)
      await page.goto(`${shop.origin}/news`)
      expect(await has(page, '/news')).toBe(true)
      await page.goto(`${shop.origin}/account`)
      expect(await page.textContent('h1')).toBe('Account of Ada')
      await context.setOffline(true)
      // Not even while they are signed in: only the app can say that this is wanted.
      expect(await shown(context, shop, '/account')).toEqual(['You are offline', '/account'])
      await context.setOffline(false)
      await page.goto(`${shop.origin}/logout`)
      await page.click('#document')
      await page.waitForSelector('h1:text("News")')
      await context.setOffline(true)
      expect(await shown(context, shop, '/account')).toEqual(['You are offline', '/account'])
      // Everybody's pages open, the start page without their name.
      expect(await shown(context, shop, '/news')).toEqual(['News', '/news'])
      expect(await shown(context, shop, '/')).toEqual(['Welcome', '/'])
    }),
  LIMIT,
)

for (const button of ['#router', '#document'])
  test(
    `with \`keepPersonalPages\` they open until the visitor signs out (${button})`,
    () =>
      visitor(keeping, async (page, context) => {
        await signIn(page, keeping)
        await page.goto(`${keeping.origin}/account`)
        expect(await has(page, '/account')).toBe(true)
        await context.setOffline(true)
        expect(await shown(context, keeping, '/account')).toEqual(['Account of Ada', '/account'])
        expect(await shown(context, keeping, '/')).toEqual(['Hello Ada', '/'])
        await context.setOffline(false)
        await page.goto(`${keeping.origin}/logout`)
        await page.click(button)
        await page.waitForSelector('h1:text("News")')
        expect(await has(page, '/account', false)).toBe(true)
        await context.setOffline(true)
        expect(await shown(context, keeping, '/account')).toEqual(['You are offline', '/account'])
        expect(await shown(context, keeping, '/')).toEqual(['Welcome', '/'])
      }),
    LIMIT,
  )

test(
  'a link to a page that is not stored keeps its address, and a reload opens it later',
  () =>
    visitor(shop, async (page, context) => {
      await context.setOffline(true)
      await page.click('a[href="/news"]')
      await page.waitForSelector('h1:text("You are offline")')
      expect(new URL(page.url()).pathname).toBe('/news')
      await context.setOffline(false)
      await page.reload()
      expect(await page.textContent('h1')).toBe('News')
    }),
  LIMIT,
)

test(
  'a link that was pointed at without a network opens its page when the network is back',
  () =>
    visitor(shop, async (page, context) => {
      await context.setOffline(true)
      const ahead = page.waitForResponse(`${shop.origin}/news`)
      await page.hover('a[href="/news"]')
      await (await ahead).finished()
      await Bun.sleep(200)
      await context.setOffline(false)
      await page.click('a[href="/news"]')
      await page.waitForSelector('h1:text("News")', { timeout: 5_000 })
    }),
  LIMIT,
)

test(
  'a download is not stored a second time, and only so many pages are',
  () =>
    visitor(shop, async (page) => {
      for (const month of [1, 2, 3]) {
        const saved = page.waitForEvent('download')
        // The visit ends as a download: for the page, it never happened.
        await page.goto(`${shop.origin}/export?month=${month}`).catch(() => {})
        await (await saved).path()
      }
      for (const q of [1, 2, 3, 4, 5, 6, 7]) await page.goto(`${shop.origin}/search?q=${q}`)
      expect(await has(page, '/search?q=7')).toBe(true)
      const kept = await stored(page)
      expect(kept.filter((path) => path.startsWith('/export'))).toEqual([])
      expect(kept.filter((path) => path.startsWith('/search'))).toEqual(
        [3, 4, 5, 6, 7].map((q) => `/search?q=${q}`),
      )
      const usage = await page.evaluate(async () => (await navigator.storage.estimate()).usage)
      expect(usage).toBeLessThan(3_000_000)
    }),
  LIMIT,
)

test(
  'a new version that arrives by half leaves the one before in place',
  () =>
    visitor(shop, async (page, context) => {
      const worker = await (await fetch(`${shop.origin}/sw.js`)).text()
      const names = () => page.evaluate(() => caches.keys())
      const before = await names()
      const own = before.find((name) => !name.includes('.')) ?? ''
      const next = worker.replaceAll(own, `${own}next`)
      expect(next).not.toBe(worker)
      /** The next worker's install: what it ends as. */
      const update = () =>
        page.evaluate(async () => {
          const registration = await navigator.serviceWorker.ready
          const found = new Promise<ServiceWorker | null>((done) => {
            registration.addEventListener('updatefound', () => done(registration.installing), {
              once: true,
            })
          })
          await registration.update().catch(() => {})
          const installing = await found
          return new Promise<string>((done) => {
            const look = () => {
              const state = installing?.state ?? 'none'
              if (state === 'redundant' || state === 'activated') done(state)
            }
            installing?.addEventListener('statechange', look)
            look()
          })
        })
      const js = { headers: { 'content-type': 'text/javascript' } }
      try {
        // The server is still starting; then there is no way to it at all.
        const failures: Answer[] = [
          () => new Response('starting', { status: 502 }),
          () => new Response(null, { status: 302, headers: { location: 'http://localhost:9/' } }),
        ]
        for (const [i, failure] of failures.entries()) {
          shop.instead = (path) =>
            path === '/sw.js' ? new Response(`${next}// ${i}`, js) : failure(path)
          expect(await update()).toBe('redundant')
          expect(await names()).toEqual(before)
          await context.setOffline(true)
          expect(await shown(context, shop, '/')).toEqual(['Welcome', '/'])
          expect(await shown(context, shop, '/never')).toEqual(['You are offline', '/never'])
          await context.setOffline(false)
        }
        shop.instead = (path) => (path === '/sw.js' ? new Response(next, js) : undefined)
        expect(await update()).toBe('activated')
        expect(await until(async () => (await names()).every((name) => /next/.test(name)))).toBe(
          true,
        )
      } finally {
        shop.instead = undefined
      }
      await context.setOffline(true)
      expect(await shown(context, shop, '/')).toEqual(['Welcome', '/'])
    }),
  LIMIT,
)
