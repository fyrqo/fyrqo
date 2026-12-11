/**
 * End-to-end: what a visitor did survives client navigation. `e2e/fixtures/workflow` (records to edit, a
 * workspace with an editor island) is built and served, and a real browser walks through everyday journeys:
 * leave and stay, save a second record, go back and forward, post a form.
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

const root = join(import.meta.dir, 'fixtures', 'workflow')
const temp = mkdtempSync(join(tmpdir(), 'fyrqo-workflow-e2e-'))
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
})

afterAll(async () => {
  await browser?.close()
  server?.stop(true)
  rmSync(temp, { recursive: true, force: true })
})

/** Opens `path` in a new page (800 px high) and waits for the client router to be running. */
async function open(path: string): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } })
  await page.goto(`${origin}${path}`)
  await page.waitForFunction(() => history.state?.fyrqo === 1)
  await page.waitForLoadState('networkidle')
  return page
}

/** Resolves in the page with the name of the next navigation event (`end`, `cancel`, `error`). */
const settled = (page: Page): Promise<string> =>
  page.evaluate(
    () =>
      new Promise<string>((resolve) => {
        for (const name of ['end', 'cancel', 'error'])
          document.addEventListener(`fyrqo:navigate-${name}`, () => resolve(name), { once: true })
      }),
  )

test('a guard that takes its time and says no leaves the draft and its island as they were', async () => {
  const page = await open('/workspaces/1')
  // The `+loading` pages are fetched once the browser is idle: the router can only show one after that.
  await page.waitForFunction(() =>
    performance.getEntriesByType('resource').some((r) => r.name.includes('loading')),
  )
  const mounts = (): Promise<string | undefined> =>
    page.evaluate(() => document.documentElement.dataset.mounts)
  await page.fill('.editor input', 'unsaved invoice')
  await page.waitForFunction(
    () => document.querySelector('.editor output')?.textContent === 'unsaved invoice',
  )
  expect(await mounts()).toBe('1')

  // The answer comes long after `showAfter` (120 ms): progress shows meanwhile, the page stays.
  await page.evaluate(() => {
    document.documentElement.dataset.guard = '650'
  })
  const cancelled = settled(page)
  await page.click('#next')
  await page.waitForTimeout(400)
  expect(
    await page.evaluate(() => [
      document.documentElement.dataset.nav,
      document.querySelector('.skeleton') === null,
      document.querySelector<HTMLInputElement>('.editor input')?.value,
    ]),
  ).toEqual(['loading', true, 'unsaved invoice'])
  expect(await cancelled).toBe('cancel')
  expect(new URL(page.url()).pathname).toBe('/workspaces/1')
  expect(
    await page.evaluate(() => [
      document.querySelector<HTMLInputElement>('.editor input')?.value,
      document.querySelector('.editor output')?.textContent,
      document.querySelector('.skeleton') === null,
      document.documentElement.dataset.nav,
    ]),
  ).toEqual(['unsaved invoice', 'unsaved invoice', true, undefined])
  expect(await mounts()).toBe('1')

  // Once the guard lets the visitor go, a slow page still gets its `+loading` page.
  await page.evaluate(() => {
    delete document.documentElement.dataset.guard
  })
  await page.route('**/workspaces/2', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 700))
    await route.continue()
  })
  const arrived = settled(page)
  await page.click('#next')
  await page.waitForSelector('.skeleton')
  expect(await arrived).toBe('end')
  expect(await page.textContent('h1')).toBe('Workspace 2')
  expect(await page.$('.skeleton')).toBeNull()
  await page.close()
})
