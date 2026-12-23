/**
 * End-to-end: an app with the strict preset (Trusted Types, Subresource Integrity, hashes) and client navigation, as
 * a new app has them, with and without a nonce. Every kind of page opens in place from every kind, by a link and
 * after a form, and works there; the browser reports nothing. What the policy of a page refuses does not run.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { type Browser, chromium, type Page } from 'playwright-core'
import { bunFiles } from '../packages/fyrqo/src/serve/hosts/bun.ts'
import { serveStatic } from '../packages/fyrqo/src/serve/index.ts'
import { buildApp, linkFyrqo, projects } from '../packages/fyrqo/test/cli/fixtures/app.ts'

const apps = projects()
const servers: ReturnType<typeof Bun.serve>[] = []
let browser: Browser

const DATA = { name: 'Lamp & <b>desk</b>', price: '12 €' }

const fixture = {
  'public/favicon.ico': '',
  'public/widget.js': 'window.widgets = (window.widgets ?? 0) + 1\n',
  'src/components/Counter.tsx': `import { signal } from 'fyrqo'
  export function Counter(props) {
    const n = signal(0)
    return <button class="count" onClick={() => n.value++}>{props.name} {n.value}</button>
  }`,
  'src/stores/cart.ts': `import { signal } from 'fyrqo'
  import { defineStore } from 'fyrqo/store'
  export const cart = defineStore('cart', () => ({ items: signal([]) }))`,
  'src/components/Cart.tsx': `import { useStore } from 'fyrqo/store'
  import { cart } from '../stores/cart.ts'
  export function Cart() {
    const { items } = useStore(cart)
    return <button class="cart" onClick={() => { items.value = [...items.value, 'cup'] }}>{items.value.join(' ')}</button>
  }`,
  'src/routes/+layout.tsx': `export default function Layout(props) {
    return <><header><a href="/plain/1">Home</a></header><main>{props.children}</main></>
  }`,
  'src/routes/plain/[id]/+page.tsx': `export default (props) => <><h1>plain {props.params.id}</h1><p>Only text.</p></>`,
  'src/routes/island/[id]/+page.tsx': `import { Counter } from '../../../components/Counter.tsx'
  export default (props) => <><h1>island {props.params.id}</h1><Counter client:load name={props.params.id} /></>`,
  'src/routes/stream/[id]/+page.tsx': `import { Await, Suspense } from 'fyrqo'
  import { defer, sleep } from 'fyrqo/server'
  import { Counter } from '../../../components/Counter.tsx'
  export const loader = (ctx) => ({ late: defer(sleep(30, 'late ' + ctx.params.id)) })
  export default (props) => <><h1>stream {props.params.id}</h1><Suspense fallback={<p>wait</p>}><Await value={props.data.late}>
    {(text) => <><p class="late">{text}</p><Counter client:load name={text} /></>}</Await></Suspense></>`,
  'src/routes/data/[id]/+page.tsx': `const data = ${JSON.stringify(DATA)}
  export default (props) => <><h1>data {props.params.id}</h1>
    <script type="application/ld+json">{JSON.stringify({ id: props.params.id, ...data })}</script>
    <script type="application/json" id="rows">{JSON.stringify([props.params.id])}</script></>`,
  'src/routes/store/[id]/+page.tsx': `import { useStore } from 'fyrqo/store'
  import { Cart } from '../../../components/Cart.tsx'
  import { cart } from '../../../stores/cart.ts'
  export const loader = (ctx) => { useStore(cart).items.value = ['pen']; return {} }
  export default (props) => <><h1>store {props.params.id}</h1><Cart client:load /></>`,
  'src/routes/script/[id]/+page.tsx': `export const loader = (ctx) => ({ nonce: ctx.nonce })
  export default (props) => <><h1>script {props.params.id}</h1><script src={'/widget.js?' + props.params.id} nonce={props.data.nonce} /></>`,
  // The same script without the nonce, and an attribute that no script may write where Trusted Types are on.
  'src/routes/loose/[id]/+page.tsx': `export default (props) => <><h1>loose {props.params.id}</h1><script src={'/widget.js?' + props.params.id} /></>`,
  'src/routes/handler/[id]/+page.tsx': `export default (props) => <><h1>handler {props.params.id}</h1><p onclick={'void ' + props.params.id}>Press</p></>`,
  // An address of the app that leads out of it, as one that begins a payment does.
  'src/routes/leave/+server.ts': `import { redirect } from 'fyrqo/server'
  export const GET = (ctx) => redirect(ctx.url.searchParams.get('to'), 303)`,
  // A form that goes on to any page, or answers with one.
  'src/routes/order/+page.tsx': `import { redirect } from 'fyrqo/server'
  import { Counter } from '../../components/Counter.tsx'
  let orders = 0
  export const loader = () => ({ orders })
  export async function action(ctx) {
    orders++
    const form = await ctx.request.formData()
    const next = form.get('next')
    if (next) throw redirect(next, 303)
    return { placed: orders }
  }
  export default (props) => <><h1>order</h1>
    {props.form ? <><script type="application/ld+json">{'{"placed":true}'}</script><p id="placed">placed</p><Counter client:load name="again" /></> : null}
    <form method="post"><input name="next" /><button id="send">Order</button></form><output>{props.data.orders}</output></>`,
}

const KINDS = ['plain', 'island', 'stream', 'data', 'store', 'script'] as const
type Kind = (typeof KINDS)[number]

const CLIENT = `navigation: { mode: 'client', prefetch: 'none', viewTransition: false }`
const DYNAMIC = `cspNonce: true, csp: { 'script-src': ["'strict-dynamic'"] }`

/** Starts an app with the strict preset and these options of it: its address. */
async function serve(
  security: string,
  options = CLIENT,
  files: object = fixture,
  plugins = '',
): Promise<string> {
  const config = `import { apiDocs, openapi, securityHeaders } from 'fyrqo/plugins'
    export default {
      ${options},
      plugins: [securityHeaders({ preset: 'strict', hsts: false, report: false, ${security} }), ${plugins}],
    }`
  const app = linkFyrqo(apps.create({ ...files, 'fyrqo.config.ts': config }))
  const { serverEntry, clientDir: dir, headers } = await buildApp(app)
  const { handler }: { handler: (r: Request) => Promise<Response> } = await import(serverEntry)
  const server = Bun.serve({
    port: 0,
    fetch: async (request) =>
      (await serveStatic(request, { dir, headers }, bunFiles)) ?? handler(request),
  })
  servers.push(server)
  return `http://localhost:${server.port}`
}

