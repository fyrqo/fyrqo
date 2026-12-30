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
import { nodeFiles } from '../packages/fyrqo/src/serve/files.ts'
import { serveStatic } from '../packages/fyrqo/src/serve/index.ts'
import { withPendingRouter } from './pending-router.ts'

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
          nodeFiles,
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
  const answers = Promise.withResolvers<void>()
  await page.route('**/workspaces/2', async (route) => {
    await answers.promise
    await route.continue()
  })
  const arrived = settled(page)
  await page.click('#next')
  await page.waitForSelector('.skeleton')
  answers.resolve()
  expect(await arrived).toBe('end')
  expect(await page.textContent('h1')).toBe('Workspace 2')
  expect(await page.$('.skeleton')).toBeNull()
  await page.close()
})

/**
 * Opens workspace 1 once its `+loading` page can show, types a draft into its editor island, and makes the
 * next request for `/workspaces/2` wait until `answer` is called with how it ends (an error code, or `continue`).
 */
async function slowWorkspace(): Promise<{
  page: Page
  answer: (how: 'timedout' | 'aborted' | 'continue') => void
}> {
  const page = await open('/workspaces/1')
  await page.waitForFunction(() =>
    performance.getEntriesByType('resource').some((r) => r.name.includes('loading')),
  )
  await page.fill('.editor input', 'unsent')
  await page.waitForFunction(
    () => document.querySelector('.editor output')?.textContent === 'unsent',
  )
  const { promise, resolve: answer } = Promise.withResolvers<'timedout' | 'aborted' | 'continue'>()
  await page.route('**/workspaces/2', async (route) => {
    const how = await promise
    // Given up by then when a newer navigation overtook it.
    const done = how === 'continue' ? route.continue() : route.abort(how)
    await done.catch(() => {})
  })
  return { page, answer }
}

/** The editor as the visitor sees it, how often it was mounted and disposed, and where the page is. */
const editorState = (page: Page) =>
  page.evaluate(() => ({
    path: location.pathname,
    heading: document.querySelector('h1')?.textContent,
    input: document.querySelector<HTMLInputElement>('.editor input')?.value,
    output: document.querySelector('.editor output')?.textContent,
    skeleton: document.querySelector('.skeleton') !== null,
    mounts: document.documentElement.dataset.mounts,
    disposals: document.documentElement.dataset.disposals,
  }))

for (const failure of ['timedout', 'aborted'] as const) {
  test(`a navigation that fails (${failure}) after its +loading page showed leaves the island and its draft`, async () => {
    const { page, answer } = await slowWorkspace()
    // The app keeps the visitor on the page instead of loading the address in full.
    await page.evaluate(() =>
      document.addEventListener('fyrqo:navigate-error', (e) => e.preventDefault(), { once: true }),
    )
    const failed = settled(page)
    await page.click('#next')
    await page.waitForSelector('.skeleton')
    answer(failure)
    expect(await failed).toBe('error')
    expect(await editorState(page)).toEqual({
      path: '/workspaces/1',
      heading: 'Workspace 1',
      input: 'unsent',
      output: 'unsent',
      skeleton: false,
      mounts: '1',
      disposals: undefined,
    })
    // Still the live island: typing reaches its model.
    await page.fill('.editor input', 'unsent, still')
    await page.waitForFunction(
      () => document.querySelector('.editor output')?.textContent === 'unsent, still',
    )
    await page.close()
  })
}

test('a slow navigation that ends keeps an island the next page has too, as a fast one does', async () => {
  const { page, answer } = await slowWorkspace()
  const arrived = settled(page)
  await page.click('#next')
  await page.waitForSelector('.skeleton')
  answer('continue')
  expect(await arrived).toBe('end')
  expect(await editorState(page)).toEqual({
    path: '/workspaces/2',
    heading: 'Workspace 2',
    input: 'unsent',
    output: 'unsent',
    skeleton: false,
    mounts: '1',
    disposals: undefined,
  })
  await page.close()
})

