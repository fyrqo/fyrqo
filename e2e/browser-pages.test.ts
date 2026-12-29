/**
 * End-to-end: what a person notices when they go from page to page with client navigation, in a real browser: where
 * the page is scrolled to and what has the focus, files, what the browser keeps, and what others put on the page.
 */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test'
import { type Browser, chromium, type Page } from 'playwright-core'
import { nodeFiles } from '../packages/fyrqo/src/serve/files.ts'
import { serveStatic } from '../packages/fyrqo/src/serve/index.ts'
import { buildApp, linkFyrqo, projects } from '../packages/fyrqo/test/cli/fixtures/app.ts'

// Longer than the waits on a page: those say what is missing, and a test that runs out of time ends the browser.
setDefaultTimeout(30_000)

const apps = projects()
let server: ReturnType<typeof Bun.serve> | undefined
let browser: Browser
/** What the app's file did, by name: how often it was asked for, how often that was given up, and how to end it. */
const files = { asked: 0, stopped: 0, end: (): void => {} }
Reflect.set(globalThis, 'e2eFiles', files)

const app = {
  'fyrqo.config.ts': `import { sessions } from 'fyrqo/plugins'
  export default {
    navigation: { mode: 'client', viewTransition: false, showAfter: 50 },
    elements: Object.fromEntries(
      ['x-note', 'x-field', 'x-dialog', 'x-panel', 'x-late'].map((tag) => [tag, { load: './src/elements.ts', when: 'load' }]),
    ),
    plugins: [sessions()],
  }`,
  'public/favicon.ico': '',
  // Elements as a component library has them: what they show is drawn a moment after they hear of it.
  'src/elements.ts': `class Note extends HTMLElement {}
  class Field extends HTMLElement {
    static formAssociated = true
    static observedAttributes = ['error']
    #internals = this.attachInternals()
    constructor() {
      super()
      this.attachShadow({ mode: 'open' }).innerHTML = '<input><p></p>'
      this.shadowRoot.querySelector('input').addEventListener('input', (e) => this.#internals.setFormValue(e.target.value))
    }
    async attributeChangedCallback(name, _, value) {
      await null
      await null
      this.shadowRoot.querySelector('p').textContent = value
      this.shadowRoot.querySelector('input').setAttribute('aria-invalid', String(value !== null))
    }
  }
  class Dialog extends HTMLElement {
    constructor() {
      super()
      this.attachShadow({ mode: 'open' }).innerHTML = '<dialog><slot></slot></dialog>'
    }
    show() { this.shadowRoot.querySelector('dialog').showModal() }
    get shown() { return this.shadowRoot.querySelector('dialog').open }
  }
  // One with a shadow root that the server wrote, which it changes as it starts.
  class Panel extends HTMLElement {
    connectedCallback() {
      globalThis.e2ePanels = (globalThis.e2ePanels ?? 0) + 1
      this.shadowRoot.querySelector('p').textContent = 'started'
    }
  }
  // One that has its height a moment after it is on the page.
  class Late extends HTMLElement {
    async connectedCallback() {
      await null
      await null
      this.style.cssText = 'display:block;height:60px'
    }
  }
  customElements.define('x-late', Late)
  customElements.define('x-panel', Panel)
  customElements.define('x-note', Note)
  customElements.define('x-field', Field)
  customElements.define('x-dialog', Dialog)`,
  'src/routes/+layout.tsx': `import { Bag } from '../components/Bag.tsx'
  export default (props) => <><header><a id="home" href="/">Home</a><Bag client:load /></header><main>{props.children}</main></>`,
  'src/routes/tall/+page.tsx': `export const head = { title: 'Tall' }
  export default () => <><h1>Tall</h1><x-late></x-late><p style="height:3000px"></p><p id="mark">Mark</p></>`,
  'src/routes/+page.tsx': `export default () => <><h1>Home</h1>
    <a id="to-file" href="/file">Report</a><form method="post" action="/file"><button id="make">Make a report</button></form></>`,
  // A file under a name with letters outside of ASCII. It ends when the test says so. (Of a type that a browser takes
  // as it is: of a plain text it waits for the first kilobyte, to see what it is.)
  'src/routes/file/+server.ts': `const file = (ctx) => {
    const files = globalThis.e2eFiles
    files.asked++
    const body = new ReadableStream({
      start(out) {
        out.enqueue(new TextEncoder().encode('one '))
        const end = () => { try { out.enqueue(new TextEncoder().encode('two')); out.close() } catch {} }
        files.end = end
      },
      cancel() { files.stopped++ },
    })
    return new Response(body, { headers: { 'content-type': 'text/csv', 'content-disposition': "attachment; filename=\\"resume.csv\\"; filename*=UTF-8''r%C3%A9sum%C3%A9.csv" } })
  }
  export const GET = file
  export const POST = file`,
  // An app shell with a scroll area of its own around the page.
  'src/routes/area/+layout.tsx': `export default (props) => <div id="area" style="block-size:300px;overflow:auto">{props.children}</div>`,
  'src/routes/area/start/+page.tsx': `export default () => <><h1>Start</h1><x-note>start</x-note>
    <div style="block-size:900px" /><a id="to-there" href="/area/long#there">There</a> <a id="to-long" href="/area/long">Long</a><div style="block-size:2000px" /></>`,
  'src/routes/area/long/+page.tsx': `export default () => <><h1>Long</h1><x-note>long</x-note>
    <div style="block-size:2000px" /><h2 id="there">There</h2><div style="block-size:2000px" /></>`,
  'src/routes/area/form/+page.tsx': `export const action = () => ({ error: true })
  export default (props) => <><h1>Form</h1><x-note>{props.form ? 'again' : 'form'}</x-note><form method="post">
    <button id="send">Send</button><div style="block-size:1500px" /><input name="zip" aria-invalid={props.form ? 'true' : undefined} /></form><div style="block-size:900px" /></>`,
  // Pages that are longer than the window.
  'src/routes/long/a/+page.tsx': `export default () => <><h1>A</h1><a href="/">First on A</a><div style="block-size:1500px" />
    <a id="low" href="/long/b">Low on A</a> <a id="low-section" href="/long/b#section">Section of B</a> <a href="/">After low</a><div style="block-size:1500px" /></>`,
  'src/routes/long/b/+page.tsx': `export default () => <><h1>B</h1><a href="/">First on B</a><div style="block-size:1500px" />
    <section id="section"><h2>Section</h2><a href="/">In the section</a></section><div style="block-size:1500px" /></>`,
  // Shadow roots that the server writes.
  'src/routes/card/[id]/+page.tsx': `export default ({ params }) => <><h1>Card {params.id}</h1>
    <section class="card"><template shadowrootmode="open"><p>shadow {params.id}</p><slot /></template><b>light {params.id}</b></section>
    <section class="same"><template shadowrootmode="open"><p>the same</p></template></section></>`,
  // An element around the page, with a part that comes later than the rest.
  'src/routes/shell/+layout.tsx': `import { Await, Suspense } from 'fyrqo'
  import { defer, sleep } from 'fyrqo/server'
  export const loader = () => ({ who: defer(sleep(50, 'Ann')) })
  export default (props) => <x-note class="shell"><nav><Suspense fallback={<i>...</i>}>
    <Await value={props.data.who}>{(name) => <b id="who">{name}</b>}</Await></Suspense></nav>{props.children}</x-note>`,
  'src/routes/shell/[name]/+page.tsx': `export default ({ params }) => <h1>Shell {params.name}</h1>`,
  'src/routes/panel/+layout.tsx': `export default (props) => <><a id="to-panel" href="/panel/b#panel">To the panel</a>
    <x-panel id="panel"><template shadowrootmode="open"><p>from the server</p><button>Inside</button><a href="/long/a">Out</a><slot /></template>
    {props.children}</x-panel></>`,
  'src/routes/panel/[name]/+page.tsx': `export default ({ params }) => <h1>Panel {params.name}</h1>`,
  // An island that adds styles, and moves a part of itself to the end of the page, as it starts.
  'src/components/Menu.tsx': `import { onMount, signal } from 'fyrqo'
  export function Menu() {
    const opened = signal(0)
    onMount(() => {
      document.head.append(Object.assign(document.createElement('style'), { id: 'menu-styles' }))
      document.body.append(document.getElementById('menu'))
    })
    return <nav><button id="open-menu" onClick={() => opened.value++}>Menu</button><p id="menu">Opened {opened.value}</p></nav>
  }`,
  'src/routes/menu/+layout.tsx': `import { Menu } from '../../components/Menu.tsx'
  export default (props) => <><Menu client:load />{props.children}</>`,
  'src/routes/menu/[name]/+page.tsx': `export default ({ params }) => <h1>Menu {params.name}</h1>`,
  // Two frames, in the order the address says.
  'src/routes/frames/[order]/+page.tsx': `export default ({ params }) => <><h1>Frames {params.order}</h1>
    <div id="frames">{params.order.split('').map((name) => <iframe id={name} title={name} srcdoc={'<p>' + name + '</p>'} />)}</div></>`,
  'src/routes/refused/+page.tsx': `export const action = () => ({ error: 'Not an address' })
  export default (props) => <><h1>Refused</h1><form method="post"><x-field name="email" error={props.form?.error}></x-field>
    <div style="block-size:1500px" /><button id="send">Send</button></form></>`,
  // A form in a dialog that a custom element holds in its shadow root.
  'src/routes/notes/+page.tsx': `import { redirect } from 'fyrqo/server'
  const notes = []
  export const loader = () => ({ notes })
  export async function action(ctx) {
    const note = (await ctx.request.formData()).get('note')
    if (!note) return { error: 'Write something' }
    notes.push(note)
    return redirect('/notes')
  }
  export default (props) => <><h1>Notes</h1><ul>{props.data.notes.map((n) => <li>{n}</li>)}</ul>
    <x-dialog><form method="post"><input name="note" aria-invalid={props.form ? 'true' : undefined} /><button id="save">Save</button></form></x-dialog></>`,
  // A shop: how many things are in the bag is in the session, and a price comes from the page.
  'src/stores/bag.ts': `import { signal } from 'fyrqo'
  import { defineStore } from 'fyrqo/store'
  export const bag = defineStore('bag', () => ({ count: signal(0) }), { scope: 'session' })`,
  'src/components/Bag.tsx': `import { useStore } from 'fyrqo/store'
  import { bag } from '../stores/bag.ts'
  export function Bag() {
    const { count } = useStore(bag)
    return <button id="bag" onClick={() => count.value++}>Bag: {count.value}</button>
  }`,
  'src/components/Price.tsx': `import { resource } from 'fyrqo/store'
  export function Price(props) {
    const price = resource(() => new Promise(() => {}), { key: ['price'], initial: props.price, staleTime: 60_000 })
    return <output id="price">{price.data.value}</output>
  }`,
  'src/routes/shop/+page.tsx': `import { useStore } from 'fyrqo/store'
  import { redirect } from 'fyrqo/server'
  import { Price } from '../../components/Price.tsx'
  import { bag } from '../../stores/bag.ts'
  let price = 100
  export const loader = () => ({ price })
  export async function action(ctx) {
    const to = (await ctx.request.formData()).get('price')
    if (to) price = Number(to)
    else useStore(bag).count.value++
    return redirect('/shop')
  }
  export default (props) => <><h1>Shop</h1><Price client:load price={props.data.price} />
    <form method="post"><button id="add">Add</button></form><form method="post"><input name="price" /><button id="set">Set the price</button></form></>`,
  // The same page for every visitor.
  'src/routes/news/+page.tsx': `export const revalidate = 60
  export default () => <h1>News</h1>`,
  // Who is signed in, and what the browser keeps for them.
  'src/components/Orders.tsx': `import { resource } from 'fyrqo/store'
  export function Orders() {
    const orders = resource(async () => (await fetch('/api/orders')).text(), { key: ['orders'], cacheKey: 'orders', staleTime: 60_000 })
    return <output id="orders">{orders.data.value}</output>
  }`,
  'src/routes/api/orders/+server.ts': `export const GET = (ctx) => new Response('orders of ' + ctx.session.get('user'))`,
  'src/routes/sign/+page.tsx': `import { redirect } from 'fyrqo/server'
  import { Orders } from '../../components/Orders.tsx'
  export const loader = (ctx) => ({ user: ctx.session.get('user') })
  export async function action(ctx) {
    const user = (await ctx.request.formData()).get('user')
    if (!user) ctx.session.destroy()
    else {
      await ctx.session.regenerate()
      ctx.session.set('user', user)
    }
    return redirect('/sign')
  }
  export default (props) => <><h1>{props.data.user ?? 'nobody'}</h1>{props.data.user ? <Orders client:load /> : null}
    <form method="post"><input name="user" /><button id="sign">Go</button></form></>`,
}

