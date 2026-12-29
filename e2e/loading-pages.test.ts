/**
 * End-to-end: the `+loading` pages of an app in two languages, whose pages have a prefix and names of their own in one
 * of them, in a real browser. No island runs in it, so no code of `fyrqo/i18n` reaches the browser. And when such a page
 * shows at all.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { type Browser, chromium } from 'playwright-core'
import { nodeFiles } from '../packages/fyrqo/src/serve/files.ts'
import { serveStatic } from '../packages/fyrqo/src/serve/index.ts'
import { buildApp, linkFyrqo, projects } from '../packages/fyrqo/test/cli/fixtures/app.ts'

const apps = projects()
const servers: ReturnType<typeof Bun.serve>[] = []
let browser: Browser
/** The answer to a slow page, once it is asked for. */
let slow = Promise.withResolvers<void>()
Reflect.set(globalThis, 'e2eSlow', () => slow.promise)

/** The app with these options of `navigation`, and its address. */
async function start(navigation: string): Promise<string> {
  const root = linkFyrqo(
    apps.create({
      'fyrqo.config.ts': `export default {
        navigation: { mode: 'client', viewTransition: false${navigation} },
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
  const server = Bun.serve({
    port: 0,
    fetch: async (request) =>
      (await serveStatic(request, { dir, headers }, nodeFiles)) ?? handler(request),
  })
  servers.push(server)
  return `http://localhost:${server.port}`
}

/** With short times, and as an app has it that says nothing. */
let short: string
let usual: string
beforeAll(async () => {
  short = await start(', showAfter: 50, loadingAfter: 50')
  usual = await start('')
  browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
  })
}, 120_000)

afterAll(async () => {
  await browser?.close()
  for (const server of servers) server.stop(true)
  apps.remove()
})

for (const [lang, from, more, wait, title] of [
  ['en', '/guide/start', '/guide/more', 'One moment', 'More'],
  ['es', '/es/guia/start', '/es/guia/mas', 'Un momento', 'Más'],
] as const)
  test(`while a page loads, its folder's +loading page shows in the reader's language (${lang})`, async () => {
    slow = Promise.withResolvers<void>()
    const page = await browser.newPage({
      baseURL: short,
      locale: lang,
    })
    page.setDefaultTimeout(5000)
    await page.goto(from)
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

for (const [takes, placeholder] of [
  [250, false],
  [900, true],
] as const)
  test(`a page that takes ${takes} ms: ${placeholder ? 'the +loading page shows' : 'the page on screen stays until it is there'}`, async () => {
    slow = Promise.withResolvers<void>()
    const page = await browser.newPage({ baseURL: usual, locale: 'en' })
    page.setDefaultTimeout(5000)
    await page.goto('/guide/start')
    await page.waitForFunction(() =>
      performance.getEntriesByType('resource').some((r) => /loading-\w+\.json/.test(r.name)),
    )
    await page.waitForLoadState('networkidle')
    // All that the visitor sees on the way, each once.
    await page.evaluate(() => {
      const seen = new Set<string>()
      Reflect.set(window, 'seen', seen)
      const look = (): void => {
        const place = document.querySelector('#wait') ? 'placeholder' : 'page'
        seen.add(document.documentElement.dataset.nav ? `${place}, progress` : place)
        requestAnimationFrame(look)
      }
      look()
    })
    await page.click('a')
    setTimeout(() => slow.resolve(), takes)
    await page.waitForFunction(() => document.querySelector('h1')?.textContent === 'More')
    const seen = await page.evaluate(() => [...Reflect.get(window, 'seen')])
    expect(seen).toEqual([
      'page',
      'page, progress',
      ...(placeholder ? ['placeholder, progress'] : []),
    ])
    await page.close()
  })
