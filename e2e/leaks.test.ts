/**
 * Leaks in a real browser (RFC 0017): examples/basic with client navigation, driven back and forth between a page
 * with an island and one without. Once the browser's own history is full (Chrome keeps 50 entries), each navigation
 * must leave the collected heap where it was, and an island taken out of the page must be collected. This found the
 * island loader run again on each visit to a page with islands, each run kept by Chromium for the page's life.
 * happy-dom can't measure this: it keeps about 21 KB of every document it parses.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Browser, CDPSession, Page } from 'playwright-core'
import { chromium } from 'playwright-core'
import { build } from '../packages/fyrqo/src/cli/build.ts'
import { loadConfig } from '../packages/fyrqo/src/cli/config.ts'
import { bunFiles } from '../packages/fyrqo/src/serve/hosts/bun.ts'
import { serveStatic } from '../packages/fyrqo/src/serve/index.ts'

const root = join(import.meta.dir, '..', 'examples', 'basic')
const temp = mkdtempSync(join(tmpdir(), 'fyrqo-leaks-e2e-'))
/**
 * Navigations before the first measurement: the history fills, code compiles, caches settle. That takes about 260:
 * measured in blocks of 140 after the first 120, the heap grew by 923 and 957 bytes per navigation in the first block
 * (two runs), by 274 and 212 in the second, and by 306 at most in the four after it. From 120 on, the test measured
 * the first block, just under its limit, and failed in about one run of six with nothing left behind.
 */
const WARM_UP = 260
const RUNS = 140
/**
 * The most the collected heap may grow per navigation, in bytes. A page's DOM and its island are kilobytes; a
 * navigation that kept either goes well over this, while V8's own caches settle under it.
 */
const MAX_GROWTH = 1024

let server: ReturnType<typeof Bun.serve> | undefined
let browser: Browser
let origin = ''

beforeAll(async () => {
  const base = await loadConfig(root)
  const result = await build({
    ...base,
    outDir: join(temp, 'dist'),
    app: { ...base.app, navigation: 'client' },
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
  await page.waitForSelector('#e2e-link', { state: 'detached' })
  await page.waitForFunction(() => !document.documentElement.dataset.nav)
}

/** The page's heap in use once collected. */
async function heap(cdp: CDPSession): Promise<number> {
  for (let i = 0; i < 3; i++) await cdp.send('HeapProfiler.collectGarbage')
  return (await cdp.send('Runtime.getHeapUsage')).usedSize
}

test('navigations between a page with an island and one without leave nothing behind', async () => {
  const page = await browser.newPage()
  const cdp = await page.context().newCDPSession(page)
  await page.goto(`${origin}/counter`)
  // The island mounts (it waits to be seen: it is on screen), then is watched as it leaves.
  await page.waitForFunction(() => document.querySelector('fyrqo-island button') !== null)
  await page.evaluate(() =>
    Reflect.set(
      window,
      'e2eIsland',
      new WeakRef(document.querySelector('fyrqo-island') as Element),
    ),
  )
  const there = (i: number) => (i % 2 ? '/counter' : '/')
  for (let i = 0; i < WARM_UP; i++) await follow(page, there(i))
  const before = await heap(cdp)
  for (let i = 0; i < RUNS; i++) await follow(page, there(i))
  const after = await heap(cdp)
  // The page is still the app, in place: no document load happened on the way.
  expect(await page.evaluate(() => Reflect.has(window, 'e2eIsland'))).toBe(true)
  expect((after - before) / RUNS).toBeLessThan(MAX_GROWTH)
  // The first island, taken out of the page long ago, is gone, and with it what it held.
  expect(
    await page.evaluate(() => (Reflect.get(window, 'e2eIsland') as WeakRef<Element>).deref()),
  ).toBeUndefined()
  await page.close()
  // 400 navigations take 160 seconds on a quiet laptop.
}, 360_000)
