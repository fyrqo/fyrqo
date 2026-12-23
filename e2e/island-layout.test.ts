/** Real production loader and router for RFCs 0032 and 0033, including native fallbacks. */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { type Browser, chromium, type Page } from 'playwright-core'
import { bunFiles } from '../packages/fyrqo/src/serve/hosts/bun.ts'
import { serveStatic } from '../packages/fyrqo/src/serve/index.ts'
import { buildApp, projects } from '../packages/fyrqo/test/cli/fixtures/app.ts'
import { withPendingRouter } from './pending-router.ts'

const projectsUnderTest = projects()
let server: ReturnType<typeof Bun.serve> | undefined
let browser: Browser
const section = 'src/routes/(section)'
const fixture = {
  'fyrqo.config.ts': `import {securityHeaders} from ${JSON.stringify(Bun.resolveSync('../packages/fyrqo/src/cli/builtin-plugins.ts', import.meta.dir))}
  export default {
    app: { islands: {lifecycle:true,idleTimeout:250}, navigation: {prefetch:'none',viewTransition:false} },
    elements: {'x-price':'./price.ts','x-late':{load:'./late.ts',when:'load'}},
    css: {split:'layout'},inlineCssLimit:0, plugins:[securityHeaders({sri:true})]
  }`,
  'price.ts':
    "customElements.define('x-price',class extends HTMLElement{connectedCallback(){this.setAttribute('ready','')}})",
  'late.ts':
    "customElements.define('x-late',class extends HTMLElement{connectedCallback(){this.setAttribute('ready','')}})",
  'src/routes/elements/+page.tsx': `export default function Elements(){
    return <><a href="/">Home</a><div style="height:400vh"/><x-price>123</x-price>
    <button onClick={() => document.body.append(document.createElement('x-late'))}>More</button>
    {false && <x-late/>}</>}`,
  'src/routes/shop/+page.tsx': 'export default () => <h1>Shop</h1>',
  'src/routes/shop/+404.tsx': 'export default () => <h1>Not here <x-late>yet</x-late></h1>',
  'src/app.css': 'h1{color:blue}',
  'src/routes/+page.tsx': `export default function Home() {return <main><h1>Home</h1><a href="/one">Enter</a></main>}`,
  'src/components/Action.tsx': `export function Action({name}){
    if(name==='broken' && typeof window!=='undefined') throw new Error('mount failed')
    return <button id={name} onClick={(event) => {
      const host=event.target.closest('fyrqo-island')
      host.dataset.clicks=(host.dataset.clicks || '') + host.dataset.fyrqoState
    }}>Run</button>
  }`,
  'src/components/Search.tsx': `export function Search(){
    return <form id="search" data-reload="" onSubmit={event=>{
      event.preventDefault()
      const host=event.target.closest('fyrqo-island')
      const input=event.target.querySelector('input')
      host.dataset.submission=[host.dataset.fyrqoState,input.dataset.key,input.value].join(' ')
    }}><input id="query" onKeyDown={event=>{
      event.target.dataset.key=(event.target.dataset.key||'')+event.key
    }}/></form>
  }`,
  'src/routes/form/+page.tsx': `import {Search} from '../../components/Search.tsx'
    export default function Form(){return <Search client:interaction/>}`,
  'src/routes/pay/+page.tsx': `import {signal} from 'fyrqo'
    import {error} from 'fyrqo/server'
    export const before=[({request})=>{if(request.headers.has('x-closed')) throw error(403)}]
    const prices=new Map([['tea',3]])
    prices.set('cake',5)
    function Amount({item}){
      const n=signal(1)
      return <button id="amount" onClick={()=>n.value++}>{n.value*prices.get(item)}</button>
    }
    export default function Pay(){return <main><Amount item="cake"/></main>}`,
  [`${section}/+layout.tsx`]: `import './group.css'
    export default function Layout({children}){return <main>{children}<a href="/">Home</a></main>}`,
  [`${section}/group.css`]: 'h1{color:green;border-top:2px solid}',
  [`${section}/one/+page.tsx`]: `import './one.css'
    import {Action} from '../../../components/Action.tsx'
    export default function One(){return <>
      <h1>One</h1><a href="/two">Next</a>
      <Action name="click" client:interaction/><Action name="early" client:load/>
      <Action name="later" client:idle/><Action name="seen" client:visible/>
      <Action name="broken" client:interaction/>
    </>}`,
  [`${section}/one/one.css`]: 'h1{color:red}',
  [`${section}/two/+page.tsx`]: `import './two.css'
    export default function Two(){return <><h1>Two</h1><a href="/one">First</a></>}`,
  [`${section}/two/two.css`]: 'h1{color:purple}',
  'src/lib/cart.ts': `import {signal} from 'fyrqo'
    import {defineStore,useStore} from 'fyrqo/store'
    const cart=defineStore('cart',()=>({count:signal(1)}))
    export const useCart=()=>useStore(cart).count`,
  'src/lib/index.ts': `export * from './cart.ts'
    export const useUnit=()=>'items'`,
  'src/components/Cart.tsx': `import {useCart,useUnit} from '../lib/index.ts'
    export function Badge(){return <output>{useCart().value}</output>}
    export function Add(){return <button id="add" onClick={()=>useCart().value++}>Add</button>}
    export function Unit(){return <i>{useUnit()}</i>}`,
  'src/routes/cart/+page.tsx': `import {Add,Badge,Unit} from '../../components/Cart.tsx'
    export default function Cart(){return <><Badge client:load/><Unit/><Add client:load/></>}`,
  'src/routes/client/+page.tsx': `export const ssr=false
    export default function Client(){return <p>Rendered</p>}`,
}

