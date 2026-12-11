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

/** Clicks `selector` and waits for the navigation it starts to end. */
async function follow(page: Page, selector: string): Promise<void> {
  const done = settled(page)
  await page.click(selector)
  expect(await done).toBe('end')
}

/** A value kept on `window`: it survives client navigation and not a document load. */
const mark = (page: Page) => page.evaluate(() => Reflect.set(window, 'e2eMark', 1))
const marked = (page: Page) => page.evaluate(() => Reflect.get(window, 'e2eMark') === 1)

/** Re-fetches the page in place, as `refresh()` from `fyrqo/navigation` does. */
async function refresh(page: Page): Promise<void> {
  const done = settled(page)
  await page.evaluate(() => {
    const shared: { go?: (href: string, options: object) => unknown } = Reflect.get(
      globalThis,
      Symbol.for('fyrqo.navigation'),
    )
    shared.go?.(location.href, { replace: true, keepScroll: true, type: 'code' })
  })
  expect(await done).toBe('end')
}

/** Edits every field of the record form: none is left at what the server sent. */
async function edit(page: Page): Promise<void> {
  await page.fill('[name=name]', 'Ada draft')
  await page.fill('[name=nick]', 'draft nick')
  await page.fill('[name=notes]', 'draft note')
  await page.fill('[name=memo]', 'draft memo')
  await page.check('[name=subscribed]')
  await page.uncheck('[name=subscribed]')
  await page.uncheck('[name=news]')
  await page.selectOption('[name=plan]', 'team')
  await page.selectOption('[name=tags]', ['c'])
  await page.check('[name=tier][value=max]')
  await page.setInputFiles('[name=proof]', {
    name: 'invoice.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('total 20'),
  })
}

/** Saves the record form and returns what its action was asked to save. */
async function save(page: Page): Promise<unknown> {
  const done = settled(page)
  await page.click('form[method=post] button')
  expect(await done).toBe('end')
  return JSON.parse((await page.textContent('#received')) ?? 'null')
}

const DRAFT = {
  name: 'Ada draft',
  nick: 'draft nick',
  notes: 'draft note',
  memo: 'draft memo',
  subscribed: false,
  news: false,
  plan: 'team',
  tags: ['c'],
  tier: 'max',
  proof: 'invoice.txt',
}

test('saving a second record sends that record, not the edits made to the first', async () => {
  const page = await open('/records/1')
  await mark(page)
  await edit(page)
  await follow(page, '#to-2')
  expect(await page.textContent('h1')).toBe('Record 2')
  expect(await page.inputValue('[name=name]')).toBe('Bea')
  expect(await save(page)).toEqual({
    name: 'Bea',
    nick: '',
    notes: 'Bea',
    memo: '',
    subscribed: true,
    news: true,
    plan: 'pro',
    tags: ['b', 'c'],
    tier: 'plus',
    proof: '',
  })
  expect(new URL(page.url()).pathname).toBe('/records/2')
  expect(await marked(page)).toBe(true)
  await page.close()
})

test('a record whose defaults are those of the one just edited still gets its own', async () => {
  // Records 1 and 3 share every default but the name: only where the form goes tells them apart.
  const page = await open('/records/1')
  await edit(page)
  await follow(page, '#to-3')
  expect(await save(page)).toEqual({
    name: 'Cy',
    nick: '',
    notes: 'Cy',
    memo: '',
    subscribed: false,
    news: true,
    plan: 'free',
    tags: ['a'],
    tier: 'basic',
    proof: '',
  })
  await page.close()
})

test('refreshing the same record keeps the draft; a default the server changed is taken', async () => {
  const page = await open('/records/1')
  await mark(page)
  await edit(page)
  await refresh(page)
  expect(await marked(page)).toBe(true)
  expect(await page.inputValue('[name=name]')).toBe('Ada draft')
  // Someone else renamed the record meanwhile: the name is the server's, every other edit stays.
  await page.route('**/records/1', async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const response = await route.fetch()
    const html = (await response.text()).replace('value="Ada"', 'value="Ada Lovelace"')
    await route.fulfill({ response, body: html })
  })
  await refresh(page)
  expect(await page.inputValue('[name=name]')).toBe('Ada Lovelace')
  await page.unroute('**/records/1')
  expect(await save(page)).toEqual({ ...DRAFT, name: 'Ada Lovelace' })
  await page.close()
})

test('what was typed and chosen in the shared layout stays from page to page', async () => {
  const page = await open('/records/1')
  await page.fill('header [name=q]', 'invoices')
  await page.selectOption('#units', 'imperial')
  await follow(page, '#to-2')
  await follow(page, '#to-3')
  expect(await page.inputValue('header [name=q]')).toBe('invoices')
  expect(await page.inputValue('#units')).toBe('imperial')
  await page.close()
})
