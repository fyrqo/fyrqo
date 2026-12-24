/**
 * End-to-end: what is chosen inside an open overlay stays chosen. The client router gives an open menu, dialog
 * or drawer a history entry (Back closes it) and steps back over that entry when the overlay closes another
 * way; the step arrives a moment later. A link followed by the click that closed the menu used to race it: when
 * the new page arrived first, the late step walked back out of it.
 *
 * `e2e/fixtures/workflow` has the overlays (`/overlays`). A real browser opens one, chooses in it, and the
 * history is read afterwards: one entry for the choice, Back is the page before with nothing open, Forward the
 * page chosen. Each choice is made with the page fetched ahead, with the page answering at once, and with the
 * page answering while the step back is on its way (see `Timing`).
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
const temp = mkdtempSync(join(tmpdir(), 'fyrqo-overlay-e2e-'))
let server: ReturnType<typeof Bun.serve> | undefined
let browser: Browser
let origin = ''

/** The page every choice leads to. */
const CHOSEN = '/records/2'

/** A page the server keeps to itself until told: its request has arrived (`asked`), its answer waits. */
interface Kept {
  asked: Promise<void>
  arrived: () => void
  answer: Promise<void>
  release: () => void
}
let kept: Kept | undefined

/** Makes the server keep `CHOSEN` back from now on, until `release()` or a request for `/e2e/release`. */
function keep(): Kept {
  let arrived = (): void => {}
  let release = (): void => {}
  const asked = new Promise<void>((resolve) => {
    arrived = resolve
  })
  const answer = new Promise<void>((resolve) => {
    release = resolve
  })
  kept = { asked, arrived, answer, release }
  return kept
}

beforeAll(async () => {
  const result = await build({ ...(await loadConfig(root)), outDir: join(temp, 'dist') })
  const { handler } = (await import(result.serverEntry)) as {
    handler: (r: Request) => Promise<Response>
  }
  server = Bun.serve({
    port: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url)
      if (pathname === '/e2e/release') {
        kept?.release()
        return new Response(null, { status: 204 })
      }
      if (pathname === '/e2e/frame')
        return new Response('<!doctype html><title>A frame</title>', {
          headers: { 'content-type': 'text/html' },
        })
      if (kept && pathname === CHOSEN) {
        kept.arrived()
        await kept.answer
      }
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

/** What the router shares with the page (`fyrqo/navigation`), as far as these tests read it. */
interface Shared {
  state: { value: string }
  stepping: number
  go: (href: string, options: { type: 'code'; replace?: boolean }) => Promise<void>
}

/**
 * Resolves once nothing has happened for half a second, counted from now: no `popstate`, no navigation starting
 * or ending, none under way, no step back on its way. The late step these tests are about shows as a `popstate`
 * and then a navigation back to the page before, and nothing announces that no step is still to come: only
 * silence says the dust has settled. A step arrives within milliseconds, so half a second is far beyond it.
 */
async function quiet(page: Page): Promise<void> {
  // From now: a step asked for a moment ago (the test's own Back) has not arrived yet.
  await page.evaluate(() => Reflect.set(window, 'e2eLast', performance.now()))
  await page.waitForFunction(() => {
    const shared: Shared = Reflect.get(globalThis, Symbol.for('fyrqo.navigation'))
    const last: number = Reflect.get(window, 'e2eLast') ?? 0
    return (
      performance.now() - last > 500 &&
      shared.state.value === 'idle' &&
      !shared.stepping &&
      !Reflect.get(window, 'e2eHeld')
    )
  })
}

interface Visit {
  page: Page
  /** Where the visit is, counted from the overlays page with nothing open. */
  where: () => Promise<Where>
}
interface Where {
  /** The address (path and #hash) and the heading on screen. */
  at: string
  /** History entries more than the overlays page had before anything was opened. */
  entries: number
  /** The place of the current entry, counted from the overlays page's. */
  index: number
  /** The overlay the current entry belongs to (its depth), 0 for a page's own entry. */
  layer: number
  /** The overlays that are open. */
  open: string[]
}

/**
 * Opens the overlays page as the second page of a visit: a step back too many then shows as the first page.
 * The page notes when something last happened (see `quiet`), and is marked, so a document load would show.
 */
async function visit(keepOpen = ''): Promise<Visit> {
  kept = undefined
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } })
  await page.goto(`${origin}/`)
  await page.waitForFunction(() => history.state?.fyrqo === 1)
  await page.waitForLoadState('networkidle')
  await page.evaluate((stay) => {
    Reflect.set(window, 'e2eMark', 1)
    if (stay) document.documentElement.dataset.keep = stay
    const seen = (): boolean => Reflect.set(window, 'e2eLast', performance.now())
    addEventListener('popstate', seen, true)
    for (const name of ['start', 'end', 'cancel', 'error'])
      document.addEventListener(`fyrqo:navigate-${name}`, seen)
    const shared: Shared = Reflect.get(globalThis, Symbol.for('fyrqo.navigation'))
    return shared.go('/overlays', { type: 'code' })
  }, keepOpen)
  await quiet(page)
  const base = await page.evaluate(() => {
    const index: number = history.state.fyrqoIndex
    return { length: history.length, index }
  })
  const where = (): Promise<Where> =>
    page.evaluate(
      (from) => ({
        at: `${location.pathname}${location.hash} ${document.querySelector('h1')?.textContent}`,
        entries: history.length - from.length,
        index: history.state?.fyrqoIndex - from.index,
        layer: history.state?.fyrqoLayer ?? 0,
        open: [
          ...document.querySelectorAll(
            '#dialog[open], #menu:popover-open, #more[open], #drawer:not([hidden]), #drawer-menu:popover-open',
          ),
        ].map((el) => el.id),
      }),
      base,
    )
  expect(await where()).toEqual({
    at: '/overlays Overlays',
    entries: 0,
    index: 0,
    layer: 0,
    open: [],
  })
  return { page, where }
}