test('a slow navigation overtaken by another: the island the next page replaces is disposed once', async () => {
  const { page, answer } = await slowWorkspace()
  await page.click('#next')
  await page.waitForSelector('.skeleton')
  // Workspace 3 has an editor of its own: the one on screen goes, once.
  const arrived = settled(page)
  await page.evaluate(() => {
    const shared: { go?: (href: string, options: object) => unknown } = Reflect.get(
      globalThis,
      Symbol.for('fyrqo.navigation'),
    )
    shared.go?.('/workspaces/3', { type: 'code' })
  })
  expect(await arrived).toBe('end')
  // Its editor hydrates as any island does, once it is on screen.
  await page.waitForFunction(() => document.documentElement.dataset.mounts === '2')
  expect(await editorState(page)).toEqual({
    path: '/workspaces/3',
    heading: 'Workspace 3',
    input: 'third',
    output: 'third',
    skeleton: false,
    mounts: '2',
    disposals: '1',
  })
  answer('continue')
  await page.close()
})

test('a toolbar island that stays mounted follows the filter in the URL', async () => {
  const page = await open('/filters?filter=due')
  await page.waitForFunction(() => document.documentElement.dataset.toolbar === 'live')
  const shown = (): Promise<string | null> => page.textContent('.toolbar output')
  expect(await shown()).toBe('due')
  await follow(page, '#paid')
  expect([new URL(page.url()).search, await shown()]).toEqual(['?filter=paid', 'paid'])
  // A navigation refused by a guard changes neither.
  await refuse(page)
  const cancelled = settled(page)
  await page.click('#due')
  expect(await cancelled).toBe('cancel')
  expect([new URL(page.url()).search, await shown()]).toEqual(['?filter=paid', 'paid'])
  await allow(page)
  await follow(page, '#due')
  expect([new URL(page.url()).search, await shown()]).toEqual(['?filter=due', 'due'])
  // Back and Forward, as before.
  expect(await traverse(page, 'back')).toBe('end')
  expect(await shown()).toBe('paid')
  await page.close()
})