beforeAll(async () => {
  const result = await buildApp(projectsUnderTest.create(fixture))
  const app: { handler: (request: Request) => Promise<Response> } = await import(result.serverEntry)
  const files = { dir: result.clientDir, headers: result.headers }
  server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      return (await serveStatic(request, files, bunFiles)) ?? app.handler(request)
    },
  })
  browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
  })
}, 90000)
afterAll(async () => {
  await browser?.close()
  server?.stop(true)
  projectsUnderTest.remove()
})

async function observing(): Promise<Page> {
  const page = await browser.newPage({ baseURL: `http://127.0.0.1:${server?.port}` })
  page.setDefaultTimeout(5000)
  await page.addInitScript(() => {
    document.addEventListener('fyrqo:island-state', (event) => {
      const host = event.target
      if (!(host instanceof HTMLElement)) return
      const state = event.detail.state
      const valid =
        host.dataset.fyrqoState === state &&
        Object.keys(event.detail).join() === 'state' &&
        !event.cancelable
      host.dataset.events = [host.dataset.events, valid ? state : 'invalid'].filter(Boolean).join()
      if (state === 'loading' && host.querySelector('#click'))
        host.dispatchEvent(new Event('focusin', { bubbles: true }))
    })
    document.addEventListener('fyrqo:island-error', (event) => {
      if (event instanceof CustomEvent && event.target instanceof HTMLElement)
        event.target.dataset.failed = event.detail instanceof Error ? event.detail.message : 'error'
    })
  })
  return page
}

test('a slow client router cannot hold the first island action behind it', async () => {
  const page = await observing()
  try {
    const host = page.locator('fyrqo-island:has(#click)')
    await withPendingRouter(page, '/one', async () => {
      await page.locator('#click').click()
      await page.waitForSelector('fyrqo-island[data-clicks] #click')
      expect(await host.getAttribute('data-clicks')).toBe('ready')
      expect(await host.getAttribute('data-events')).toBe('waiting,loading,ready')
    })
    expect(await host.getAttribute('data-clicks')).toBe('ready')
    await page.locator('a[href="/two"]').click()
    await page.waitForURL('**/two')
    expect(await page.locator('h1').textContent()).toBe('Two')
  } finally {
    await page.close()
  }
}, 20000)

test('a component that only reads state through an imported hook follows it', async () => {
  const page = await observing()
  try {
    await page.goto('/cart')
    expect(await page.locator('output').textContent()).toBe('1')
    // A helper with the name of a hook needs no script.
    expect(await page.locator('fyrqo-island').count()).toBe(2)
    await page.locator('#add').click()
    await page.waitForFunction(() => document.querySelector('output')?.textContent === '2')
  } finally {
    await page.close()
  }
}, 20000)