/** Opens an overlay with its button and waits for its history entry: the `depth`-th on top of the page's. */
async function show(v: Visit, button: string, depth = 1): Promise<void> {
  await v.page.click(button)
  await v.page.waitForFunction((d) => history.state?.fyrqoLayer === d, depth)
  expect((await v.where()).entries).toBe(depth)
}

/** Resolves once the request for the page the server keeps back has arrived there. */
async function asked(): Promise<void> {
  const late = new Promise<never>((_, reject) => {
    setTimeout(() => reject(new Error(`no request for ${CHOSEN} arrived`)), 10_000).unref()
  })
  await Promise.race([kept?.asked, late])
}

/** How many answers for `CHOSEN` the browser has had in full. */
const answers = (page: Page): Promise<number> =>
  page.evaluate(
    (path) =>
      performance.getEntriesByType('resource').filter((r) => new URL(r.name).pathname === path)
        .length,
    CHOSEN,
  )

/**
 * How the chosen page answers.
 *
 * `fetched ahead`: the pointer rests on the link until the router holds the page, so the click has it at once.
 *
 * `answering at once`: nothing is fetched until the click (the link says so, `data-no-prefetch`), and the server
 * answers as fast as it can. Nothing is arranged: where this fails, it fails by the browser's own timing.
 *
 * `answering while the step back is on its way`: the server keeps the page back, and the next step back the
 * page asks for (`history.back()`, `history.go()`) is held: asked for, it tells the server to answer, and it is
 * let through once the browser has the whole answer and the router has had its turn with it. Left alone, a step
 * takes a few milliseconds and whether the answer falls inside them is the machine's mood; held, it does on
 * every run. That is all that is arranged: the traversal and its `popstate` are the browser's own.
 */
type Timing = 'fetched ahead' | 'answering at once' | 'answering while the step back is on its way'
const TIMINGS: Timing[] = [
  'fetched ahead',
  'answering at once',
  'answering while the step back is on its way',
]

/** Sets the stage for a choice, before the overlay is opened (a dialog fetches its first link as it opens). */
async function prepare(page: Page, timing: Timing, link?: string): Promise<void> {
  if (timing === 'answering while the step back is on its way') keep()
  if (timing === 'answering at once' && link)
    await page.evaluate(
      (s) => document.querySelector(s)?.setAttribute('data-no-prefetch', ''),
      link,
    )
}