for (const close of ['Escape', 'Back'])
  test(`a filter chosen in a menu stays when ${close} closes it, also in an island that started before the router`, async () => {
    const page = await browser.newPage({ viewport: { width: 1000, height: 800 } })
    await withPendingRouter(page, `${origin}/filters`, async () => {
      await page.waitForFunction(() => document.documentElement.dataset.toolbar === 'live')
    })
    await page.waitForFunction(() => history.state?.fyrqo === 1)
    await page.click('[popovertarget=choose]')
    await page.waitForFunction(() => history.state?.fyrqoLayer === 1)
    await page.click('#choose button')
    if (close === 'Back') await page.evaluate(() => history.back())
    else await page.keyboard.press(close)
    await page.waitForFunction(() => !document.querySelector('#choose:popover-open'))
    // The island reads the address a moment after a step.
    await page.evaluate(() => new Promise((done) => setTimeout(done, 100)))
    expect(new URL(page.url()).search).toBe('?filter=open')
    expect(await page.textContent('.toolbar output')).toBe('open')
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

/** Serves `path` with its HTML changed by `change`, as if the server had rendered it differently. */
async function rewrite(page: Page, path: string, change: (html: string) => string): Promise<void> {
  await page.unroute(`**${path}`)
  await page.route(`**${path}`, async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const response = await route.fetch()
    await route.fulfill({ response, body: change(await response.text()) })
  })
}

test('a disclosure the visitor opened stays open from page to page, until the server says otherwise', async () => {
  const page = await open('/records/1')
  const isOpen = (): Promise<boolean | undefined> =>
    page.evaluate(() => document.querySelector<HTMLDetailsElement>('.filters')?.open)
  const sendOpen = (html: string): string =>
    html.replace('<details class="filters">', '<details class="filters" open>')
  await page.click('.filters summary')
  await page.evaluate(() => Reflect.set(document.querySelector('.filters') ?? {}, 'e2eKept', 1))
  // The server sends it closed on both pages: it has not changed its mind, so the visitor's choice stays.
  await follow(page, '#to-2')
  expect(await isOpen()).toBe(true)
  expect(
    await page.evaluate(() => Reflect.get(document.querySelector('.filters') ?? {}, 'e2eKept')),
  ).toBe(1)
  // Closed by the visitor, then sent open by the server (it was closed before): the server's.
  await page.click('.filters summary')
  await rewrite(page, '/records/3', sendOpen)
  await follow(page, '#to-3')
  expect(await isOpen()).toBe(true)
  // Closed by the visitor again, and the server still sends it open: the visitor's.
  await page.click('.filters summary')
  await rewrite(page, '/records/1', sendOpen)
  await follow(page, '#to-1')
  expect(await isOpen()).toBe(false)
  // Opened by the visitor, and the server sends it closed (it was open before): the server's.
  await page.click('.filters summary')
  await follow(page, '#to-2')
  expect(await isOpen()).toBe(false)
  await page.close()
})

test('a dialog the server sends open is left as the visitor has it; one the visitor opened is closed', async () => {
  const page = await open('/records/1')
  const isOpen = (): Promise<boolean | undefined> =>
    page.evaluate(() => document.querySelector<HTMLDialogElement>('.notice')?.open)
  await page.evaluate(() => {
    document
      .querySelector('.notice')
      ?.addEventListener('close', () =>
        Reflect.set(window, 'closes', (Reflect.get(window, 'closes') ?? 0) + 1),
      )
  })
  const closes = (): Promise<unknown> => page.evaluate(() => Reflect.get(window, 'closes') ?? 0)
  // Untouched, and sent open again: it stays open, and is not closed and opened again on the way.
  await follow(page, '#to-2')
  await page.waitForTimeout(100)
  expect([await isOpen(), await closes()]).toEqual([true, 0])
  // Dismissed: it stays dismissed while the server sends the same.
  await page.click('.notice button')
  await follow(page, '#to-3')
  expect([await isOpen(), await closes()]).toEqual([false, 1])
  // The server stops sending it open, then sends it open again: the second is news.
  await rewrite(page, '/records/1', (html) => html.replace('class="notice" open', 'class="notice"'))
  await follow(page, '#to-1')
  expect(await isOpen()).toBe(false)
  await follow(page, '#to-2')
  expect(await isOpen()).toBe(true)
  // A dialog the visitor opened is an overlay of the page being left: navigation closes it, as before.
  await rewrite(page, '/records/3', (html) => html.replace('class="notice" open', 'class="notice"'))
  await follow(page, '#to-3')
  expect(await isOpen()).toBe(false)
  await page.evaluate(() => document.querySelector<HTMLDialogElement>('.notice')?.show())
  await rewrite(page, '/records/1', (html) => html.replace('class="notice" open', 'class="notice"'))
  await follow(page, '#to-1')
  expect(await isOpen()).toBe(false)
  await page.close()
})

/** Adds a guard that refuses every navigation and counts how often it was asked (`window.asked`). */
const refuse = (page: Page): Promise<void> =>
  page.evaluate(() => {
    const shared: { before: Set<() => boolean> } = Reflect.get(
      globalThis,
      Symbol.for('fyrqo.navigation'),
    )
    const guard = (): boolean => {
      Reflect.set(window, 'asked', (Reflect.get(window, 'asked') ?? 0) + 1)
      return false
    }
    Reflect.set(window, 'allow', () => shared.before.delete(guard))
    shared.before.add(guard)
  })
const allow = (page: Page): Promise<void> =>
  page.evaluate(() => {
    const release: () => void = Reflect.get(window, 'allow')
    release()
  })

/** Goes back or forward with the browser's own history, and waits for the navigation to end or be refused. */
async function traverse(page: Page, direction: 'back' | 'forward'): Promise<string> {
  const done = settled(page)
  await page.evaluate((d) => history[d](), direction)
  const how = await done
  // A refused step is undone by one more traversal: let it arrive.
  await page.waitForTimeout(150)
  return how
}

const where = async (page: Page): Promise<string> =>
  `${new URL(page.url()).pathname} ${await page.textContent('h1')}`

for (const refused of ['forward', 'back'] as const) {
  test(`refusing ${refused} leaves history in its order`, async () => {
    const page = await open('/records/1')
    await follow(page, '#to-2')
    await follow(page, '#to-3')
    expect(await traverse(page, 'back')).toBe('end')
    expect(await where(page)).toBe('/records/2 Record 2')
    const entries = await page.evaluate(() => history.length)

    await refuse(page)
    expect(await traverse(page, refused)).toBe('cancel')
    expect(await where(page)).toBe('/records/2 Record 2')
    // Asked once: stepping back to the page on screen is not a navigation of its own.
    expect(await page.evaluate(() => Reflect.get(window, 'asked'))).toBe(1)
    expect(await page.evaluate(() => history.length)).toBe(entries)
    await allow(page)

    // 1, 2 and 3 are where they were, in both directions.
    expect(await traverse(page, 'forward')).toBe('end')
    expect(await where(page)).toBe('/records/3 Record 3')
    expect(await traverse(page, 'back')).toBe('end')
    expect(await where(page)).toBe('/records/2 Record 2')
    expect(await traverse(page, 'back')).toBe('end')
    expect(await where(page)).toBe('/records/1 Record 1')
    expect(await traverse(page, 'forward')).toBe('end')
    expect(await where(page)).toBe('/records/2 Record 2')
    expect(await page.evaluate(() => history.length)).toBe(entries)
    await page.close()
  })
}

test('refusing a step of two entries, one of them an in-page anchor, walks back two', async () => {
  const page = await open('/records/1')
  // An entry the browser adds itself (a #hash), between record 1 and record 2.
  await page.evaluate(() => {
    const a = document.createElement('a')
    a.href = '#received'
    a.id = 'anchor'
    a.textContent = 'anchor'
    document.querySelector('.records')?.append(a)
  })
  await page.click('#anchor')
  await follow(page, '#to-2')
  await follow(page, '#to-3')
  await refuse(page)
  // Two entries back in one step (the history menu): refused, so two entries forward again.
  const done = settled(page)
  await page.evaluate(() => history.go(-2))
  expect(await done).toBe('cancel')
  await page.waitForTimeout(150)
  expect(await where(page)).toBe('/records/3 Record 3')
  await allow(page)
  expect(await traverse(page, 'back')).toBe('end')
  expect(await where(page)).toBe('/records/2 Record 2')
  expect(await traverse(page, 'back')).toBe('end')
  expect(page.url()).toBe(`${origin}/records/1#received`)
  await page.close()
})

/** Scrolls the page to `top` and gives the browser the time to call the scroll finished. */
async function read(page: Page, top: number): Promise<void> {
  await page.evaluate((y) => scrollTo({ top: y, behavior: 'instant' }), top)
  await page.waitForTimeout(300)
}
const scrolled = (page: Page): Promise<number> => page.evaluate(() => Math.round(scrollY))
/** Follows a link without bringing it into view first (a click on it would scroll the page). */
async function followInPlace(page: Page, selector: string): Promise<void> {
  const done = settled(page)
  await page.evaluate((s) => document.querySelector<HTMLAnchorElement>(s)?.click(), selector)
  expect(await done).toBe('end')
}

test('back and forward both return to where the visitor was reading', async () => {
  const page = await open('/records/1')
  await mark(page)
  await read(page, 660)
  await followInPlace(page, '#to-2')
  expect(await scrolled(page)).toBe(0)
  await read(page, 1470)
  expect(await traverse(page, 'back')).toBe('end')
  expect([await where(page), await scrolled(page)]).toEqual(['/records/1 Record 1', 660])
  expect(await traverse(page, 'forward')).toBe('end')
  expect([await where(page), await scrolled(page)]).toEqual(['/records/2 Record 2', 1470])
  // And again, from other positions: an entry keeps the last one it was left at.
  await read(page, 900)
  expect(await traverse(page, 'back')).toBe('end')
  expect(await scrolled(page)).toBe(660)
  await read(page, 120)
  expect(await traverse(page, 'forward')).toBe('end')
  expect(await scrolled(page)).toBe(900)
  expect(await traverse(page, 'back')).toBe('end')
  expect(await scrolled(page)).toBe(120)
  expect(await marked(page)).toBe(true)
  await page.close()
})

test('a page loaded again opens where it was left', async () => {
  const page = await open('/records/1')
  await followInPlace(page, '#to-2')
  await read(page, 1470)
  await page.reload()
  await page.waitForFunction(() => history.state?.fyrqo === 1)
  await page.waitForTimeout(100)
  expect([await where(page), await scrolled(page)]).toEqual(['/records/2 Record 2', 1470])
  // Back is a step within the same history: record 1, at its own position (the top).
  expect(await traverse(page, 'back')).toBe('end')
  expect([await where(page), await scrolled(page)]).toEqual(['/records/1 Record 1', 0])
  await page.close()
})

/** What the browser puts on the wire for one of the forms on `/wire`, submitted with one of its buttons. */
async function wire(
  native: boolean,
  method: 'get' | 'post',
  intent: 'preview' | 'save',
): Promise<{ router: boolean; query: string; type: string; body: string | null }> {
  const page = await open(native ? '/wire?native=1' : '/wire')
  await page.setInputFiles(`#${method} [name=attachment]`, {
    name: 'invoice.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('total 20'),
  })
  await page.fill(`#${method} [name=note]`, 'first line\nsecond line')
  const sent = page.waitForRequest((r) => {
    const url = new URL(r.url())
    return (
      url.pathname === '/wire' &&
      r.method() === method.toUpperCase() &&
      (method === 'post' || url.searchParams.has('intent'))
    )
  })
  await page.click(`#${method} [value=${intent}]`)
  const request = await sent
  const headers = request.headers()
  const result = {
    router: headers['x-fyrqo-nav'] === '1',
    query: method === 'get' ? new URL(request.url()).search : '',
    type: method === 'post' ? (headers['content-type'] ?? '') : '',
    body: request.postData(),
  }
  await page.close()
  return result
}

for (const method of ['get', 'post'] as const) {
  test(`a ${method.toUpperCase()} form sends what the browser itself would send`, async () => {
    for (const intent of ['preview', 'save'] as const) {
      const browser = await wire(true, method, intent)
      const router = await wire(false, method, intent)
      expect([browser.router, router.router]).toEqual([false, true])
      // What the HTML algorithm says: a file is its name, an empty file field is empty, line breaks are CRLF.
      const fields = `attachment=invoice.txt&empty=&note=first+line%0D%0Asecond+line&two%0D%0Alines=kept&intent=${intent}`
      expect(method === 'get' ? browser.query : browser.body).toBe(
        method === 'get' ? `?${fields}` : fields,
      )
      expect({ ...router, router: false }).toEqual(browser)
    }
  })
}

/** Sends the invoice form and says where the page and the focus are afterwards. */
async function send(page: Page): Promise<{ top: number; focus: string }> {
  const done = settled(page)
  await page.click('form[method=post] button')
  expect(await done).toBe('end')
  return page.evaluate(() => {
    const el = document.activeElement
    return {
      top: Math.round(scrollY),
      focus: el?.id || el?.getAttribute('name') || el?.tagName.toLowerCase() || '',
    }
  })
}
/** Whether all of the element is inside the viewport. */
const inView = (page: Page, selector: string): Promise<boolean> =>
  page.evaluate((s) => {
    const box = document.querySelector(s)?.getBoundingClientRect()
    return !!box && box.top >= 0 && box.bottom <= innerHeight
  }, selector)

test('a form answered on its own page leaves the visitor at the answer', async () => {
  const page = await open('/invoice')
  await mark(page)
  await page.fill('[name=amount]', 'twenty')
  const toButton = (): Promise<void> =>
    page.evaluate(() =>
      document
        .querySelector('form[method=post] button')
        ?.scrollIntoView({ block: 'center', behavior: 'instant' }),
    )
  await toButton()
  const before = await scrolled(page)
  expect(before).toBeGreaterThan(1000)
  // The amount is wrong and nothing in the page says where to look: the visitor stays where they are, on the
  // button they pressed, with the message next to it. (The customer's `autofocus` was there before: no news.)
  expect(await send(page)).toEqual({ top: before, focus: 'button' })
  expect(await inView(page, '#error')).toBe(true)
  expect(await page.inputValue('[name=amount]')).toBe('twenty')
  expect(new URL(page.url()).pathname).toBe('/invoice')

  // The customer is wrong, two screens up, and the page marks it: the visitor is taken to it.
  await page.fill('[name=amount]', '20')
  await page.evaluate(() => {
    const customer = document.querySelector<HTMLInputElement>('[name=customer]')
    if (customer) customer.value = ''
  })
  expect((await send(page)).focus).toBe('customer')
  expect(await inView(page, '[name=customer]')).toBe(true)

  // Saved: the page puts `autofocus` on what it has to say, which is news.
  await page.fill('[name=customer]', 'Bea')
  await toButton()
  expect((await send(page)).focus).toBe('saved')
  expect(await inView(page, '#saved')).toBe(true)
  expect(await marked(page)).toBe(true)
  await page.close()
})

test('a form answered with something that is not a page: one request, and its answer on screen', async () => {
  const page = await open('/pay')
  const requests: string[] = []
  page.on('request', (r) => {
    // What goes to the server (showing a `blob:` the page holds is no request to it).
    const url = new URL(r.url())
    if (r.url().startsWith(origin) && url.pathname !== '/pay')
      requests.push(`${r.method()} ${url.pathname}`)
  })
  await page.click('#pay')
  await page.waitForFunction(() => !location.href.endsWith('/pay'))
  await page.waitForLoadState()
  expect(requests).toEqual(['POST /receipt'])
  // The payment's own answer, not the page a GET of the same URL gives.
  expect(JSON.parse((await page.textContent('pre')) ?? '')).toEqual({ paid: '20' })

  // Back is the page with the form.
  await page.goBack()
  expect(await page.textContent('h1')).toBe('Pay')
  await page.waitForFunction(() => history.state?.fyrqo === 1)
  await mark(page)
  requests.length = 0

  // An answer to keep is downloaded under its name, and the visitor stays on the page.
  const download = page.waitForEvent('download')
  await page.click('#export')
  const file = await download
  expect(file.suggestedFilename()).toBe('invoices.csv')
  expect(await Bun.file(await file.path()).text()).toBe('invoice,total\n1,20\n')
  expect(requests).toEqual(['POST /export'])
  await page.waitForFunction(() => !document.documentElement.dataset.nav)
  expect(await where(page)).toBe('/pay Pay')
  expect(await marked(page)).toBe(true)
  await page.close()
})

test('after a redirect, hooks and events are told where the navigation ended', async () => {
  const page = await open('/')
  await mark(page)
  // What analytics would record: `afterNavigate(nav)` and `fyrqo:navigate-end`, each reading `nav.to`.
  await page.evaluate(() => {
    const seen: string[] = []
    Reflect.set(window, 'seen', seen)
    const shared: { after: Set<(nav: { to: URL; from: URL }) => void> } = Reflect.get(
      globalThis,
      Symbol.for('fyrqo.navigation'),
    )
    shared.after.add((nav) => seen.push(`after ${nav.from.pathname} -> ${nav.to.pathname}`))
    document.addEventListener('fyrqo:navigate-end', (e) => {
      const nav: { to: URL; status: number } = Reflect.get(e, 'detail')
      seen.push(`end ${nav.to.pathname} ${nav.status}`)
    })
    document.addEventListener('fyrqo:navigate-start', (e) => {
      const nav: { to: URL } = Reflect.get(e, 'detail')
      seen.push(`start ${nav.to.pathname}`)
    })
  })
  await follow(page, '#legacy')
  expect(await where(page)).toBe('/records/2 Record 2')
  await follow(page, '#to-1')
  expect(await page.evaluate(() => Reflect.get(window, 'seen'))).toEqual([
    // Asked for at its old address, which is all that is known at the start.
    'start /legacy',
    'after / -> /records/2',
    'end /records/2 200',
    'start /records/1',
    'after /records/2 -> /records/1',
    'end /records/1 200',
  ])
  expect(await marked(page)).toBe(true)
  await page.close()
})
