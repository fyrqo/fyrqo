/**
 * Saved state in a real browser: a page kept for Back, two tabs, and an undo right after the saved copy arrived.
 * `e2e/fixtures/saved-state` is the app.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Browser, BrowserContext, Page } from 'playwright-core'
import { chromium } from 'playwright-core'
import { build } from '../packages/fyrqo/src/cli/build.ts'
import { loadConfig } from '../packages/fyrqo/src/cli/config.ts'
import { bunFiles } from '../packages/fyrqo/src/serve/hosts/bun.ts'
import { serveStatic } from '../packages/fyrqo/src/serve/index.ts'

const root = join(import.meta.dir, 'fixtures', 'saved-state')
const temp = mkdtempSync(join(tmpdir(), 'fyrqo-saved-state-e2e-'))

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
    // Playwright turns the back/forward cache off.
    ignoreDefaultArgs: ['--disable-back-forward-cache'],
  })
}, 120_000)

afterAll(async () => {
  await browser?.close()
  server?.stop(true)
  rmSync(temp, { recursive: true, force: true })
})

/** Runs `fn` with the tabs of one visitor. */
async function visitor(fn: (context: BrowserContext) => Promise<void>): Promise<void> {
  const context = await browser.newContext()
  try {
    await fn(context)
  } finally {
    await context.close()
  }
}

async function open(context: BrowserContext, path: string): Promise<Page> {
  const page = await context.newPage()
  await page.goto(origin + path)
  await page.waitForSelector('[data-ready]')
  return page
}

test(
  'a correction on the page before keeps what was typed on the next',
  () =>
    visitor(async (context) => {
      const page = await open(context, '/')
      await page.evaluate(() => {
        window.addEventListener('pageshow', (e) => Reflect.set(window, 'kept', e.persisted))
      })
      await page.locator('#name').pressSequentially('Ada')
      await page.click('a')
      await page.waitForSelector('#city')
      await page.waitForSelector('[data-ready]')
      expect(await page.textContent('output')).toBe('Ada / ')
      await page.locator('#city').pressSequentially('Paris')
      // A page that was kept does not load again.
      await page.goBack({ waitUntil: 'commit' })
      await page.waitForSelector('#name')
      // The page as it was left, not loaded again: only then is there something to test.
      expect(await page.evaluate(() => Reflect.get(window, 'kept'))).toBe(true)
      await page.waitForFunction(
        () => document.querySelector('output')?.textContent === 'Ada / Paris',
      )
      await page.fill('#name', 'Ada Lovelace')
      await page.click('a')
      await page.waitForSelector('#city')
      await page.waitForSelector('[data-ready]')
      expect(await page.textContent('output')).toBe('Ada Lovelace / Paris')
      expect(await page.inputValue('#city')).toBe('Paris')
    }),
  60_000,
)

test(
  'quick additions in one tab all arrive, with a second tab open',
  () =>
    visitor(async (context) => {
      const front = await open(context, '/cart')
      const behind = await context.newPage()
      // Chrome runs the timers of a tab in the background once per second. Under test every tab counts as visible.
      await behind.addInitScript(() => {
        const now = window.setTimeout.bind(window)
        Reflect.set(window, 'setTimeout', (fn: () => void, ms = 0) => now(fn, Math.max(ms, 1000)))
      })
      await behind.goto(`${origin}/cart`)
      await behind.waitForSelector('[data-ready]')
      for (let i = 1; i <= 5; i++) {
        await front.click('button')
        expect(await front.textContent('button')).toBe(String(i))
        await front.waitForTimeout(150)
      }
      await front.waitForTimeout(1300)
      expect([await front.textContent('button'), await behind.textContent('button')]).toEqual([
        '5',
        '5',
      ])
      await front.reload()
      await front.waitForFunction(() => document.querySelector('button')?.textContent === '5')
    }),
  60_000,
)

test(
  'there is nothing to undo right after a note was loaded',
  () =>
    visitor(async (context) => {
      const page = await open(context, '/note')
      expect(await page.isEnabled('button')).toBe(false)
      await page.fill('textarea', 'My long note')
      expect(await page.isEnabled('button')).toBe(true)
      // IndexedDB says when it has the note.
      await page.waitForTimeout(300)
      await page.reload()
      await page.waitForFunction(() => document.querySelector('textarea')?.value === 'My long note')
      expect(await page.isEnabled('button')).toBe(false)
      await page.fill('textarea', 'My long note, changed')
      await page.click('button')
      expect(await page.inputValue('textarea')).toBe('My long note')
      expect(await page.isEnabled('button')).toBe(false)
    }),
  60_000,
)