beforeAll(async () => {
  process.env.SESSION_SECRET ??= 'a key for the tests that is long enough'
  const { serverEntry, clientDir: dir, headers } = await buildApp(linkFyrqo(apps.create(app)))
  const { handler }: { handler: (r: Request) => Promise<Response> } = await import(serverEntry)
  server = Bun.serve({
    port: 0,
    fetch: async (request) =>
      (await serveStatic(request, { dir, headers }, nodeFiles)) ?? handler(request),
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

/** Opens `path` once the router and the islands run. A value on `window` tells a page change from a load. */
async function open(path: string): Promise<Page> {
  const page = await browser.newPage({
    baseURL: `http://localhost:${server?.port}`,
    viewport: { width: 800, height: 600 },
  })
  page.setDefaultTimeout(5000)
  await page.goto(path)
  await page.waitForFunction(() => history.state?.fyrqo === 1)
  await page.waitForLoadState('networkidle')
  await mark(page)
  return page
}
const mark = (page: Page): Promise<unknown> =>
  page.evaluate(() => Reflect.set(window, 'e2eMark', 1))
/** Whether the page on screen came in place, not by a load. */
const inPlace = (page: Page): Promise<boolean> =>
  page.evaluate(() => Reflect.get(window, 'e2eMark') === 1)

/** Runs `act`, waits for the page with this heading, and until what follows a page change is over. */
async function arrive(page: Page, title: string, act: () => Promise<unknown>): Promise<void> {
  await act()
  await page.waitForFunction((text) => document.querySelector('h1')?.textContent === text, title)
  await page.waitForFunction(() => !document.documentElement.dataset.nav)
  // The frames in which positions are put back.
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  )
}
/** Follows a link that stands outside of what the pages have. */
const follow = (page: Page, path: string, title: string): Promise<void> =>
  arrive(page, title, () =>
    page.evaluate((href) => {
      const a = document.createElement('a')
      a.href = href
      document.querySelector('main')?.append(a)
      a.click()
    }, path),
  )
/** What has the focus, and where the window is scrolled to. */
const focus = (page: Page): Promise<[string | undefined, number]> =>
  page.evaluate(() => [document.activeElement?.textContent?.trim(), Math.round(scrollY)])
const area = (page: Page): Promise<number> =>
  page.evaluate(() => document.getElementById('area')?.scrollTop ?? -1)
/** Where an element is in its scroll area, from its top edge. */
const inArea = (page: Page, selector: string): Promise<number> =>
  page.evaluate((selector) => {
    const [box, el] = ['#area', selector].map((s) =>
      document.querySelector(s)?.getBoundingClientRect(),
    )
    return Math.round((el?.top ?? 0) - (box?.top ?? 0))
  }, selector)

test('a page with a scroll area of its own opens where the link, the answer or the app says', async () => {
  const page = await open('/area/start')
  await arrive(page, 'Long', () => page.click('#to-there'))
  expect(await inArea(page, '#there')).toBeLessThan(5)
  await page.goto('/area/form')
  await page.waitForFunction(() => history.state?.fyrqo === 1)
  await arrive(page, 'Form', async () => {
    await page.click('#send')
    await page.waitForSelector('[aria-invalid]')
  })
  const field = await inArea(page, '[name=zip]')
  expect(field > 0 && field < 300).toBe(true)
  // The app itself, once the page is there.
  await page.goto('/area/start')
  await page.waitForFunction(() => history.state?.fyrqo === 1)
  await page.evaluate(() =>
    document.addEventListener('fyrqo:navigate-end', () =>
      document.getElementById('area')?.scrollTo(0, 0),
    ),
  )
  await arrive(page, 'Long', () => page.click('#to-long'))
  expect(await area(page)).toBe(0)
  await page.close()
})

test('Back opens the page where it was left, below an element that is drawn a moment after it is there', async () => {
  const page = await open('/tall')
  await page.waitForFunction(() => document.querySelector('x-late')?.clientHeight === 60)
  await page.evaluate(() => scrollTo(0, 700))
  const at = () =>
    page.evaluate(() => [
      Math.round(scrollY),
      document.querySelector('#mark')?.getBoundingClientRect().top,
    ])
  const left = await at()
  expect(left[0]).toBe(700)
  await arrive(page, 'Home', () => page.evaluate(() => document.getElementById('home')?.click()))
  // What a visitor sees in each frame since the page changed.
  await page.evaluate(() => {
    const seen: number[] = []
    const look = (): void => {
      if (document.querySelector('#mark')) seen.push(Math.round(scrollY))
      if (seen.length < 5) requestAnimationFrame(look)
    }
    new MutationObserver((_, all) => {
      if (!document.querySelector('#mark')) return
      all.disconnect()
      // After what is set in the frame that shows the page.
      requestAnimationFrame(() => queueMicrotask(() => setTimeout(look)))
    }).observe(document.body, { childList: true, subtree: true })
    Reflect.set(window, 'seen', seen)
  })
  await arrive(page, 'Tall', () => page.goBack())
  await page.waitForFunction(() => Reflect.get(window, 'seen').length === 5)
  expect(await page.evaluate(() => Reflect.get(window, 'seen'))).toEqual(Array(5).fill(700))
  expect(await at()).toEqual(left)
  await page.close()
})

test('Tab goes on from the section a link leads to, and after Back from the link that was used', async () => {
  const page = await open('/long/a')
  await page.focus('#low-section')
  await arrive(page, 'B', () => page.keyboard.press('Enter'))
  const [, there] = await focus(page)
  expect(there).toBeGreaterThan(1000)
  await page.keyboard.press('Tab')
  expect(await focus(page)).toEqual(['In the section', there])
  await arrive(page, 'A', () => page.goBack())
  const [link, back] = await focus(page)
  expect([link, back > 1000]).toEqual(['Section of B', true])
  await page.keyboard.press('Tab')
  expect(await focus(page)).toEqual(['After low', back])
  // Forward again: what had the focus there.
  await arrive(page, 'B', () => page.goForward())
  expect(await focus(page)).toEqual(['In the section', there])
  // A page that is opened starts at its heading, also the one after that, whose heading is the same element.
  for (const name of ['A', 'B', 'A']) {
    await follow(page, `/long/${name.toLowerCase()}`, name)
    await page.waitForTimeout(50)
    expect(await focus(page)).toEqual([name, 0])
  }
  await page.close()
})

test('a section that is a custom element gets the focus, and what is in it can be reached with Tab', async () => {
  const page = await open('/panel/a')
  /** What has the focus: the element, and what in its shadow root has it. */
  const focused = () =>
    page.evaluate(() => {
      const el = document.activeElement
      return [el?.id, el?.shadowRoot?.activeElement?.textContent]
    })
  await page.focus('#to-panel')
  await arrive(page, 'Panel b', () => page.keyboard.press('Enter'))
  expect(await focused()).toEqual(['panel', undefined])
  await page.keyboard.press('Tab')
  expect(await focused()).toEqual(['panel', 'Inside'])
  // Later, from outside of it.
  await page.focus('#to-panel')
  await page.keyboard.press('Tab')
  expect(await focused()).toEqual(['panel', 'Inside'])
  // A link in its shadow root is the element's to the page, also after Back.
  await page.keyboard.press('Tab')
  await arrive(page, 'A', () => page.keyboard.press('Enter'))
  await arrive(page, 'Panel b', () => page.goBack())
  expect(await focused()).toEqual(['panel', undefined])
  await page.close()
})

test('a link to a file is a download of the browser: the page stays, with the name the server gives', async () => {
  const page = await open('/')
  const events = await page.evaluateHandle(() => {
    const seen: string[] = []
    for (const name of ['start', 'end', 'cancel', 'error'])
      document.addEventListener(`fyrqo:navigate-${name}`, () => seen.push(name))
    return seen
  })
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.evaluate(() => document.getElementById('to-file')?.click()),
  ])
  // It has only begun.
  expect(download.suggestedFilename()).toBe('résumé.csv')
  expect(await page.textContent('h1')).toBe('Home')
  expect(await page.evaluate(() => document.documentElement.dataset.nav)).toBeUndefined()
  expect(await events.jsonValue()).toEqual(['start', 'cancel'])
  files.end()
  expect(await download.failure()).toBeNull()
  // One that a form asks for has its name too.
  const [made] = await Promise.all([
    page.waitForEvent('download'),
    (async () => {
      const { asked } = files
      await page.click('#make')
      while (files.asked === asked) await Bun.sleep(5)
      files.end()
    })(),
  ])
  expect(made.suggestedFilename()).toBe('résumé.csv')
  expect(await inPlace(page)).toBe(true)
  await page.close()
})

test('a file is not fetched ahead: its request ends with the first word of the answer', async () => {
  const page = await open('/')
  const before = { ...files }
  await page.hover('#to-file')
  for (let i = 0; files.stopped === before.stopped && i < 100; i++) await Bun.sleep(20)
  expect([files.asked, files.stopped]).toEqual([before.asked + 1, before.stopped + 1])
  // It is known now: pointed at again, nothing is asked for, and a click is the browser's.
  await page.hover('#home')
  await page.hover('#to-file')
  await page.waitForTimeout(150)
  expect(files.asked).toBe(before.asked + 1)
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#to-file')])
  files.end()
  expect(download.suggestedFilename()).toBe('résumé.csv')
  expect(files.asked).toBe(before.asked + 2)
  await page.close()
})

test('a shadow root that the server wrote is that of the page that is open', async () => {
  const page = await open('/card/1')
  const shown = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('.card, .same')].map((el) => [
        el.shadowRoot?.querySelector('p')?.textContent,
        el.innerHTML,
      ]),
    )
  const same = await page.$('.same')
  for (const id of ['2', '3']) {
    await follow(page, `/card/${id}`, `Card ${id}`)
    expect(await shown()).toEqual([
      [`shadow ${id}`, `<b>light ${id}</b>`],
      ['the same', ''],
    ])
  }
  expect(await page.evaluate((el) => el === document.querySelector('.same'), same)).toBe(true)
  // Also where the page before had none.
  await follow(page, '/', 'Home')
  await follow(page, '/card/4', 'Card 4')
  expect(await shown()).toEqual([
    ['shadow 4', '<b>light 4</b>'],
    ['the same', ''],
  ])
  expect(await inPlace(page)).toBe(true)
  await page.close()
})