/** Sets the stage for a choice, once the overlay is open. */
async function arrange(page: Page, timing: Timing, link?: string): Promise<void> {
  if (timing === 'answering at once') return
  // On its way to the click the pointer is on the link: the router fetches the page.
  if (link) await page.hover(link)
  if (timing === 'fetched ahead') {
    await page.waitForFunction(
      (path) =>
        performance.getEntriesByType('resource').some((r) => new URL(r.name).pathname === path),
      CHOSEN,
    )
    // The answer is complete; the router's own turn with it (reading the last of it) follows at once.
    await page.waitForTimeout(50)
    return
  }
  if (link) await asked()
  expect(await answers(page)).toBe(0)
  await page.evaluate((path) => {
    const answers = (): number =>
      performance.getEntriesByType('resource').filter((r) => new URL(r.name).pathname === path)
        .length
    for (const name of ['back', 'go']) {
      const step: (...args: unknown[]) => void = Reflect.get(History.prototype, name)
      Reflect.set(history, name, (...args: unknown[]) => {
        // One step is held: those after it are the browser's again.
        for (const own of ['back', 'go']) Reflect.deleteProperty(history, own)
        Reflect.set(window, 'e2eHeld', true)
        void fetch('/e2e/release')
        const wait = (): void => {
          if (!answers()) {
            setTimeout(wait, 5)
            return
          }
          setTimeout(() => {
            Reflect.set(window, 'e2eHeld', false)
            step.apply(history, args)
          }, 50)
        }
        wait()
      })
    }
  }, CHOSEN)
}

/** Goes back or forward with the browser's own history and waits for the dust to settle. */
async function traverse(v: Visit, direction: 'back' | 'forward'): Promise<Where> {
  await v.page.evaluate((d) => history[d](), direction)
  await quiet(v.page)
  return v.where()
}

const chosen: Where = { at: `${CHOSEN} Record 2`, entries: 1, index: 1, layer: 0, open: [] }
const before: Where = { at: '/overlays Overlays', entries: 1, index: 0, layer: 0, open: [] }

/**
 * What every choice has to leave behind: the page chosen, as one entry on top of the page it was chosen on;
 * Back is that page with nothing open, Forward the page chosen again; and no document was loaded on the way.
 */
async function oneStep(v: Visit, to: Where = chosen): Promise<void> {
  await quiet(v.page)
  expect(await v.where()).toEqual(to)
  expect(await traverse(v, 'back')).toEqual(before)
  expect(await traverse(v, 'forward')).toEqual(to)
  expect(await v.page.evaluate(() => Reflect.get(window, 'e2eMark'))).toBe(1)
  await v.page.close()
}

interface Overlay {
  name: string
  /** The overlay's id, its button and the link to the chosen page inside it. */
  id: string
  button: string
  link: string
}
const OVERLAYS: Overlay[] = [
  { name: 'a modal dialog', id: 'dialog', button: '#open-dialog', link: '#dialog > .go' },
  { name: 'a popover menu', id: 'menu', button: '#open-menu', link: '#menu > .go' },
  // The two that ask for their entry themselves (`historyLayer`): the first lets go of it when the browser
  // says it closed (`toggle`, a moment later), the second in the click itself.
  { name: 'a <details> menu', id: 'more', button: '#more summary', link: '#more > .go' },
  { name: 'a drawer', id: 'drawer', button: '#open-drawer', link: '#drawer > .go' },
]

for (const overlay of OVERLAYS) {
  for (const timing of TIMINGS)
    test(`a link in ${overlay.name} that closes on the click, the page ${timing}: one entry`, async () => {
      const v = await visit()
      await prepare(v.page, timing, overlay.link)
      await show(v, overlay.button)
      await arrange(v.page, timing, overlay.link)
      await v.page.click(overlay.link)
      await oneStep(v)
    })

  for (const timing of ['fetched ahead', 'answering at once'] as const)
    test(`a link in ${overlay.name} left open, the page ${timing}: the navigation closes it, one entry`, async () => {
      const v = await visit(overlay.id)
      await prepare(v.page, timing, overlay.link)
      await show(v, overlay.button)
      await arrange(v.page, timing, overlay.link)
      await v.page.click(overlay.link)
      await oneStep(v)
    })
}