beforeAll(async () => {
  browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
  })
}, 60_000)

afterAll(async () => {
  await browser?.close()
  for (const server of servers) server.stop(true)
  apps.remove()
})

/** A page that records what the browser reports: errors, and what a policy stopped. */
async function watched(origin: string, path: string): Promise<{ page: Page; problems: string[] }> {
  const page = await browser.newPage({ baseURL: origin })
  page.setDefaultTimeout(5000)
  const problems: string[] = []
  page.on('pageerror', (e) => problems.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(`${m.text()} ${m.location().url}`)
  })
  await page.goto(path)
  await page.waitForLoadState('networkidle')
  await page.evaluate(() => Reflect.set(window, 'e2eMark', 1))
  return { page, problems }
}

/** Runs `act`, and waits until the page it leads to is there: in place, or loaded by the browser. */
async function arrive(page: Page, title: string, act: () => Promise<unknown>): Promise<boolean> {
  await act()
  await page.waitForFunction((text) => document.querySelector('h1')?.textContent === text, title)
  await page.waitForFunction(() => !document.documentElement.dataset.nav)
  return page.evaluate(() => Reflect.get(window, 'e2eMark') === 1)
}

async function follow(page: Page, kind: string, id: string): Promise<boolean> {
  await page.evaluate((href) => {
    const a = document.createElement('a')
    a.href = href
    a.id = 'e2e-link'
    a.textContent = href
    document.querySelector('fyrqo-outlet')?.append(a)
  }, `/${kind}/${id}`)
  return arrive(page, `${kind} ${id}`, () => page.click('#e2e-link'))
}

/** Presses a button and says what is on it then. */
async function press(page: Page, selector: string, text: string): Promise<string | undefined> {
  await page.click(selector)
  await page
    .waitForFunction(
      ([s, t]) => document.querySelector(s ?? '')?.textContent === t,
      [selector, text],
    )
    .catch(() => {})
  return (await page.textContent(selector))?.trim()
}