test('an element of the layout stays, also with a part in it that came after the rest of the page', async () => {
  const page = await open('/shell/a')
  await page.waitForSelector('#who')
  const shell = await page.$('.shell')
  await follow(page, '/shell/b', 'Shell b')
  expect(await page.evaluate((el) => el === document.querySelector('.shell'), shell)).toBe(true)
  expect(await page.textContent('nav')).toBe('Ann')
  await page.close()
})

test('an element of the layout stays that changed the shadow root which the server wrote for it', async () => {
  const page = await open('/panel/a')
  const panel = await page.$('#panel')
  for (const name of ['b', 'c']) {
    await follow(page, `/panel/${name}`, `Panel ${name}`)
    expect(
      await page.evaluate(
        (el) => [
          el === document.getElementById('panel'),
          Reflect.get(window, 'e2ePanels'),
          el?.shadowRoot?.querySelector('p')?.textContent,
        ],
        panel,
      ),
    ).toEqual([true, 1, 'started'])
  }
  await page.close()
})

test('frames that change their places go on', async () => {
  const page = await open('/frames/abc')
  await page.evaluate(() => {
    for (const frame of document.querySelectorAll('iframe'))
      if (frame.contentWindow) Reflect.set(frame.contentWindow, 'e2eMark', frame.id)
  })
  await follow(page, '/frames/cab', 'Frames cab')
  expect(
    await page.evaluate(() =>
      [...document.querySelectorAll('iframe')].map(
        (frame) => frame.contentWindow && Reflect.get(frame.contentWindow, 'e2eMark'),
      ),
    ),
  ).toEqual(['c', 'a', 'b'])
  await page.close()
})

