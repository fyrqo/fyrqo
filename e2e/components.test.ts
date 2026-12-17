/**
 * End-to-end: the control-flow components and `<Image>` in islands that are live, changed afterwards by real
 * clicks and keys in a real browser. One case per finding of the GPT audit of 2026-12-12 (73 to 77), which
 * reproduced each in Chromium, Firefox and WebKit: a label and an action kept the previous account, a row
 * addressed by its position reached another row, Retry could not recover a first failure, a late answer to an
 * older request erased a newer record's draft, and an image kept the previous record's source.
 *
 * `e2e/fixtures/components` has the islands, one per finding, all on `/`.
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

const root = join(import.meta.dir, 'fixtures', 'components')
const temp = mkdtempSync(join(tmpdir(), 'fyrqo-components-e2e-'))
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

/** Opens the page and waits until the island `id` is live (its `onMount` marks it). */
async function open(id: string): Promise<Page> {
  const page = await browser.newPage()
  await page.goto(`${origin}/`)
  await page.waitForSelector(`#${id}[data-ready]`)
  return page
}

test('Show: the label and the action follow the account (finding 73)', async () => {
  const page = await open('show')
  expect(await page.textContent('#show .account')).toBe('Ada')
  await page.click('#show .bea')
  // Before the fix the label stayed Ada, and choosing it chose Ada.
  expect(await page.textContent('#show .account')).toBe('Bea')
  await page.click('#show .account')
  expect(await page.textContent('#show output')).toBe('Bea')
  await page.close()
})

test('keyed For: a moved row acts on itself, and keeps its focus and draft (finding 74)', async () => {
  const page = await open('rows')
  const labels = (): Promise<string[]> =>
    page.$$eval('#rows .pick', (b) => b.map((x) => x.textContent ?? ''))
  expect(await labels()).toEqual(['A0', 'B1'])
  // A click acted on later: asked for on row A, run after A moved to the second place.
  await page.click('#rows li:nth-child(1) .later')
  await page.click('#rows .swap')
  expect(await labels()).toEqual(['B0', 'A1'])
  await page.click('#rows li:nth-child(1) .pick')
  expect(await page.textContent('#rows output')).toBe('b')
  await page.click('#rows .run')
  expect(await page.textContent('#rows output')).toBe('a')

  // A draft in row B, marked so the same element can be recognised. Enter refetches the list; ArrowUp adds a
  // row before it. The focus never leaves the draft.
  const draft = page.locator('#rows input[aria-label="Draft b"]')
  await draft.fill('unsent')
  await draft.evaluate((el) => el.setAttribute('data-mark', 'kept'))
  await draft.press('Enter')
  expect(await labels()).toEqual(['Bea0', 'A1'])
  await draft.press('ArrowUp')
  expect(await labels()).toEqual(['C0', 'Bea1', 'A2'])
  const state = await page.evaluate(() => {
    const el = document.activeElement
    return {
      mark: el?.getAttribute('data-mark'),
      value: el instanceof HTMLInputElement ? el.value : null,
    }
  })
  expect(state).toEqual({ mark: 'kept', value: 'unsent' })

  // Removal: the rows after it move up, and still act on themselves.
  await page.click('#rows .remove')
  expect(await labels()).toEqual(['C0', 'Bea1'])
  await page.click('#rows li:nth-child(2) .pick')
  expect(await page.textContent('#rows output')).toBe('b')
  expect(await page.getAttribute('#rows li:nth-child(2) .draft', 'data-mark')).toBe('kept')
  await page.close()
})

test('ErrorBoundary: Retry recovers a failure of the first render, one attempt per click (finding 75)', async () => {
  const page = await open('retry')
  expect(await page.textContent('#retry .again')).toBe('Retry (attempt 1)')
  await page.click('#retry .again')
  // Before the fix nothing happened: one click, no new attempt, and Retry stayed.
  expect(await page.textContent('#retry .again')).toBe('Retry (attempt 2)')
  await page.click('#retry .again')
  expect(await page.textContent('#retry .ok')).toBe('ready after 3 attempts')
  expect(await page.textContent('#retry output')).toBe('2')
  await page.close()
})

test('Await: a late answer to an older request keeps the newer record and its draft (finding 76)', async () => {
  const page = await open('await')
  await page.click('#await .ask-a')
  await page.click('#await .ask-b')
  expect(await page.textContent('#await .wait')).toBe('Loading the record…')
  await page.click('#await .answer-b')
  await page.waitForSelector('#await h2')
  expect(await page.textContent('#await h2')).toBe('B')
  const renders = await page.getAttribute('#await form', 'data-renders')
  await page.fill('#await .draft', 'Save B')
  await page.locator('#await .draft').evaluate((el) => el.setAttribute('data-mark', 'kept'))

  // Before the fix, A's answer rendered B again: a new, empty input.
  await page.click('#await .answer-a')
  await page.waitForTimeout(100)
  expect(await page.textContent('#await h2')).toBe('B')
  expect(await page.getAttribute('#await form', 'data-renders')).toBe(renders)
  expect(await page.getAttribute('#await .draft', 'data-mark')).toBe('kept')
  expect(await page.inputValue('#await .draft')).toBe('Save B')

  // A late failure of an older request changes nothing either.
  await page.click('#await .ask-a')
  await page.click('#await .ask-b')
  await page.click('#await .answer-b')
  await page.waitForSelector('#await h2')
  await page.fill('#await .draft', 'Save B again')
  await page.click('#await .fail-a')
  await page.waitForTimeout(100)
  expect(await page.$('#await .failed')).toBeNull()
  expect(await page.inputValue('#await .draft')).toBe('Save B again')
  await page.close()
})

test('Image: source and text follow the record on the same element (finding 77)', async () => {
  const page = await open('image')
  const read = (): Promise<string[][]> =>
    page.$$eval('#image img', (imgs) =>
      imgs.map((i) => [
        i.getAttribute('src') ?? '',
        i.getAttribute('alt') ?? '',
        i.getAttribute('width') ?? '',
      ]),
    )
  expect(await read()).toEqual([
    ['/Ada.png', 'Ada', '64'],
    ['/Ada.png', 'Ada', '64'],
  ])
  await page
    .locator('#image img')
    .first()
    .evaluate((el) => el.setAttribute('data-mark', 'kept'))
  await page.click('#image .next')
  // Before the fix the framework's image kept /Ada.png and Ada while the native one moved on.
  expect(await read()).toEqual([
    ['/Bea.png', 'Bea', '96'],
    ['/Bea.png', 'Bea', '96'],
  ])
  await page.click('#image .last')
  expect(await read()).toEqual([
    ['/Cy.png', 'Cy', '96'],
    ['/Cy.png', 'Cy', '96'],
  ])
  expect(await page.getAttribute('#image img:first-of-type', 'data-mark')).toBe('kept')
  await page.close()
})

test('Show upgrades custom elements before binding properties, even on a synchronous update', async () => {
  const page = await open('show')
  await page.evaluate(() => {
    customElements.define(
      'app-stat',
      class extends HTMLElement {
        set value(n: number) {
          this.textContent = String(n)
        }
      },
    )
  })
  await page.click('#show .stats')
  expect(await page.textContent('#show app-stat')).toBe('4')
  await page.close()
})