for (const timing of ['answering at once', 'answering while the step back is on its way'] as const)
  test(`a form sent from a dialog that closes on submit, the page ${timing}: one entry`, async () => {
    const v = await visit()
    await prepare(v.page, timing)
    // The dialog's link is not what is chosen here: it is not fetched as the dialog opens.
    await prepare(v.page, 'answering at once', '#dialog > .go')
    await show(v, '#open-dialog')
    await arrange(v.page, timing)
    await v.page.click('#dialog form button')
    await quiet(v.page)
    expect(v.page.url()).toBe(`${origin}${CHOSEN}?q=invoice`)
    await oneStep(v)
  })

for (const timing of TIMINGS)
  test(`a link on the page clicked while a menu is open, the page ${timing}: the menu is dismissed, one entry`, async () => {
    const v = await visit()
    await prepare(v.page, timing, '#outside')
    await show(v, '#open-menu')
    await arrange(v.page, timing, '#outside')
    // A real click outside the popover: the browser dismisses it, and the link is followed.
    await v.page.click('#outside')
    await oneStep(v)
  })

/** A menu inside a drawer: which of the two a choice in the menu closes, the router closing the rest. */
const STACKED: [closes: string, keepOpen: string, timings: Timing[]][] = [
  ['both close on the click', '', TIMINGS],
  ['only the menu closes on the click', 'drawer', TIMINGS],
  ['both are left open', 'drawer drawer-menu', ['fetched ahead', 'answering at once']],
]
for (const [closes, keepOpen, timings] of STACKED)
  for (const timing of timings)
    test(`a link in a menu inside a drawer, ${closes}, the page ${timing}: one entry`, async () => {
      const v = await visit(keepOpen)
      await prepare(v.page, timing, '#drawer-menu > .go')
      await show(v, '#open-drawer')
      await show(v, '#open-drawer-menu', 2)
      await arrange(v.page, timing, '#drawer-menu > .go')
      await v.page.click('#drawer-menu > .go')
      await oneStep(v)
    })

/** A link to a place on the page itself, in an overlay: the overlay closes, the page scrolls, one entry. */
const PLACES: [name: string, keepOpen: string, button: string, link: string][] = [
  ['a dialog that closes on the click', '', '#open-dialog', '#dialog > .place'],
  ['a dialog left open', 'dialog', '#open-dialog', '#dialog > .place'],
  ['a popover menu that closes on the click', '', '#open-menu', '#menu > .place'],
  ['a <details> menu that closes on the click', '', '#more summary', '#more > .place'],
  ['a drawer that closes on the click', '', '#open-drawer', '#drawer > .place'],
]
for (const [name, keepOpen, button, link] of PLACES)
  test(`a link to a place on the page in ${name}: the page scrolls there, one entry`, async () => {
    const v = await visit(keepOpen)
    await show(v, button)
    await v.page.click(link)
    await quiet(v.page)
    // The place's number in history is not read: the router gives it one when `hashchange` arrives, which
    // is not what these tests are about.
    const place = { at: '/overlays#place Overlays', entries: 1, layer: 0, open: [] }
    expect(await v.where()).toMatchObject(place)
    expect(await v.page.evaluate(() => scrollY)).toBeGreaterThan(1000)
    // The place is what CSS calls the target: the browser went there, the address was not only rewritten.
    expect(await v.page.evaluate(() => document.querySelector(':target')?.id)).toBe('place')
    expect(await traverse(v, 'back')).toEqual(before)
    expect(await traverse(v, 'forward')).toMatchObject(place)
    expect(await v.page.evaluate(() => Reflect.get(window, 'e2eMark'))).toBe(1)
    await v.page.close()
  })

test('Back while the page chosen in an open overlay is on its way closes the overlay; the page still arrives, as one entry', async () => {
  const v = await visit('dialog')
  // Kept back before the dialog opens: its first link is fetched as it takes the focus.
  const { release } = keep()
  await show(v, '#open-dialog')
  await v.page.click('#dialog > .go')
  await asked()
  // Back from the overlay's entry is the page with the overlay closed: the page on its way is not given up,
  // as it is not when Back leads to another entry of the page on screen (a #hash).
  await v.page.evaluate(() => history.back())
  await v.page.waitForFunction(() => !history.state?.fyrqoLayer)
  expect(await v.where()).toEqual(before)
  release()
  await oneStep(v)
})