test('what other scripts put on the page stays: elements, styles, and what they set on the body', async () => {
  const page = await open('/long/a')
  await page.evaluate(() => {
    const { body, head } = document
    const chat = document.createElement('div')
    chat.id = 'chat'
    chat.innerHTML = '<iframe title="Chat" srcdoc="chat"></iframe>'
    body.append(chat)
    // (Before everything else, as a payment script does.)
    body.prepend(Object.assign(document.createElement('iframe'), { id: 'pay', title: 'pay' }))
    head.append(Object.assign(document.createElement('style'), { id: 'tips', textContent: 'p{}' }))
    body.classList.add('modal-ready')
    body.dataset.theme = 'dark'
    body.style.setProperty('--chat', '1')
    for (const frame of document.querySelectorAll('iframe'))
      if (frame.contentWindow) Reflect.set(frame.contentWindow, 'e2eMark', frame.title)
  })
  await page.waitForTimeout(100)
  await page.evaluate(() => {
    for (const frame of document.querySelectorAll('iframe'))
      if (frame.contentWindow) Reflect.set(frame.contentWindow, 'e2eMark', frame.title)
  })
  const kept = () =>
    page.evaluate(() => [
      [...document.querySelectorAll('#chat, #pay, #tips')].map((el) => el.id),
      [...document.querySelectorAll('iframe')].map(
        (frame) => frame.contentWindow && Reflect.get(frame.contentWindow, 'e2eMark'),
      ),
      document.body.className,
      document.body.dataset.theme,
      document.body.getAttribute('style'),
      document.querySelectorAll('header').length,
    ])
  const all = [['tips', 'pay', 'chat'], ['pay', 'Chat'], 'modal-ready', 'dark', '--chat: 1;', 1]
  expect(await kept()).toEqual(all)
  for (const [path, title] of [
    ['/long/b', 'B'],
    ['/card/1', 'Card 1'],
    ['/long/a', 'A'],
  ] as const) {
    await follow(page, path, title)
    expect(await kept()).toEqual(all)
  }
  expect(await inPlace(page)).toBe(true)
  await page.close()
})