/** That a page of this kind works as one the browser loaded: `what it shows` once it was used. */
async function works(page: Page, kind: Kind, id: string): Promise<unknown> {
  if (kind === 'island') return press(page, '.count', `${id} 1`)
  if (kind === 'stream') return press(page, '.count', `late ${id} 1`)
  if (kind === 'store') {
    // The cart is the visitor's: it goes along from page to page, and starts with what the server put in.
    const before = await page.textContent('.cart')
    const after = await press(page, '.cart', `${before} cup`)
    return [before?.split(' ')[0], after === `${before} cup`]
  }
  if (kind === 'script') {
    await page.waitForFunction(() => Reflect.get(window, 'widgets') === 1).catch(() => {})
    return page.evaluate(() => {
      const ran = Reflect.get(window, 'widgets')
      Reflect.set(window, 'widgets', 0)
      return ran
    })
  }
  if (kind === 'data')
    return page.evaluate(() =>
      [...document.querySelectorAll('main script')].map((s) => JSON.parse(s.textContent ?? '')),
    )
  return page.textContent('main p')
}

const right = (kind: Kind, id: string): unknown =>
  ({
    plain: 'Only text.',
    island: `${id} 1`,
    stream: `late ${id} 1`,
    data: [{ id, ...DATA }, [id]],
    store: ['pen', true],
    script: 1,
  })[kind]

for (const [name, extra] of [
  ['the strict preset', ''],
  ['the strict preset with a nonce', 'cspNonce: true'],
] as const) {
  test(`${name}: every kind of page opens in place from every kind, and works`, async () => {
    const origin = await serve(extra)
    for (const from of KINDS) {
      const { page, problems } = await watched(origin, `/${from}/1`)
      const seen: unknown[] = []
      const wanted: unknown[] = []
      let id = 1
      await page.evaluate(() => Reflect.set(window, 'widgets', 0))
      for (const to of KINDS) {
        // From a page the browser loaded, and from one that came in place.
        for (const path of [to, from]) {
          id++
          const inPlace = await follow(page, path, String(id))
          seen.push([`${from} to ${to}`, path, inPlace, await works(page, path, String(id))])
          wanted.push([`${from} to ${to}`, path, true, right(path, String(id))])
        }
      }
      expect(seen).toEqual(wanted)
      expect(problems).toEqual([])
      await page.close()
    }
  }, 120_000)

  test(`${name}: a form leads to every kind of page, and its own page answers in place`, async () => {
    const origin = servers.at(-1)?.url.origin ?? ''
    const { page, problems } = await watched(origin, '/order')
    for (const kind of KINDS) {
      await page.evaluate(() => Reflect.set(window, 'widgets', 0))
      await page.fill('[name=next]', `/${kind}/7`)
      const inPlace = await arrive(page, `${kind} 7`, () => page.click('#send'))
      expect([kind, inPlace, await works(page, kind, '7')]).toEqual([kind, true, right(kind, '7')])
      await page.evaluate(() => {
        const a = document.createElement('a')
        a.href = '/order'
        a.id = 'back'
        a.textContent = 'back'
        document.querySelector('fyrqo-outlet')?.append(a)
      })
      expect(await arrive(page, 'order', () => page.click('#back'))).toBe(true)
    }
    await page.click('#send')
    await page.waitForSelector('#placed')
    expect(await press(page, '.count', 'again 1')).toBe('again 1')
    // One order each: nothing was sent a second time.
    expect(await page.textContent('output')).toBe(String(KINDS.length + 1))
    expect(problems).toEqual([])
    await page.close()
  }, 60_000)
}

test("a script without the page's nonce does not run under 'strict-dynamic' either", async () => {
  const origin = await serve(DYNAMIC)
  const { page } = await watched(origin, '/plain/1')
  for (const kind of KINDS) {
    await page.evaluate(() => Reflect.set(window, 'widgets', 0))
    const id = String(KINDS.indexOf(kind) + 2)
    expect([kind, await follow(page, kind, id)]).toEqual([kind, true])
    expect(await works(page, kind, id)).toEqual(right(kind, id))
  }
  // It would run if it were put in. The browser refuses it in a page it loads, so it loads this one.
  expect(await follow(page, 'loose', '9')).toBe(false)
  await page.waitForLoadState('networkidle')
  expect(await page.evaluate(() => Reflect.get(window, 'widgets'))).toBeUndefined()
  await page.close()
}, 60_000)

// Without the client router the language switch fetches the page and puts it in itself.
const languages = {
  'public/favicon.ico': '',
  'public/widget.js': fixture['public/widget.js'],
  'src/components/Counter.tsx': fixture['src/components/Counter.tsx'],
  'src/locales/es.json': '{}',
  'src/components/Switch.tsx': `import { setLocale } from 'fyrqo/i18n'
  export const Switch = () => <button id="switch" onClick={() => setLocale('es')}>Español</button>`,
  'src/routes/[[kind]]/+page.tsx': `import { locale } from 'fyrqo/i18n'
  import { Counter } from '../../components/Counter.tsx'
  import { Switch } from '../../components/Switch.tsx'
  export const loader = () => ({})
  export default (props) => <main><h1>{locale()}</h1><Switch client:load />
    <script type="application/ld+json">{JSON.stringify({ language: locale() })}</script>
    <Counter client:load name={locale()} />
    {props.params.kind && locale() === 'es' ? <script src="/widget.js" /> : null}<footer>{locale()}</footer></main>`,
}

