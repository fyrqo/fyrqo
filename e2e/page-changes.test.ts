/**
 * End-to-end: what a page change keeps, and what it shows. `fixtures/page-changes` is built with `--runtime rust`: the
 * TS handler of that build and the native binary serve the same pages, and a real browser goes from one to the next on
 * each. Built a second time without client navigation, for what document mode does as well.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { cpSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { type Browser, chromium, type Page, type Route } from 'playwright-core'
import { build } from '../packages/fyrqo/src/cli/build.ts'
import { loadConfig } from '../packages/fyrqo/src/cli/config.ts'
import { buildRust } from '../packages/fyrqo/src/cli/rust.ts'
import { bunFiles } from '../packages/fyrqo/src/serve/hosts/bun.ts'
import { serveStatic } from '../packages/fyrqo/src/serve/index.ts'
import { startLocal } from '../scripts/local-server.ts'

// Inside the repository, so the app resolves `fyrqo` as the fixture does.
const app = join(import.meta.dir, '..', '.fyrqo', 'page-changes-e2e')
const RUNTIMES = ['ts', 'rust'] as const
type Runtime = (typeof RUNTIMES)[number]
type Origins = Record<Runtime, string>
/** With client navigation, and in document mode. */
const origins: Origins = { ts: '', rust: '' }
const documents: Origins = { ts: '', rust: '' }
const stop: (() => unknown)[] = []
let browser: Browser

beforeAll(async () => {
  rmSync(app, { recursive: true, force: true })
  cpSync(join(import.meta.dir, 'fixtures', 'page-changes'), app, { recursive: true })
  const config = await loadConfig(app, 'production', { runtime: 'rust' })
  const { navigation: _, ...withoutNavigation } = config.app
  const inDocuments = { ...config, app: withoutNavigation, outDir: join(app, 'dist-documents') }
  let binary = ''
  for (const [at, own] of [[origins, config] as const, [documents, inDocuments] as const]) {
    const { serverEntry, clientDir: dir, headers } = await build(own)
    // One binary: what tells the two apart is in the options the build writes.
    binary ||= (await buildRust(own, () => {})).binary
    const { handler }: { handler: (r: Request) => Promise<Response> } = await import(serverEntry)
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: async (request) =>
        (await serveStatic(request, { dir, headers }, bunFiles)) ?? handler(request),
    })
    stop.push(() => server.stop(true))
    at.ts = `http://127.0.0.1:${server.port}`
    const { proc, origin } = await startLocal(
      'the Rust server',
      (port) =>
        Bun.spawn([binary, '--port', String(port), '--host', '127.0.0.1'], {
          env: { ...process.env, FYRQO_DIST: own.outDir },
          stdout: 'ignore',
          stderr: 'inherit',
        }),
      '/_fyrqo/health',
    )
    stop.push(() => proc.kill())
    at.rust = origin
  }
  browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
  })
}, 900_000)

afterAll(async () => {
  await browser?.close()
  for (const end of stop) await end()
  rmSync(app, { recursive: true, force: true })
})

/**
 * Opens `path` once the router and the page's islands run. A value on `window` tells a page change from a load.
 * `navigation` are options of the app in place of the built ones: the router reads them from the page.
 */
async function open(runtime: Runtime, path: string, navigation?: object): Promise<Page> {
  const page = await browser.newPage({ baseURL: origins[runtime] })
  page.setDefaultTimeout(5000)
  if (navigation)
    await page.route(
      origins[runtime] + path,
      async (route) => {
        const response = await route.fetch()
        const more = JSON.stringify(navigation).slice(1, -1).replaceAll('"', '&quot;')
        const body = (await response.text()).replace('content="{&quot;', `content="{${more},&quot;`)
        return route.fulfill({ response, body })
      },
      { times: 1 },
    )
  await page.goto(path)
  await page.waitForFunction(() => history.state?.fyrqo === 1)
  await page.waitForLoadState('networkidle')
  await page.evaluate(() => Reflect.set(window, 'e2eMark', 1))
  return page
}