test('what an island of a layout added or moved stays with it, also when it was faster than the router', async () => {
  const page = await browser.newPage({ baseURL: `http://localhost:${server?.port}` })
  page.setDefaultTimeout(5000)
  // The router comes last, as it can on a slow network.
  const started = Promise.withResolvers<void>()
  await page.route(/fyrqo-router/, async (route) => {
    await started.promise
    await route.continue()
  })
  await page.goto('/menu/a', { waitUntil: 'commit' })
  await page.waitForSelector('body > #menu')
  started.resolve()
  await page.waitForFunction(() => history.state?.fyrqo === 1)
  await mark(page)
  const menus = () =>
    page.evaluate(() => [
      document.querySelectorAll('#menu-styles').length,
      ...[...document.querySelectorAll('#menu')].map((el) => el.textContent),
    ])
  for (const [i, name] of ['b', 'c'].entries()) {
    await follow(page, `/menu/${name}`, `Menu ${name}`)
    await page.click('#open-menu')
    expect(await menus()).toEqual([1, `Opened ${i + 1}`])
  }
  // Without its layout the menu is gone. The styles are for the island to take away.
  await follow(page, '/long/a', 'A')
  expect(await menus()).toEqual([1])
  expect(await inPlace(page)).toBe(true)
  await page.close()
})