test('connection state precedes each event and ready precedes replay, including reentrant intent', async () => {
  const page = await observing()
  try {
    await page.goto('/one')
    for (const name of ['early', 'later', 'seen']) {
      await page.waitForSelector(`fyrqo-island[data-events="waiting,loading,ready"] #${name}`)
    }
    const click = page.locator('fyrqo-island:has(#click)')
    expect(await click.getAttribute('data-events')).toBe('waiting')
    await page.evaluate(() => document.getElementById('click')?.click())
    await page.waitForSelector('fyrqo-island[data-clicks="ready"] #click')
    expect(await click.getAttribute('data-events')).toBe('waiting,loading,ready')
    const result = await click.evaluate(async (host) => {
      document.body.append(host)
      await Promise.resolve()
      const moved = host.getAttribute('data-events')
      host.remove()
      await Promise.resolve()
      const cleared = host.hasAttribute('data-fyrqo-state')
      document.body.append(host)
      return { moved, cleared, state: host.getAttribute('data-fyrqo-state') }
    })
    expect(result).toEqual({ moved: 'waiting,loading,ready', cleared: false, state: 'waiting' })
    await page.goto('/client')
    await page.waitForSelector('fyrqo-island[data-events="waiting,loading,ready"] p')
  } finally {
    await page.close()
  }
}, 20000)

test('the first key and submit share one load, preserving the input and replay order', async () => {
  const page = await observing()
  try {
    await page.goto('/form')
    const intercepted = await page.evaluate(() => {
      const input = document.querySelector('input')
      if (!input?.form) throw new Error('a form must be available before hydration')
      input.value = 'hello'
      const key = input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      )
      const submit = input.form.dispatchEvent(
        new SubmitEvent('submit', { bubbles: true, cancelable: true }),
      )
      return [key, submit]
    })
    // The browser can still edit text. The deferred handler sees the key before the queued submit.
    expect(intercepted).toEqual([true, false])
    await page.waitForSelector(
      'fyrqo-island[data-submission="ready Enter hello"] input[data-key="Enter"]',
    )
    expect(await page.locator('fyrqo-island').getAttribute('data-events')).toBe(
      'waiting,loading,ready',
    )
  } finally {
    await page.close()
  }
}, 15000)

test('an island in the file of a page with server hooks gets all it needs of that file', async () => {
  const page = await observing()
  try {
    const closed = await page.request.get('/pay', { headers: { 'x-closed': '1' } })
    expect(closed.status()).toBe(403)
    await page.goto('/pay')
    expect(await page.locator('#amount').textContent()).toBe('5')
    await page.locator('#amount').click()
    await page.waitForFunction(() => document.querySelector('#amount')?.textContent === '10')
  } finally {
    await page.close()
  }
}, 20000)

test('native keystrokes edit a focused input while its module is in flight', async () => {
  const page = await observing()
  const gate = Promise.withResolvers<void>()
  try {
    await page.goto('/form')
    await page.route('**/*.js', async (route) => {
      await gate.promise
      await route.continue()
    })
    const field = page.locator('#query')
    await field.focus()
    await page.keyboard.type('abc')
    expect(await field.inputValue()).toBe('abc')
    expect(await field.getAttribute('data-key')).toBeNull()
    await page.keyboard.press('Enter')
    gate.resolve()
    await page.waitForSelector('fyrqo-island[data-submission="ready abcEnter abc"]')
    expect(await field.inputValue()).toBe('abc')
    expect(await field.getAttribute('data-key')).toBe('abcEnter')
  } finally {
    gate.resolve()
    await page.close()
  }
}, 15000)

test('bad props and locale failures both leave the server form usable', async () => {
  const page = await observing()
  try {
    await page.route('**/missing-locale.js', (route) => route.abort())
    for (const { name, value } of [
      { name: 'data-p', value: '{' },
      { name: 'data-l', value: '/missing-locale.js' },
    ]) {
      await page.goto('/form')
      await page.locator('fyrqo-island').evaluate(
        (host, args) => {
          host.setAttribute(args.name, args.value)
          host.dispatchEvent(new Event('pointerover', { bubbles: true }))
        },
        { name, value },
      )
      await page.waitForSelector(
        'fyrqo-island[data-events="waiting,loading,error"][data-failed] input',
      )
      expect(
        await page.evaluate(() =>
          document
            .querySelector('form')
            ?.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true })),
        ),
      ).toBe(true)
    }
  } finally {
    await page.close()
  }
}, 15000)

