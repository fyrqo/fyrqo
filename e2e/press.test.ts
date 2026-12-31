/**
 * End-to-end: a press while a page change is animated. During a view transition the browser gives presses to the root
 * element; the link, button or field that is seen has to get them all the same. In an app whose pages are documents,
 * and in one with the client router. (`BROWSER=firefox` or `webkit` with Playwright's own browsers.)
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as browsers from 'playwright-core'
import { build } from '../packages/fyrqo/src/cli/build.ts'
import { loadConfig } from '../packages/fyrqo/src/cli/config.ts'
import { nodeFiles } from '../packages/fyrqo/src/serve/files.ts'
import { serveStatic } from '../packages/fyrqo/src/serve/index.ts'

const root = join(import.meta.dir, '..', 'examples', 'basic')
/** Slow enough that a press on the new page is in the middle of it. */
const SLOW = '::view-transition-group(*),::view-transition-old(*),::view-transition-new(*)'
const name = process.env.BROWSER
let browser: browsers.Browser

beforeAll(async () => {
  browser =
    name === 'firefox' || name === 'webkit'
      ? await browsers[name].launch()
      : await browsers.chromium.launch({
          executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
        })
})
afterAll(() => browser?.close())

describe.each(['document', 'client'] as const)('navigation: %s', (navigation) => {
  const temp = mkdtempSync(join(tmpdir(), 'fyrqo-press-e2e-'))
  let server: ReturnType<typeof Bun.serve> | undefined
  let origin = ''

  beforeAll(async () => {
    const base = await loadConfig(root)
    const app = {
      ...base.app,
      ...(navigation === 'client' && { navigation }),
      head: `<style>${SLOW}{animation-duration:3s}</style>`,
    }
    const result = await build({ ...base, outDir: join(temp, 'dist'), app })
    const { handler } = (await import(result.serverEntry)) as {
      handler: (r: Request) => Promise<Response>
    }
    server = Bun.serve({
      port: 0,
      fetch: async (request) =>
        (await serveStatic(
          request,
          { dir: result.clientDir, headers: result.headers },
          nodeFiles,
        )) ?? handler(request),
    })
    origin = `http://127.0.0.1:${server.port}`
  })
  afterAll(() => {
    server?.stop(true)
    rmSync(temp, { recursive: true, force: true })
  })

  /** A page with an island that has just come, in the middle of its animation, with `html` at its top. */
  async function arriving(html: string): Promise<browsers.Page> {
    const page = await browser.newPage()
    page.setDefaultTimeout(8000)
    await page.addInitScript((html) => {
      const add = (): void => {
        if (location.pathname !== '/counter' || document.querySelector('#box')) return
        const box = document.createElement('div')
        box.id = 'box'
        box.style.cssText = 'position:fixed;inset:0 0 auto;z-index:9;background:#fff;padding:40px'
        box.innerHTML = html
        document.body.append(box)
        const shadow = box.querySelector('#host')?.attachShadow({ mode: 'open' })
        if (shadow) shadow.innerHTML = '<button id="it">Press</button>'
        const seen = (e: Event): void => {
          const at = e.composedPath()[0]
          if (at instanceof Element) document.title += ` ${e.type}:${at.id}`
        }
        for (const type of ['click', 'change'])
          (shadow?.querySelector('#it') ?? box).addEventListener(type, seen)
      }
      addEventListener('DOMContentLoaded', () => {
        add()
        new MutationObserver(add).observe(document.documentElement, {
          childList: true,
          subtree: true,
        })
      })
    }, html)
    await page.goto(`${origin}/about`)
    await page.evaluate(() => {
      const link = document.createElement('a')
      link.href = '/counter'
      link.id = 'go'
      link.textContent = 'Go'
      document.body.prepend(link)
    })
    await page.locator('#go').click()
    await page.waitForURL(`${origin}/counter`)
    await page.locator('#it').waitFor()
    await page.waitForFunction(
      () => 'activeViewTransition' in document && document.activeViewTransition,
    )
    await page.waitForTimeout(300)
    await page.evaluate(() => {
      document.title = ''
    })
    return page
  }

  /** The place where an element is, for the mouse alone. */
  async function middle(page: browsers.Page, id = '#it'): Promise<[number, number]> {
    const box = await page.locator(id).boundingBox()
    if (!box) throw new Error(`${id} is not on the page`)
    return [box.x + box.width / 2, box.y + box.height / 2]
  }

  const focused = (page: browsers.Page): Promise<string | undefined> =>
    page.evaluate(() => document.activeElement?.id)

  test('opens a link', async () => {
    const page = await arriving('<a id="it" href="/about">About</a>')
    await page.mouse.click(...(await middle(page)), { delay: 40 })
    await page.waitForURL(`${origin}/about`)
    await page.close()
  }, 30_000)

  test.each([
    ['a button', '<button id="it">Press</button>', 'click:it', 'it'],
    ['a check box', '<input type="checkbox" id="it">', 'click:it change:it', 'it'],
    ['a text field, which takes the keys', '<input id="it">', 'click:it', 'it'],
    ['a button in a custom element', '<x-host id="host"></x-host>', 'click:it', 'host'],
  ])(
    'reaches %s, once',
    async (_, html, seen, focus) => {
      const page = await arriving(html)
      await page.mouse.click(...(await middle(page)), { delay: 40 })
      await page.waitForFunction(() => document.title)
      expect([(await page.title()).trim(), await focused(page)]).toEqual([seen, focus])
      // The animation is over, and the next press is the browser's own.
      await page.mouse.click(...(await middle(page)))
      expect((await page.title()).trim()).toBe(`${seen} ${seen}`)
      await page.close()
    },
    30_000,
  )

  test('of one thing that ends on another is no click', async () => {
    const page = await arriving('<button id="it">One</button> <button id="other">Two</button>')
    await page.mouse.move(...(await middle(page)))
    await page.mouse.down()
    await page.mouse.move(...(await middle(page, '#other')))
    await page.mouse.up()
    await page.waitForTimeout(200)
    expect(await page.title()).toBe('')
    await page.close()
  }, 30_000)
})