test('a refused form leads to the wrong field, with what was typed in it, also in the field of a component library', async () => {
  const page = await open('/refused')
  await page.locator('x-field input').fill('ada@')
  await page.click('#send')
  await page.waitForFunction(
    () => document.querySelector('x-field')?.shadowRoot?.textContent === 'Not an address',
  )
  await page.waitForFunction(() => !document.documentElement.dataset.nav)
  const field = () =>
    page.evaluate(() => {
      const input = document.querySelector('x-field')?.shadowRoot?.querySelector('input')
      const top = input?.getBoundingClientRect().top ?? -1
      const focused = document.activeElement?.shadowRoot?.activeElement === input
      return [input?.value, focused, top >= 0 && top < 600]
    })
  expect(await field()).toEqual(['ada@', true, true])
  await page.close()
})

test('a form in a dialog closes it when it was taken, and leaves it open with the wrong field when not', async () => {
  const page = await open('/notes')
  const shown = () =>
    page.evaluate(() => Reflect.get(document.querySelector('x-dialog') ?? {}, 'shown'))
  await page.evaluate(() =>
    Reflect.get(document.querySelector('x-dialog') ?? {}, 'show').call(
      document.querySelector('x-dialog'),
    ),
  )
  await page.click('#save')
  await page.waitForSelector('[aria-invalid]')
  expect(await shown()).toBe(true)
  // The focus follows a moment after the mark, as the field of a component library is drawn by then.
  await page.waitForFunction(() => document.activeElement?.getAttribute('name') === 'note')
  await page.fill('[name=note]', 'Buy milk')
  await page.click('#save')
  await page.waitForSelector('li')
  expect(await page.locator('li').allTextContents()).toEqual(['Buy milk'])
  expect(await shown()).toBe(false)
  await page.close()
})