/** Runs `act` and waits until the navigation it starts has ended, in place. */
async function during(page: Page, act: () => Promise<unknown>): Promise<void> {
  await page.evaluate(() => {
    const ended = new Promise<string>((resolve) => {
      for (const name of ['end', 'cancel', 'error'])
        document.addEventListener(`fyrqo:navigate-${name}`, () => resolve(name), { once: true })
    })
    Reflect.set(window, 'e2eEnded', ended)
  })
  await act()
  expect(await page.evaluate(() => Reflect.get(window, 'e2eEnded'))).toBe('end')
  expect(await page.evaluate(() => Reflect.get(window, 'e2eMark'))).toBe(1)
}

/** Follows a link to `path`, as a visitor does. The link stands outside of what the pages have. */
async function follow(page: Page, path: string): Promise<void> {
  await page.evaluate((href) => {
    document.getElementById('e2e-link')?.remove()
    const a = document.createElement('a')
    a.href = href
    a.id = 'e2e-link'
    a.textContent = href
    a.setAttribute('data-fyrqo-keep', '')
    document.body.append(a)
  }, path)
  await during(page, () => page.click('#e2e-link'))
}

/** Opens `path` in code, as `navigate()` does. */
const visit = (page: Page, path: string, options = {}): Promise<void> =>
  during(page, () =>
    page.evaluate(
      ([href, options]) => {
        const shared: { go?: (href: string, options: object) => unknown } = Reflect.get(
          globalThis,
          Symbol.for('fyrqo.navigation'),
        )
        void shared.go?.(href, { ...options, type: 'code' })
      },
      [path, options] as const,
    ),
  )
/** Loads the page's data and HTML again, as `refresh()` does. */
const refresh = (page: Page): Promise<void> =>
  visit(page, page.url(), { replace: true, keepScroll: true })

const text = async (page: Page, selector: string): Promise<string | undefined> =>
  (await page.textContent(selector))?.trim()

const VOTES = 'a[href="/votes"]'
/** How many votes there are, and how often the server made the page that shows them. */
const votes = async (origin: string): Promise<{ votes: number; made: number }> =>
  (await fetch(`${origin}/api/votes`)).json()

/** Points at the link to the votes until the browser has that page ahead, and stops pointing at it. */
async function ahead(page: Page, origin: string): Promise<number> {
  const { made } = await votes(origin)
  await page.hover(VOTES)
  for (let i = 0; (await votes(origin)).made === made; i++) {
    expect(i).toBeLessThan(150)
    await page.waitForTimeout(20)
  }
  await page.mouse.move(300, 500)
  // The page is made: it is on its way to the browser.
  await page.waitForTimeout(100)
  return made + 1
}