test('Back while the page chosen in a menu that closed is on its way leads to the page before, and the choice is given up', async () => {
  const v = await visit()
  const { release } = keep()
  await show(v, '#open-menu')
  await v.page.click('#menu > .go')
  await asked()
  // The menu closed on the click and its entry is left: Back is now what it is on any page.
  await v.page.waitForFunction(() => !history.state?.fyrqoLayer)
  await v.page.evaluate(() => history.back())
  await v.page.waitForFunction(() => location.pathname === '/')
  release()
  await quiet(v.page)
  // The menu's entry is still ahead, as after any menu that was closed: no entry was added or lost.
  const first: Where = { at: '/ Workflow', entries: 1, index: -1, layer: 0, open: [] }
  expect(await v.where()).toEqual(first)
  expect(await traverse(v, 'forward')).toEqual(before)
  expect(await traverse(v, 'back')).toEqual(first)
  expect(await v.page.evaluate(() => Reflect.get(window, 'e2eMark'))).toBe(1)
  await v.page.close()
})

test("a page fetched again while a dialog is open (refresh()) replaces the entry of the page, not the dialog's", async () => {
  const v = await visit()
  await show(v, '#open-dialog')
  await v.page.evaluate(() => {
    const shared: Shared = Reflect.get(globalThis, Symbol.for('fyrqo.navigation'))
    return shared.go(location.href, { type: 'code', replace: true })
  })
  await quiet(v.page)
  // The page's own entry, with the dialog closed; the dialog's is ahead, as after any dialog that was closed.
  expect(await v.where()).toEqual(before)
  expect(await v.page.evaluate(() => Reflect.get(window, 'e2eMark'))).toBe(1)
  await v.page.close()
})

/* What goes back with the page: a step over an overlay's entry is only made where nothing else would move. */

/** Puts a frame in the page, as an embedded map, video or preview is one. */
async function embed(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise((loaded) => {
        const frame = document.createElement('iframe')
        frame.onload = loaded
        frame.src = '/e2e/frame?1'
        document.body.append(frame)
      }),
  )
}

/** The frame goes on to its second address, adding a history entry (`assign`) or not (`replace`). */
async function moveFrame(page: Page, how: 'assign' | 'replace'): Promise<void> {
  await page.evaluate(
    (name) =>
      new Promise((loaded) => {
        const frame = document.querySelector('iframe')
        frame?.addEventListener('load', loaded, { once: true })
        frame?.contentWindow?.location[name]('/e2e/frame?2')
      }),
    how,
  )
}
const frameAt = (page: Page): Promise<string | undefined> =>
  page.evaluate(() => document.querySelector('iframe')?.contentWindow?.location.search)

/** The page the visit came from: one press of Back away, whatever was open in between. */
const first = { at: '/ Workflow', index: -1, layer: 0, open: [] }

for (const { name, id, button } of OVERLAYS)
  for (const how of ['replace', 'assign'] as const)
    test(`a frame that moved (${how}) while ${name} was open stays where it went when that closes`, async () => {
      const v = await visit()
      await embed(v.page)
      await show(v, button)
      await moveFrame(v.page, how)
      // The app closes it, as the item of a menu does.
      await v.page.evaluate((overlay) => {
        const el = document.getElementById(overlay)
        if (el instanceof HTMLDialogElement) el.close()
        else if (el instanceof HTMLDetailsElement) el.open = false
        else if (el?.hasAttribute('popover')) el.hidePopover()
        else {
          const link = el?.querySelector('a')
          link?.addEventListener('click', (e) => e.preventDefault(), { once: true })
          link?.click()
        }
      }, id)
      await quiet(v.page)
      expect(await frameAt(v.page)).toBe('?2')
      expect((await v.where()).open).toEqual([])
      if (how === 'assign') {
        // The entry the frame added is a step of its own.
        await v.page.evaluate(() => history.back())
        await v.page.waitForFunction(
          () => document.querySelector('iframe')?.contentWindow?.location.search === '?1',
        )
      }
      expect(await traverse(v, 'back')).toMatchObject(first)
      await v.page.close()
    })

test('a menu opened again and again on a page with a frame has one entry', async () => {
  const v = await visit()
  await embed(v.page)
  for (let i = 0; i < 3; i++) {
    await show(v, '#open-menu')
    await v.page.keyboard.press('Escape')
    await v.page.waitForFunction(() => !document.querySelector('#menu:popover-open'))
  }
  await quiet(v.page)
  expect(await v.where()).toMatchObject({ entries: 1, open: [] })
  expect(await traverse(v, 'back')).toMatchObject(first)
  await v.page.close()
})