test('a failed mount emits the original error once, then releases the native control', async () => {
  const page = await observing()
  try {
    await page.goto('/one')
    await page.evaluate(() => document.getElementById('broken')?.click())
    await page.waitForSelector('fyrqo-island[data-failed="mount failed"] #broken')
    expect(
      await page.evaluate(() =>
        document
          .getElementById('broken')
          ?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })),
      ),
    ).toBe(true)
    expect(await page.locator('fyrqo-island:has(#broken)').getAttribute('data-events')).toBe(
      'waiting,loading,error',
    )
  } finally {
    await page.close()
  }
}, 15000)

test('a later import failure releases the HTML without replay or a leaked URL in state detail', async () => {
  const page = await observing()
  try {
    await page.route('**/unavailable.js', (route) => route.abort())
    await page.goto('/one')
    await page.evaluate(() => {
      const host = document.getElementById('click')?.closest('fyrqo-island')
      host?.setAttribute('data-c', '/unavailable.js')
      document.getElementById('click')?.click()
    })
    await page.waitForSelector(
      'fyrqo-island[data-events="waiting,loading,error"][data-failed] #click',
    )
    expect(await page.locator('fyrqo-island:has(#click)').getAttribute('data-clicks')).toBeNull()
  } finally {
    await page.close()
  }
}, 15000)

test('soft navigation and history keep shared links and reconcile the ordered destination styles', async () => {
  const page = await observing()
  try {
    const styles: string[] = []
    page.on('request', (req) => {
      if (req.resourceType() === 'stylesheet') styles.push(req.url())
    })
    await page.goto('/')
    await page.evaluate(() => {
      window.name = 'same document'
    })
    expect(styles).toHaveLength(1)
    const verify = async (title: string, color: string, count: number) => {
      await page.waitForFunction(
        (value) => document.querySelector('h1')?.textContent === value,
        title,
      )
      const actual = await page.locator('h1').evaluate((h) => {
        const style = getComputedStyle(h)
        return [
          window.name,
          style.color,
          style.borderTopWidth,
          document.querySelectorAll('link[rel="stylesheet"][integrity]').length,
        ]
      })
      expect(actual).toEqual(['same document', color, count === 1 ? '0px' : '2px', count])
    }
    await page.click('a[href="/one"]')
    await verify('One', 'rgb(255, 0, 0)', 3)
    await page.waitForSelector('fyrqo-island[data-events="waiting,loading,ready"] #early')
    const group = await page.locator('link[rel="stylesheet"]').nth(1).elementHandle()
    await page.click('a[href="/two"]')
    await verify('Two', 'rgb(128, 0, 128)', 3)
    expect(
      await group.evaluate(
        (link) => link === document.querySelectorAll('link[rel="stylesheet"]')[1],
      ),
    ).toBe(true)
    expect(styles).toHaveLength(4)
    await page.goBack()
    await verify('One', 'rgb(255, 0, 0)', 3)
    await page.goForward()
    await verify('Two', 'rgb(128, 0, 128)', 3)
    await page.click('a[href="/"]')
    await verify('Home', 'rgb(0, 0, 255)', 1)
  } finally {
    await page.close()
  }
}, 25000)

test('custom elements keep server content, wait for proximity and handle late insertions', async () => {
  const page = await observing()
  try {
    await page.goto('/elements')
    const price = page.locator('x-price')
    await page.waitForSelector('fyrqo-island[data-e="Elements"][data-fyrqo-state="ready"]', {
      state: 'attached',
    })
    expect(await price.textContent()).toBe('123')
    expect(
      await page.evaluate(() => !!customElements.get('x-price') || !!customElements.get('x-late')),
    ).toBe(false)
    const original = await price.elementHandle()
    await price.scrollIntoViewIfNeeded()
    await page.waitForSelector('x-price[ready]')
    expect(await original?.evaluate((node) => node.isConnected && node.textContent === '123')).toBe(
      true,
    )
    await page.getByText('More', { exact: true }).click()
    await page.waitForSelector('x-late[ready]', { state: 'attached' })
    await page.getByText('Home', { exact: true }).click()
    await page.waitForURL('**/')
    expect(await page.locator('fyrqo-island[data-e="Elements"]').count()).toBe(0)
    // No route: the not-found page has its elements all the same.
    await page.goto('/shop/nowhere')
    await page.waitForSelector('h1 > x-late[ready]')
  } finally {
    await page.close()
  }
})