for (const runtime of RUNTIMES) {
  test(`${runtime}: a form in a layout that is an island keeps what was typed when it has a mistake`, async () => {
    const page = await open(runtime, '/app/contact')
    await page.click('#menu')
    await page.fill('#find', 'invoice 7')
    await page.fill('[name=message]', 'A long message')
    await page.fill('[name=email]', 'ada.example.org')
    const form = await page.$('form')
    await during(page, () => page.press('[name=email]', 'Enter'))
    expect(await text(page, '[role=alert]')).toBe('Enter an e-mail address')
    expect(await page.inputValue('[name=email]')).toBe('ada.example.org')
    expect(await page.inputValue('[name=message]')).toBe('A long message')
    expect(await page.evaluate(() => document.activeElement?.getAttribute('name'))).toBe('email')
    expect(await page.evaluate((el) => el === document.querySelector('form'), form)).toBe(true)
    expect(await text(page, '#menu')).toBe('Menu open')
    expect(await page.inputValue('#find')).toBe('invoice 7')
    // The island still works, and so does the form.
    await page.click('#menu')
    expect(await text(page, '#menu')).toBe('Menu closed')
    await page.fill('[name=email]', 'ada@example.org')
    await during(page, () => page.click('form button'))
    expect(await text(page, '[role=status]')).toBe('Sent as ada@example.org')
    expect(await page.$('[role=alert]')).toBeNull()
    await page.close()
  })

  test(`${runtime}: a layout that is an island stays from page to page, and shows each page`, async () => {
    const page = await open(runtime, '/app/orders')
    await page.waitForSelector('.rows')
    await page.click('#menu')
    await page.fill('#find', 'invoice 7')
    const shown = async () => [
      await text(page, 'h1'),
      await text(page, 'main .rows'),
      await text(page, '#menu'),
      await page.inputValue('#find'),
    ]
    expect(await shown()).toEqual(['Your orders', 'all orders of Ada', 'Menu open', 'invoice 7'])
    await follow(page, '/app/invoices')
    const invoices = ['Your invoices', 'all invoices of Ada', 'Menu open', 'invoice 7']
    expect(await shown()).toEqual(invoices)
    await follow(page, '/app/orders')
    expect((await shown()).slice(0, 2)).toEqual(['Your orders', 'all orders of Ada'])
    await during(page, () => page.goBack())
    expect(await shown()).toEqual(invoices)
    // A page without the layout, and back: the layout starts again.
    await follow(page, '/')
    expect(await text(page, 'body')).toStartWith('Home')
    await follow(page, '/app/invoices')
    expect(await shown()).toEqual([...invoices.slice(0, 2), 'Menu closed', ''])
    await page.close()
  })

  // The code of an element runs before the router when the page still arrives, or the router does.
  for (const late of [false, true])
    test(`${runtime}: an app shell of custom elements stays over clicks and a refresh${late ? ', also when the router starts after its code' : ''}`, async () => {
      const page = await browser.newPage({ baseURL: origins[runtime] })
      page.setDefaultTimeout(5000)
      const defined = () => page.waitForFunction(() => !!customElements.get('x-app'))
      const router = Promise.withResolvers<void>()
      await page.route('**/*router*.js', async (route) => {
        if (late) await router.promise
        await route.continue()
      })
      await page.goto('/shop/orders', { waitUntil: 'commit' })
      await defined()
      if (late) expect(await page.evaluate(() => history.state)).toBeNull()
      router.resolve()
      await page.waitForFunction(() => history.state?.fyrqo === 1)
      await page.waitForLoadState('networkidle')

      const parts = ['x-app', 'aside', '#space', '#spaces', 'nav', 'nav a', '#draft', 'main']
      await page.evaluate((selectors) => {
        Reflect.set(window, 'e2eMark', 1)
        const had = selectors.map((selector) => document.querySelector(selector))
        Reflect.set(window, 'e2eReplaced', () =>
          selectors.filter((selector, i) => document.querySelector(selector) !== had[i]),
        )
      }, parts)
      const choose = async (name: string) => {
        await page.click('#space')
        await page.click(`#spaces button:text-is("${name}")`)
        expect(await text(page, '#space')).toBe(name)
      }
      const expectKept = async (space: string) => {
        expect(await page.evaluate(() => Reflect.get(window, 'e2eReplaced')())).toEqual([])
        expect(await page.inputValue('#draft')).toBe('Dear all')
        expect(await text(page, '#space')).toBe(space)
        expect(await page.getAttribute('x-app', 'data-size')).toBe('desktop')
        expect(await page.getAttribute('aside', 'data-shown')).toBe('')
      }
      await page.fill('#draft', 'Dear all')
      await choose('Northwind')

      await during(page, () => page.click('nav a[href="/shop/people"]'))
      expect(await text(page, 'main')).toBe('PeopleEverybody at the shop')
      expect(await page.locator('[aria-current]').allTextContents()).toEqual(['people'])
      await expectKept('Northwind')
      // The menu works, also the second time.
      await choose('Globex')

      await during(page, () => page.click('nav a[href="/shop/orders"]'))
      const orders = await text(page, 'h1')
      expect(orders).toEndWith(' orders')
      await refresh(page)
      expect(await text(page, 'h1')).not.toBe(orders)
      expect(await page.locator('[aria-current]').allTextContents()).toEqual(['orders'])
      await expectKept('Globex')
      await choose('Northwind')
      await page.close()
    })

  test(`${runtime}: what an app shell shows over the page closes when another page opens`, async () => {
    const page = await open(runtime, '/shop/orders')
    const menu = (show = false) =>
      page.evaluate((show) => {
        const dialog = document.querySelector('x-app')?.shadowRoot?.querySelector('dialog')
        if (show) dialog?.showModal()
        return !!dialog?.matches(':modal')
      }, show)
    const shell = await page.$('x-app')
    expect(await menu(true)).toBe(true)
    // The same page again is not another one.
    await refresh(page)
    expect(await menu()).toBe(true)
    await during(page, () => page.click('#everybody'))
    expect([await text(page, 'h1'), await menu()]).toEqual(['People', false])
    await menu(true)
    await during(page, () => page.goBack())
    expect([(await text(page, 'h1'))?.endsWith(' orders'), await menu()]).toEqual([true, false])
    // One that is open because the server says so is a part of each page that says so.
    for (const [path, shown] of [
      ['/shop/people?menu', true],
      ['/shop/orders?menu', true],
      ['/shop/people', false],
    ] as const) {
      await visit(page, path)
      expect(await menu()).toBe(shown)
    }
    expect(await page.evaluate((el) => el === document.querySelector('x-app'), shell)).toBe(true)
    await page.close()
  })

  test(`${runtime}: children that arrive late are those of the page that is open`, async () => {
    const page = await open(runtime, '/price/1')
    await page.waitForFunction(() => document.querySelector('.price')?.textContent !== 'loading…')
    await page.click('.count')
    expect(await text(page, '.price')).toBe('price of 1')
    await follow(page, '/price/2')
    expect(await text(page, 'h1')).toBe('Product 2')
    expect(await text(page, '.panel .price')).toBe('price of 2')
    expect(await page.locator('.price').count()).toBe(1)
    // The panel is the same one: its count stays.
    expect(await text(page, '.count')).toBe('1')
    await page.click('.count')
    expect(await text(page, '.count')).toBe('2')
    // It takes the children it has now along when it hides and shows them.
    await page.click('.fold')
    expect(await page.locator('.price').count()).toBe(0)
    await page.click('.fold')
    expect(await page.locator('.price').allTextContents()).toEqual(['price of 2'])
    // A panel that the visitor closed stays closed, and opens with what the page has now.
    await page.click('.fold')
    await follow(page, '/price/3')
    expect(await text(page, '.fold')).toBe('Show')
    expect(await page.locator('.price').count()).toBe(0)
    await page.click('.fold')
    expect(await page.locator('.price').allTextContents()).toEqual(['price of 3'])
    expect(await text(page, '.count')).toBe('2')
    await page.close()
  })

  test(`${runtime}: late children after a form and a refresh are the new ones`, async () => {
    const page = await open(runtime, '/cart')
    await page.waitForFunction(() => document.querySelector('.items')?.textContent !== 'loading…')
    expect(await text(page, '.items')).toBe('nothing')
    await page.click('.count')
    await page.fill('[name=item]', 'book')
    await during(page, () => page.click('#add'))
    expect(await text(page, '#added')).toBe('Added book')
    expect(await text(page, '.panel .items')).toBe('book')
    expect(await text(page, '.count')).toBe('1')
    // Changed in another tab.
    await page.context().clearCookies()
    await refresh(page)
    expect(await text(page, '.panel .items')).toBe('nothing')
    expect(await text(page, '.count')).toBe('1')
    await page.close()
  })

  test(`${runtime}: refresh() on the answer to a form that the browser sent does not send it again`, async () => {
    const page = await browser.newPage({ baseURL: documents[runtime] })
    page.setDefaultTimeout(5000)
    const order = async () => {
      await page.waitForLoadState('networkidle')
      await page.fill('#plain [name=item]', 'lamp')
      await page.click('#plain button')
      return Number(/\d+/.exec((await text(page, '#placed')) ?? '')?.[0])
    }
    await page.goto('/order')
    const number = await order()
    await page.waitForLoadState('networkidle')
    await page.click('#again')
    await page.locator('#placed').waitFor({ state: 'detached' })
    expect(await order()).toBe(number + 1)
    await page.close()
  })

  test(`${runtime}: a page the browser has ahead is not shown after a change`, async () => {
    const page = await browser.newPage({ baseURL: documents[runtime] })
    page.setDefaultTimeout(5000)
    await page.goto('/')
    const start = await votes(documents[runtime])
    // Without a change, the click shows the page that is there: it is not made again.
    let made = await ahead(page, documents[runtime])
    await page.click(VOTES)
    await page.waitForURL('/votes')
    expect(await text(page, 'h1')).toBe(`${start.votes} votes`)
    expect((await votes(documents[runtime])).made).toBe(made)
    await page.goto('/')
    made = await ahead(page, documents[runtime])
    await page.evaluate(async () => await (await fetch('/api/votes', { method: 'POST' })).text())
    await page.click(VOTES)
    await page.waitForURL('/votes')
    expect(await text(page, 'h1')).toBe(`${start.votes + 1} votes`)
    expect((await votes(documents[runtime])).made).toBeGreaterThan(made)
    await page.close()
  }, 60_000)

  test(`${runtime}: a page the router has ahead is not shown after a change`, async () => {
    const page = await open(runtime, '/')
    const start = await votes(origins[runtime])
    const made = await ahead(page, origins[runtime])
    await during(page, () => page.click(VOTES))
    expect(await text(page, 'h1')).toBe(`${start.votes} votes`)
    expect((await votes(origins[runtime])).made).toBe(made)
    for (const [i, how] of ['client', 'fetch'].entries()) {
      await during(page, () => page.goBack())
      await ahead(page, origins[runtime])
      await page.click(`[name=${how}]`)
      await page.waitForSelector(`[data-sent=${how}]`)
      await during(page, () => page.click(VOTES))
      expect(await text(page, 'h1')).toBe(`${start.votes + i + 1} votes`)
    }
    await page.close()
  }, 60_000)

  test(`${runtime}: a form without an answer in time says so, and is one order however often it is sent`, async () => {
    const page = await open(runtime, '/order', { fetchTimeout: 400 })
    const placed: string[] = []
    for (const id of ['plain', 'files']) {
      const form = page.locator(`#${id}`)
      const failed = page.locator(`#${id}[data-nav-error]`)
      await form.locator('[name=item]').fill('lamp')
      await form.locator('[name=takes]').fill('1200')
      if (id === 'plain') {
        // The payment takes longer than the app waits.
        await form.locator('button').click()
        await failed.waitFor()
      } else {
        // `fetch` does not tell when a form's files are sent, so its time starts with the answer: the line is cut.
        const cut = (route: Route) => {
          route.fetch().catch(() => {})
          return route.abort()
        }
        await page.route('**/order', cut, { times: 1 })
        await form.locator('button').click()
        await failed.waitFor()
      }
      expect(await form.locator('[name=item]').inputValue()).toBe('lamp')
      // Again at once, while the first is at work, and once it is done.
      await form.locator('button').click()
      await page.waitForTimeout(100)
      await failed.waitFor()
      await page.waitForTimeout(1300)
      await during(page, () => form.locator('button').click())
      placed.push((await text(page, '#placed')) ?? '')
      expect(await failed.count()).toBe(0)
      // The next order is one of its own, also for the same thing.
      await form.locator('[name=item]').fill('lamp')
      await form.locator('[name=takes]').fill('0')
      await during(page, () => form.locator('button').click())
      placed.push((await text(page, '#placed')) ?? '')
    }
    expect(placed).toEqual([1, 2, 3, 4].map((n) => `Order ${n}, 0 bytes`))
    await page.close()
  }, 60_000)

  test(`${runtime}: an upload takes the time the line needs`, async () => {
    const page = await open(runtime, '/order', { fetchTimeout: 400 })
    const line = await page.context().newCDPSession(page)
    await line.send('Network.enable')
    await line.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: 200 * 1024,
    })
    const buffer = Buffer.alloc(300 * 1024, 7)
    const file = { name: 'drawing.bin', mimeType: 'application/octet-stream', buffer }
    await page.setInputFiles('#files [name=file]', file)
    const start = performance.now()
    await during(page, () => page.click('#files button'))
    expect(await text(page, '#placed')).toEndWith(`, ${buffer.length} bytes`)
    // The line was slow, and slower than the limit.
    expect(performance.now() - start).toBeGreaterThan(800)
    await page.close()
  }, 60_000)
}