for (const [what, link, there] of [
  ['another page', '#menu > .go', `${CHOSEN} Record 2`],
  ['a place on the page', '#menu > .place', '/overlays#place Overlays'],
] as const)
  test(`${what} chosen in a menu on a page with a frame: one press of Back away from where it was chosen`, async () => {
    const v = await visit()
    await embed(v.page)
    await show(v, '#open-menu')
    await v.page.click(link)
    await quiet(v.page)
    expect(await v.where()).toMatchObject({ at: there, layer: 0, open: [] })
    expect(await traverse(v, 'back')).toMatchObject({ at: '/overlays Overlays', open: [] })
    expect(await traverse(v, 'back')).toMatchObject(first)
    expect(await v.page.evaluate(() => Reflect.get(window, 'e2eMark'))).toBe(1)
    await v.page.close()
  })

test('Back closes a dialog in one press, also after a menu was opened and closed in it on a page with a frame', async () => {
  const v = await visit()
  await embed(v.page)
  await show(v, '#open-drawer')
  await show(v, '#open-drawer-menu', 2)
  await v.page.keyboard.press('Escape')
  await quiet(v.page)
  expect((await v.where()).open).toEqual(['drawer'])
  expect(await traverse(v, 'back')).toMatchObject({ at: '/overlays Overlays', layer: 0, open: [] })
  expect(await traverse(v, 'back')).toMatchObject(first)
  await v.page.close()
})

test('what is chosen in an open menu and written to the address stays there when the menu closes', async () => {
  const v = await visit()
  await show(v, '#open-menu')
  await v.page.evaluate(() => {
    const heard: string[] = []
    Reflect.set(window, 'e2eHeard', heard)
    addEventListener('popstate', () => heard.push(location.search))
    // As `searchParam()` writes it.
    history.replaceState(history.state, '', '?sort=name')
  })
  await v.page.keyboard.press('Escape')
  await quiet(v.page)
  // The page's own entry has it, and nothing on the page has seen the old address again.
  expect(await v.where()).toEqual(before)
  expect(new URL(v.page.url()).search).toBe('?sort=name')
  expect(await v.page.evaluate(() => Reflect.get(window, 'e2eHeard'))).toEqual(['?sort=name'])
  // Once more, now with nothing chosen.
  await show(v, '#open-menu')
  await v.page.keyboard.press('Escape')
  await quiet(v.page)
  expect(await v.where()).toEqual(before)
  expect(new URL(v.page.url()).search).toBe('?sort=name')
  expect(await traverse(v, 'back')).toMatchObject(first)
  await v.page.close()
})

test('Back closes a menu and loads nothing, also when the page was given another address before', async () => {
  const v = await visit()
  // As `searchParam()` writes it: the router is not told.
  await v.page.evaluate(() => history.replaceState(history.state, '', '?sort=name'))
  await show(v, '#open-menu')
  const asked: string[] = []
  v.page.on('request', (request) => asked.push(request.url()))
  expect(await traverse(v, 'back')).toEqual(before)
  expect(new URL(v.page.url()).search).toBe('?sort=name')
  expect(asked).toEqual([])
  await v.page.close()
})

test('a place chosen in a menu on the first page of a visit, with a frame in it, is not left again', async () => {
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } })
  await page.goto(`${origin}/overlays`)
  await page.waitForFunction(() => history.state?.fyrqo === 1)
  await page.waitForLoadState('networkidle')
  await embed(page)
  await page.click('#open-menu')
  await page.waitForFunction(() => history.state?.fyrqoLayer === 1)
  await page.click('#menu > .place')
  await quiet(page)
  expect(page.url()).toBe(`${origin}/overlays#place`)
  expect(await page.evaluate(() => document.querySelector(':target')?.id)).toBe('place')
  await page.evaluate(() => history.back())
  await quiet(page)
  expect(page.url()).toBe(`${origin}/overlays`)
  await page.close()
})

test('two entries back from a page with an open menu is the page before', async () => {
  const v = await visit()
  await show(v, '#open-menu')
  // As with a long press on the browser's Back button.
  await v.page.evaluate(() => history.go(-2))
  await quiet(v.page)
  expect(await v.where()).toMatchObject(first)
  await v.page.close()
})
