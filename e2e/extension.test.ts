/**
 * Browser extensions (RFC 0047): the example of `docs/guide/extension.md`, built as it is printed and used in a real
 * Chrome (the folder) and a real Firefox (the zip), and a second one that has each kind of page the option `pages`
 * takes. Without a Firefox that can run it, the test says so; in CI it fails.
 *
 * What a test cannot do as a person does: click the extension's button in the toolbar and choose its sidebar in the
 * menu. The popup opens through `action.openPopup()`. The side panel opens in Chrome through `sidePanel.open()`, in
 * Firefox through the code behind `sidebarAction.open()`, which itself wants a click. The developer tools open through
 * the browser's own command. What they then show is real, and so are the clicks in it. The page in the panel of the
 * developer tools is only read, not clicked.
 *
 *   SCREENSHOTS=/some/folder bun test ./e2e/extension.test.ts     also keeps pictures of the pages
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { cpSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { linkFyrqo, projects } from '../packages/fyrqo/test/cli/fixtures/app.ts'
import { samples } from '../packages/fyrqo/test/cli/fixtures/guide.ts'
import { chrome, firefox, withoutFirefox } from './fixtures/extension/browsers.ts'
import { type Browser, type Tab, until, type View } from './fixtures/extension/view.ts'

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
let everyPage = ''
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

/** The pages of the second extension: the place of each in the browser, and its route. */
const PAGES = {
  popup: '/popup',
  options: '/options',
  sidePanel: '/panel',
  newTab: '/tab',
  devtools: '/tools',
}
const EVERY_ID = 'every-page@example.com'

/** An extension with a page in each place. All have an island and a form that asks the options page. */
function everyPageFiles(): Record<string, string> {
  const files: Record<string, string> = {
    'package.json': '{ "name": "every-page", "version": "1.0.0" }\n',
    'fyrqo.config.ts': `import { extension } from 'fyrqo/extension'
const gecko = { id: '${EVERY_ID}', data_collection_permissions: { required: ['none'] } }
export default {
  adapter: extension({
    pages: ${JSON.stringify(PAGES)},
    firefox: { browser_specific_settings: { gecko } },
  }),
}
`,
    'src/components/Counter.tsx': `import { signal } from 'fyrqo'
export function Counter() {
  const count = signal(0)
  return <button id="count" type="button" onClick={() => { count.value++ }}>Count {count.value}</button>
}
`,
  }
  for (const route of Object.values(PAGES))
    files[`src/routes${route}/+page.tsx`] = `import { Counter } from '../../components/Counter.tsx'
export const head = { title: 'Page ${route}' }
export default () => (
  <main>
    <Counter />
    <form action="/options"><input name="q" value="blue lamp" /><button id="find">Find</button></form>
  </main>
)
`
  return files
}

/** Builds an app with the CLI and gives the folder with the extension. */
function buildExtension(root: string, ...target: string[]): string {
  const cli = join(REPO, 'packages/fyrqo/bin/fyrqo.ts')
  const command = ['bun', cli, 'build', ...target, '--root', root]
  const { exitCode, stdout, stderr } = Bun.spawnSync(command)
  if (exitCode !== 0) throw new Error(`${stdout}${stderr}`)
  return join(root, 'dist', 'extension', ...target)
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
  built = buildExtension(root, 'extension')
  everyPage = buildExtension(linkFyrqo(create(everyPageFiles())))
})

afterAll(async () => {
  await shop.stop(true)
  remove()
})

const missing = withoutFirefox()
if (missing && process.env.CI) throw new Error(missing)
if (missing) console.warn(`e2e/extension.test.ts: Firefox is not tested: ${missing}`)

const BROWSERS: {
  name: 'chrome' | 'firefox'
  start: () => Promise<Browser>
  startEvery: () => Promise<Browser>
  /** Asks the browser for the address of the side panel. */
  sidePanel: string
  run: boolean
}[] = [
  {
    name: 'chrome',
    start: () => chrome(join(built, 'chrome')),
    startEvery: () => chrome(join(everyPage, 'chrome')),
    sidePanel: 'chrome.sidePanel.getOptions({}).then((o) => chrome.runtime.getURL(o.path))',
    run: true,
  },
  {
    name: 'firefox',
    start: () => firefox(join(built, 'firefox.zip'), ID),
    startEvery: () => firefox(join(everyPage, 'firefox.zip'), EVERY_ID, 'tab.html'),
    sidePanel: 'browser.sidebarAction.getPanel({})',
    run: !missing,
  },
]

/** Waits until an expression of the page has this value. */
const shows = (tab: Pick<View, 'read'>, expression: string, value: string): Promise<true> =>
  until(`${expression} to be ${value}`, async () =>
    (await tab.read(expression)) === value ? true : undefined,
  )

const element = (selector: string): string => `document.querySelector(${JSON.stringify(selector)})`

for (const { name, start, startEvery, sidePanel, run } of BROWSERS) {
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
      await until('the store to be saved', async () => {
        const saved = await tab.read('JSON.stringify(localStorage)')
        if (saved.includes('true')) return true
        throw new Error(`${saved}, ${await tab.read(`${element('main')}.innerHTML`)}`)
      })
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

  describe.skipIf(!run)(`${name}, a page in each place`, () => {
    let browser: Browser
    beforeAll(async () => {
      browser = await startEvery()
    }, 60_000)
    afterAll(() => browser?.close())
    /** The page of a route is there and its island answers a click. */
    const works = async (view: View, route: string): Promise<void> => {
      await shows(view, 'document.title', `Page ${route}`)
      await view.click(element('#count'))
      await shows(view, `${element('#count')}.textContent`, 'Count 1')
    }

    test('a new tab shows the page', async () => {
      const tab = await browser.newTab()
      await shows(tab, 'location.pathname', '/tab.html')
      await works(tab, PAGES.newTab)
    }, 60_000)

    test('the side panel: the browser names its file and shows it', async () => {
      const options = await browser.open('options.html')
      expect(await options.read(sidePanel)).toBe(
        await options.read('new URL("/panel.html", location.href).href'),
      )
      await works(await browser.sidePanel('panel.html'), PAGES.sidePanel)
    }, 60_000)

    test('the popup under the button', async () => {
      await works(await browser.popup('popup.html'), PAGES.popup)
    }, 60_000)

    test('the developer tools get a panel with the page', async () => {
      const panel = await browser.devtools('every-page', 'tools.html')
      await shows(panel, 'document.title', `Page ${PAGES.devtools}`)
    }, 60_000)

    test('a GET form opens the file of the page with its query', async () => {
      const tab = await browser.open('popup.html')
      await tab.click(element('#find'))
      await shows(tab, 'location.pathname + location.search', '/options.html?q=blue+lamp')
      await works(tab, PAGES.options)
    }, 60_000)

    test('the browser says nothing against the manifest, and nothing was refused or thrown', async () => {
      expect(await browser.errors()).toEqual([])
    })
  })
}
