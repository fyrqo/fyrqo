/**
 * Browser extensions (RFC 0047): the example of `docs/guide/extension.md`, built as it is printed and used in a real
 * Chrome (the folder) and a real Firefox (the zip). Without a Firefox that can run it, the test says so; in CI it fails.
 *
 *   SCREENSHOTS=/some/folder bun test ./e2e/extension.test.ts     also keeps pictures of the pages
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { cpSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { linkFyrqo, projects } from '../packages/fyrqo/test/cli/fixtures/app.ts'
import { samples } from '../packages/fyrqo/test/cli/fixtures/guide.ts'
import {
  type Browser,
  chrome,
  firefox,
  type Tab,
  until,
  withoutFirefox,
} from './fixtures/extension/browsers.ts'

const REPO = join(import.meta.dir, '..')
const ID = 'price-notes@example.com'
const SHOP = 'https://shop.example.com/*'
const { create, remove } = projects()
/** A page of the shop. It forbids all scripts and styles, as a careful shop does. */
const shop = Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  fetch: () =>
    new Response('<!doctype html><title>Blue lamp</title><body><h1>Blue lamp</h1>', {
      headers: { 'content-type': 'text/html', 'content-security-policy': "default-src 'none'" },
    }),
})
let built = ''
/** Besides the guide's: a link that an island makes, and `navigate()`. */
const MORE = {
  'src/routes/popup/more/+page.tsx':
    "import { Ways } from '../../../components/Ways.tsx'\nexport default () => <Ways />\n",
  'src/components/Ways.tsx': `import { signal } from 'fyrqo'
import { navigate } from 'fyrqo/navigation'
export function Ways() {
  const open = signal(false)
  return (
    <main>
      <button id="open" type="button" onClick={() => { open.value = true }}>Open</button>
      <button id="go" type="button" onClick={() => navigate('/options')}>Go</button>
      {open.value ? <a href="/options">Made</a> : null}
    </main>
  )
}
`,
}

beforeAll(() => {
  const files = samples(readFileSync(join(REPO, 'docs/guide/extension.md'), 'utf8'))
  const config = files['fyrqo.config.ts'] ?? ''
  expect(config).toContain(SHOP)
  const root = linkFyrqo(
    create({
      ...files,
      ...MORE,
      'fyrqo.config.ts': config.replace(SHOP, 'http://127.0.0.1/*'),
      'src/routes/+page.tsx': 'export default () => <h1>The site</h1>\n',
    }),
  )
  const reader = join(REPO, 'packages/fyrqo/test/cli/fixtures/guide-app/pages/extension')
  cpSync(reader, root, { recursive: true })
  const cli = join(REPO, 'packages/fyrqo/bin/fyrqo.ts')
  const { exitCode, stdout, stderr } = Bun.spawnSync([
    'bun',
    cli,
    'build',
    'extension',
    '--root',
    root,
  ])
  if (exitCode !== 0) throw new Error(`${stdout}${stderr}`)
  built = join(root, 'dist', 'extension', 'extension')
})

afterAll(async () => {
  await shop.stop(true)
  remove()
})

const missing = withoutFirefox()
if (missing && process.env.CI) throw new Error(missing)
if (missing) console.warn(`e2e/extension.test.ts: Firefox is not tested: ${missing}`)

const BROWSERS: { name: string; start: () => Promise<Browser>; run: boolean }[] = [
  { name: 'chrome', start: () => chrome(join(built, 'chrome')), run: true },
  { name: 'firefox', start: () => firefox(join(built, 'firefox.zip'), ID), run: !missing },
]

/** Waits until an expression of the page has this value. */
const shows = (tab: Tab, expression: string, value: string): Promise<true> =>
  until(`${expression} to be ${value}`, async () =>
    (await tab.read(expression)) === value ? true : undefined,
  )

const element = (selector: string): string => `document.querySelector(${JSON.stringify(selector)})`

for (const { name, start, run } of BROWSERS)
  describe.skipIf(!run)(name, () => {
    let browser: Browser
    beforeAll(async () => {
      browser = await start()
    }, 60_000)
    afterAll(() => browser?.close())
    const picture = async (tab: Tab, page: string): Promise<void> => {
      const { SCREENSHOTS } = process.env
      if (SCREENSHOTS) await tab.screenshot(join(SCREENSHOTS, `${name}-${page}.png`))
    }

    test('a content script draws a component on the page of a shop, and the background script answers it', async () => {
      const tab = await browser.open(shop.url.href)
      const button = 'document.querySelector("body > div").shadowRoot.querySelector("button")'
      await until('the button', async () =>
        (await tab.read('document.querySelector("body > div") !== null')) === 'true'
          ? true
          : undefined,
      )
      expect(await tab.read(`getComputedStyle(${button}).position`)).toBe('fixed')
      for (const count of [1, 2]) {
        await tab.click(button)
        await shows(tab, `${button}.textContent`, `Note this price (${count})`)
      }
      await picture(tab, 'shop')
    }, 60_000)

    test('the popup and the options page: islands, a store, links by a click and in a new tab', async () => {
      const tab = await browser.open('popup.html')
      await shows(tab, `${element('.count')}.textContent`, '2 notes')
      expect(await tab.read(`${element('li')}.textContent`)).toBe('Blue lamp')
      await tab.click(element('a'), 'middle')
      await until('a new tab with the options', async () =>
        (await browser.tabs()).some((url) => url.endsWith('/options.html')) ? true : undefined,
      )
      await tab.click(element('a'))
      await shows(tab, 'location.pathname + document.title', '/options.htmlOptions')
      // The island may still be waiting for its code: its own state is what the click has to change.
      await tab.click(element('input'))
      await until('the store to be saved', async () =>
        (await tab.read('JSON.stringify(localStorage)')).includes('true') ? true : undefined,
      )
      await picture(tab, 'options')
      const popup = await browser.open('popup.html')
      await until('the address of the page', async () =>
        (await popup.read('document.body.textContent')).includes(shop.url.href) ? true : undefined,
      )
      await picture(popup, 'popup')
    }, 60_000)

    test('a link that an island makes and navigate() open the file of the page', async () => {
      const made = await browser.open('popup/more.html')
      await made.click(element('#open'))
      await until('the link', async () =>
        (await made.read(`${element('a')} !== null`)) === 'true' ? true : undefined,
      )
      await made.click(element('a'))
      await shows(made, 'location.pathname + document.title', '/options.htmlOptions')
      const gone = await browser.open('popup/more.html')
      await gone.click(element('#go'))
      await shows(gone, 'location.pathname + document.title', '/options.htmlOptions')
    }, 60_000)

    test('nothing was refused or thrown', async () => {
      expect(await browser.errors()).toEqual([])
    })
  })