test('a language switch without the router puts the whole page in, and obeys its policy', async () => {
  const i18n = `i18n: { locales: ['en', 'es'], source: 'en' }`
  for (const security of ['', DYNAMIC]) {
    const origin = await serve(security, i18n, languages)
    const { page, problems } = await watched(origin, '/')
    expect(await arrive(page, 'es', () => page.click('#switch'))).toBe(true)
    expect(await page.textContent('main script')).toBe('{"language":"es"}')
    expect(await page.textContent('footer')).toBe('es')
    expect(await press(page, '.count', 'es 1')).toBe('es 1')
    // A script without the nonce runs in place where the policy names its address, and nowhere else.
    await page.goto('/loose')
    await page.waitForLoadState('networkidle')
    await page.evaluate(() => Reflect.set(window, 'e2eMark', 1))
    expect(await arrive(page, 'es', () => page.click('#switch'))).toBe(!security)
    await page.waitForLoadState('networkidle')
    expect(await page.evaluate(() => Reflect.get(window, 'widgets'))).toBe(security ? undefined : 1)
    if (!security) expect(problems).toEqual([])
    await page.close()
  }
}, 60_000)

test('the API reference page works, and only its own policy names its scripts', async () => {
  const files = {
    'public/favicon.ico': '',
    'src/routes/+page.tsx': 'export default () => <h1>Home</h1>',
    'src/routes/api/orders/+server.ts': `import { route } from 'fyrqo/openapi'
    import { json } from 'fyrqo/server'
    export const GET = route({ operationId: 'orders' }, () => json([]))
    export const POST = route({ operationId: 'place' }, () => json({}))`,
  }
  for (const security of ['', DYNAMIC, `csp: { 'style-src': ["'self'"] }`]) {
    const origin = await serve(security, 'app: {}', files, 'openapi(), apiDocs()')
    const { page, problems } = await watched(origin, '/docs/api')
    // Its script shows the buttons, and searches.
    await page.waitForSelector('.fq-copy:not([hidden])')
    await page.keyboard.press('/')
    await page.keyboard.type('place')
    expect(await page.locator('#fq-count').textContent()).toBe('1 result')
    expect(await page.locator('.fq').evaluate((e) => getComputedStyle(e).display)).toBe('grid')
    expect(problems).toEqual([])
    const policy = async (path: string) =>
      (await fetch(origin + path)).headers.get('content-security-policy')?.match(/'sha256-/g)
        ?.length
    expect(await policy('/docs/api')).toBeGreaterThan((await policy('/')) ?? 0)
    await page.close()
  }
}, 60_000)

test('a page that cannot be put in is loaded: no half of it stays', async () => {
  const origin = servers[0]?.url.origin ?? ''
  const { page } = await watched(origin, '/handler/1')
  const length = await page.evaluate(() => history.length)
  expect(await follow(page, 'handler', '2')).toBe(false)
  expect(await page.getAttribute('main p', 'onclick')).toBe('void 2')
  expect(new URL(page.url()).pathname).toBe('/handler/2')
  // One step back leads to the page before.
  expect(await page.evaluate(() => history.length)).toBe(length + 1)
  await page.goBack()
  await page.waitForFunction(() => document.querySelector('h1')?.textContent === 'handler 1')
  await page.close()
}, 60_000)

test('a form that reaches another site over an address of the app ends there', async () => {
  const shop = servers[0]?.url.origin ?? ''
  const asked: string[] = []
  const bank = Bun.serve({
    port: 0,
    fetch: (request) => {
      asked.push(request.method)
      return new Response('<h1>the bank</h1>', { headers: { 'content-type': 'text/html' } })
    },
  })
  servers.push(bank)
  const { page } = await watched(shop, '/order')
  const there = `http://localhost:${bank.port}/pay`
  await page.fill('[name=next]', `/leave?to=${there}`)
  await page.click('#send')
  await page.waitForURL(there)
  expect(await page.textContent('h1')).toBe('the bank')
  expect(asked.filter((method) => method !== 'GET')).toEqual([])
  await page.close()
}, 60_000)