test('what an action changed in the session is what the page shows, and so is the new data of the page', async () => {
  const page = await open('/shop')
  const shown = () => page.locator('#bag, #price').allTextContents()
  expect(await shown()).toEqual(['Bag: 0', '100'])
  const bag = await page.$('#bag')
  for (const count of [1, 2]) {
    await page.click('#add')
    await page.waitForFunction(
      (n) => document.getElementById('bag')?.textContent === `Bag: ${n}`,
      count,
    )
  }
  // A page that is made for everybody knows nothing of this visitor's bag.
  await follow(page, '/news', 'News')
  expect(await page.textContent('#bag')).toBe('Bag: 2')
  await follow(page, '/shop', 'Shop')
  // What the visitor changed here stays until the server has something else to say.
  await page.click('#bag')
  await follow(page, '/', 'Home')
  await follow(page, '/shop', 'Shop')
  expect(await shown()).toEqual(['Bag: 3', '100'])
  await page.fill('[name=price]', '80')
  await page.click('#set')
  await page.waitForFunction(() => document.getElementById('price')?.textContent === '80')
  expect(await page.evaluate((el) => el === document.getElementById('bag'), bag)).toBe(true)
  await follow(page, '/', 'Home')
  await follow(page, '/shop', 'Shop')
  await page.waitForFunction(() => document.getElementById('price')?.textContent === '80')
  await page.close()
})

test('when the session ends or another begins, nothing that the browser kept for it is shown', async () => {
  const page = await open('/sign')
  const sign = async (user: string, title = user): Promise<void> => {
    await page.fill('[name=user]', user)
    await arrive(page, title, () => page.click('#sign'))
    await page.waitForLoadState('networkidle')
  }
  const kept = () =>
    page.evaluate(() => Object.values({ ...sessionStorage }).filter((v) => v.includes('orders of')))
  await sign('ann')
  await page.waitForFunction(
    () => document.getElementById('orders')?.textContent === 'orders of ann',
  )
  await sign('', 'nobody')
  expect(await kept()).toEqual([])
  await sign('bob')
  await page.waitForFunction(
    () => document.getElementById('orders')?.textContent === 'orders of bob',
  )
  // One who signs in over the other.
  await sign('eve')
  await page.waitForFunction(
    () => document.getElementById('orders')?.textContent === 'orders of eve',
  )
  await page.close()
})
