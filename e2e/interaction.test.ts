/**
 * Interaction speed (RFC 0017): how long the page takes to answer, in Chromium with its CPU slowed four times, as a
 * slow phone would be. Clicks and keys are timed by the browser's Event Timing (from the input to the next paint, as
 * INP is); a client navigation, from the click to the end of the morph. `e2e/fixtures/interaction` is the app.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Browser, Page } from 'playwright-core'
import { chromium } from 'playwright-core'
import { build } from '../packages/fyrqo/src/cli/build.ts'
import { loadConfig } from '../packages/fyrqo/src/cli/config.ts'
import { bunFiles } from '../packages/fyrqo/src/serve/hosts/bun.ts'
import { serveStatic } from '../packages/fyrqo/src/serve/index.ts'

const root = join(import.meta.dir, 'fixtures', 'interaction')
const temp = mkdtempSync(join(tmpdir(), 'fyrqo-interaction-e2e-'))
/** How much slower than this machine the page runs (Chrome DevTools' "4x slowdown", a mid-range phone). */
const CPU_SLOWDOWN = 4
/**
 * The most each may take, in milliseconds, at that slowdown. 200 ms is where INP stops being "good"; a navigation's
 * fetch is local here, so its budget is mostly the morph's.
 */
const BUDGET = { toggle: 200, typing: 100, navigation: 300 }

let server: ReturnType<typeof Bun.serve> | undefined
let browser: Browser
let origin = ''

beforeAll(async () => {
  const result = await build({ ...(await loadConfig(root)), outDir: join(temp, 'dist') })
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
}, 120_000)

afterAll(async () => {
  await browser?.close()
  server?.stop(true)
  rmSync(temp, { recursive: true, force: true })
})

/** A page on the fixture's home, its islands live, the CPU slowed, and every event over 16 ms recorded. */
async function opened(): Promise<Page> {
  const page = await browser.newPage()
  await page.goto(`${origin}/`)
  await page.waitForSelector('#rows[data-ready]')
  await page.waitForSelector('#filter[data-ready]')
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU_SLOWDOWN })
  await page.evaluate(() => {
    const g = globalThis as { events?: { name: string; duration: number }[] }
    g.events = []
    // Event Timing's threshold is newer than TypeScript's DOM types.
    const options: PerformanceObserverInit & { durationThreshold: number } = {
      type: 'event',
      durationThreshold: 16,
    }
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) g.events?.push({ name: e.name, duration: e.duration })
    }).observe(options)
  })
  return page
}

/** The longest event of those named, recorded since the page was opened; 0 when none took 16 ms. */
async function longest(page: Page, names: string[]): Promise<number> {
  // Event Timing reports an event once the frame after it is painted.
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 50))))
  const events = await page.evaluate(
    () => (globalThis as { events?: { name: string; duration: number }[] }).events ?? [],
  )
  return Math.max(0, ...events.filter((e) => names.includes(e.name)).map((e) => e.duration))
}

test(`toggling 1,000 keyed rows answers within ${BUDGET.toggle} ms`, async () => {
  const page = await opened()
  try {
    for (let i = 0; i < 4; i++) await page.click('#toggle')
    await page.waitForSelector('#rows li.open')
    expect(await page.locator('#rows li.open').count()).toBe(1000)
    const ms = await longest(page, ['pointerdown', 'pointerup', 'click'])
    console.log(`toggle 1,000 rows: ${ms} ms at ${CPU_SLOWDOWN}x slowdown`)
    expect(ms).toBeLessThanOrEqual(BUDGET.toggle)
  } finally {
    await page.close()
  }
}, 60_000)

test(`typing into an island's input answers within ${BUDGET.typing} ms a key`, async () => {
  const page = await opened()
  try {
    await page.click('#query')
    await page.keyboard.type('item 4', { delay: 30 })
    expect(await page.locator('#filter li').count()).toBeLessThan(500)
    const ms = await longest(page, ['keydown', 'keypress', 'keyup', 'beforeinput', 'input'])
    console.log(`typing: ${ms} ms a key at ${CPU_SLOWDOWN}x slowdown`)
    expect(ms).toBeLessThanOrEqual(BUDGET.typing)
  } finally {
    await page.close()
  }
}, 60_000)

test(`a client navigation with a morph ends within ${BUDGET.navigation} ms`, async () => {
  const page = await opened()
  try {
    const times: number[] = []
    for (let i = 0; i < 3; i++) {
      for (const [link, there] of [
        ['#to-other', '#other'],
        ['#to-home', '#rows[data-ready]'],
      ] as const) {
        const ended = page.evaluate(
          () =>
            new Promise<number>((resolve) => {
              // From the click itself: Playwright's own way to it is not the page's time.
              let start = 0
              document.addEventListener('click', () => (start = performance.now()), {
                capture: true,
                once: true,
              })
              document.addEventListener(
                'fyrqo:navigate-end',
                () => resolve(performance.now() - start),
                { once: true },
              )
            }),
        )
        await page.click(link)
        times.push(await ended)
        await page.waitForSelector(there)
      }
    }
    // The median: one navigation that waited on the network or a collection is not the morph's doing.
    const ms = [...times].sort((a, b) => a - b)[Math.floor(times.length / 2)] ?? 0
    console.log(
      `navigation: ${ms.toFixed(0)} ms at ${CPU_SLOWDOWN}x slowdown (${times.map((t) => t.toFixed(0)).join(', ')})`,
    )
    expect(ms).toBeLessThanOrEqual(BUDGET.navigation)
  } finally {
    await page.close()
  }
}, 60_000)
