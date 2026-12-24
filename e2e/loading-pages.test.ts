/**
 * End-to-end: the `+loading` pages of an app in two languages, whose pages have a prefix and names of their own in one
 * of them, in a real browser. No island runs in it, so no code of `fyrqo/i18n` reaches the browser.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { type Browser, chromium } from 'playwright-core'
import { bunFiles } from '../packages/fyrqo/src/serve/hosts/bun.ts'
import { serveStatic } from '../packages/fyrqo/src/serve/index.ts'
import { buildApp, linkFyrqo, projects } from '../packages/fyrqo/test/cli/fixtures/app.ts'

const apps = projects()
let server: ReturnType<typeof Bun.serve> | undefined
let browser: Browser
/** The answer to a slow page, once it is asked for. */
let slow = Promise.withResolvers<void>()
Reflect.set(globalThis, 'e2eSlow', () => slow.promise)

beforeAll(async () => {
  const root = linkFyrqo(
    apps.create({
      'fyrqo.config.ts': `export default {
        navigation: { mode: 'client', viewTransition: false, showAfter: 50 },
        i18n: { source: 'en', locales: ['en', 'es'], translatePaths: true },
      }`,
      'public/favicon.ico': '',
      'src/routes/guide/+loading.tsx': 'export default () => <p id="wait">One moment</p>',
      'src/routes/guide/start/+page.tsx':
        'export default () => <><h1>Start</h1><a href="/guide/more">More</a></>',
      'src/routes/guide/more/+page.tsx': `export const loader = () => globalThis.e2eSlow()
        export default () => <h1>More</h1>`,
      'src/locales/es.po': `msgid ""
msgstr "Language: es\\n"

msgid "One moment"
msgstr "Un momento"

msgid "Start"
msgstr "Inicio"

msgid "More"
msgstr "Más"

msgctxt "route"
msgid "guide"
msgstr "guia"

msgctxt "route"
msgid "more"
msgstr "mas"
`,
    }),
  )
  const { clientDir: dir, headers, serverEntry } = await buildApp(root)
  const { handler }: { handler: (r: Request) => Promise<Response> } = await import(serverEntry)
  server = Bun.serve({
    port: 0,
    fetch: async (request) =>
      (await serveStatic(request, { dir, headers }, bunFiles)) ?? handler(request),
  })
  browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
  })
}, 120_000)

afterAll(async () => {
  await browser?.close()
  server?.stop(true)
  apps.remove()
})

for (const [lang, start, more, wait, title] of [
  ['en', '/guide/start', '/guide/more', 'One moment', 'More'],
  ['es', '/es/guia/start', '/es/guia/mas', 'Un momento', 'Más'],
] as const)
  test(`while a page loads, its folder's +loading page shows in the reader's language (${lang})`, async () => {
    slow = Promise.withResolvers<void>()
    const page = await browser.newPage({
      baseURL: `http://localhost:${server?.port}`,
      locale: lang,
    })
    page.setDefaultTimeout(5000)
    await page.goto(start)
    // The router fetches the `+loading` pages once the browser is idle.
    await page.waitForFunction(() =>
      performance.getEntriesByType('resource').some((r) => /loading-\w+\.json/.test(r.name)),
    )
    await page.waitForLoadState('networkidle')
    await page.click('a')
    await page.waitForSelector('#wait')
    expect(await page.textContent('#wait')).toBe(wait)
    slow.resolve()
    await page.waitForFunction((text) => document.querySelector('h1')?.textContent === text, title)
    expect([new URL(page.url()).pathname, await page.locator('#wait').count()]).toEqual([more, 0])
    await page.close()
  })
