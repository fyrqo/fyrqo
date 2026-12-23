/** Events of islands in a real browser: handlers next to a spread, and what a visitor does before the code is there. */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { type Browser, type BrowserContextOptions, chromium, type Page } from 'playwright-core'
import { bunFiles } from '../packages/fyrqo/src/serve/hosts/bun.ts'
import { serveStatic } from '../packages/fyrqo/src/serve/index.ts'
import { buildApp, projects } from '../packages/fyrqo/test/cli/fixtures/app.ts'

const projectsUnderTest = projects()
let server: ReturnType<typeof Bun.serve> | undefined
let browser: Browser

const fixture = {
  'fyrqo.config.ts': `export default {
    app: { islands: { lifecycle: true, idleTimeout: 60000 } },
    elements: {
      'x-dialog': './elements/dialog.ts',
      'x-menu': './elements/menu.ts',
      'x-far': './elements/far.ts',
      'x-field': './elements/controls.ts',
      'x-closed': './elements/controls.ts',
      'x-check': './elements/controls.ts',
      'x-count': './elements/controls.ts',
      'x-button': './elements/controls.ts',
      'x-names': './elements/controls.ts',
    },
  }`,
  'src/app.css': ':is(x-dialog, x-menu):not(:defined) { display: none }',
  'src/routes/handlers/+page.tsx': `import { Handlers } from '../../components/Handlers.tsx'
    export default function Page() { return <Handlers client:load /> }`,
  // `Next` has its own handlers next to a spread, `Inside` gets them through it.
  'src/components/Handlers.tsx': `import { onMount, signal } from 'fyrqo'
    const Next = ({ onClick, onKeyDown, ...rest }) =>
      <div {...rest} onClick={onClick} onKeyDown={onKeyDown} />
    const Inside = (props) => <div {...props} />
    export function Handlers() {
      const log = signal('')
      const say = (name, stop) => (e) => {
        log.value += name + ' '
        if (stop) e.stopPropagation()
      }
      const hold = (e) => {
        e.preventDefault()
        log.value += e.type + (e.defaultPrevented ? ' held ' : ' ignored ')
      }
      let host
      onMount(() => host.attachShadow({ mode: 'open' }).append(
        <Inside onClick={say('outer')}><button id="deep" onClick={say('inner')}>Deep</button></Inside>,
      ))
      return <main>
        <Next onClick={say('open')} onKeyDown={say('close')}>
          <button id="delete" onClick={say('delete', true)}>Delete</button>
          <input id="field" onKeyDown={say('field', true)} />
          <b id="title">Title</b>
        </Next>
        <Inside onClick={say('open')}><button id="remove" onClick={say('remove', true)}>Remove</button></Inside>
        <p id="alone" onTouchStart={hold}>Touch</p>
        <Inside id="inside" onTouchStart={hold}>Touch</Inside>
        <div ref={(el) => { host = el }} />
        <output>{log.value}</output>
      </main>
    }`,
  // Hidden until they are defined, as a design system's stylesheet does for what opens over the page.
  'src/routes/overlays/+page.tsx': `export default function Page() {
    return <main>
      <button commandfor="ask" command="--open">Delete project</button>
      <x-dialog id="ask"><p>Delete the project?</p></x-dialog>
      <button popovertarget="actions">Actions <svg id="arrow" width="20" height="20"><path d="M0 0h20v20z" /></svg></button>
      <x-menu id="actions"><button>Rename</button></x-menu>
      <button popovertarget="more">More</button>
      <x-menu id="more" popover="auto"><button>Archive</button></x-menu>
      <div style="height: 400vh" />
      <x-far>Far below</x-far>
    </main>
  }`,
  'elements/dialog.ts': `customElements.define('x-dialog', class extends HTMLElement {
    constructor() {
      super()
      const root = this.attachShadow({ mode: 'open' })
      root.innerHTML = '<dialog><slot></slot></dialog>'
      this.addEventListener('command', (e) => {
        this.dataset.commands = (this.dataset.commands ?? '') + e.command
        if (e.command === '--open') root.querySelector('dialog').showModal()
      })
    }
  })`,
  'elements/menu.ts': `customElements.define('x-menu', class extends HTMLElement {
    connectedCallback() { this.popover = 'auto' }
  })`,
  'elements/far.ts': `customElements.define('x-far', class extends HTMLElement {})`,
  // The server knows a cart the visitor has changed since, on this device.
  'src/stores/cart.ts': `import { signal } from 'fyrqo'
    import { defineStore } from 'fyrqo/store'
    const setup = (names) => () => {
      const items = signal(names)
      return { items, remove: (name) => { items.value = items.value.filter((item) => item !== name) } }
    }
    export const empty = defineStore('empty', setup([]), { persist: true })
    export const known = defineStore('known', setup(['Lamp', 'Chair']), { persist: true })`,
  'src/components/Cart.tsx': `import { For, signal } from 'fyrqo'
    import { useStore } from 'fyrqo/store'
    import { empty, known } from '../stores/cart.ts'
    export function Cart({ name }) {
      const { items, remove } = useStore(name === 'empty' ? empty : known)
      const log = signal('')
      const say = (text) => () => { log.value += text + ' ' }
      return <section id={name}>
        <button class="open" onClick={say('open')}>Cart ({items.value.length})</button>
        {items.value.length === 0 && <button class="browse" onClick={say('browse')}>Browse products</button>}
        {name === 'empty'
          ? <For each={items.value}>{(item) => <button onClick={() => remove(item)}>Remove <b>{item}</b></button>}</For>
          : <For each={items.value}>{(item) => <div class="row">
              <b>{item}</b><button onClick={() => remove(item)}>Remove</button>
            </div>}</For>}
        {name === 'known' && <x-names names={items.value.join()} on:x-remove={(e) => remove(e.detail)} />}
        <output>{log.value}</output>
      </section>
    }`,
  'src/routes/cart/+page.tsx': `import { Cart } from '../../components/Cart.tsx'
    export default function Page() {
      return <><Cart name="empty" client:interaction /><Cart name="known" client:interaction /></>
    }`,
  // Controls of a design system: the real ones are in their shadow roots and tell the page in events of their own.
  'elements/controls.ts': `class Control extends HTMLElement {
      static formAssociated = true
      internals = this.attachInternals()
      tell(name, detail) { this.dispatchEvent(new CustomEvent(name, { bubbles: true, detail })) }
      get name() { return this.getAttribute('name') }
    }
    /** Keeps its value itself and draws it a moment later, as the common libraries do. */
    const field = (mode) => class extends Control {
      input = document.createElement('input')
      #value = ''
      constructor() {
        super()
        this.attachShadow({ mode }).append(this.input)
        this.input.addEventListener('input', () => { this.value = this.input.value; this.tell('x-input') })
        this.input.addEventListener('change', () => { this.tell('x-change'); this.tell('change') })
        this.input.addEventListener('keydown', (e) => { if (e.key === 'Enter') this.internals.form.requestSubmit() })
      }
      get value() { return this.#value }
      set value(value) {
        this.#value = value
        this.internals.setFormValue(value)
        queueMicrotask(() => { if (this.input.value !== this.#value) this.input.value = this.#value })
      }
      focus() { this.input.focus() }
    }
    customElements.define('x-field', field('open'))
    customElements.define('x-closed', field('closed'))
    customElements.define('x-check', class extends Control {
      input = Object.assign(document.createElement('input'), { type: 'checkbox' })
      constructor() {
        super()
        this.attachShadow({ mode: 'open' }).append(this.input)
        this.input.addEventListener('change', () => { this.checked = this.input.checked; this.tell('x-change') })
      }
      get checked() { return this.input.checked }
      set checked(on) { this.input.checked = on; this.internals.setFormValue(on ? 'on' : null) }
    })
    const press = (label, act) => {
      const button = Object.assign(document.createElement('button'), { type: 'button', innerHTML: label })
      button.addEventListener('click', () => act(button.textContent))
      return button
    }
    customElements.define('x-count', class extends Control {
      value = 1
      constructor() {
        super()
        this.attachShadow({ mode: 'open' }).append(...['-', '+'].map((sign) => press(sign, () => {
          this.value += Number(sign + 1)
          this.tell('x-change')
        })))
      }
    })
    customElements.define('x-button', class extends Control {
      constructor() {
        super()
        this.attachShadow({ mode: 'open' }).append(press('<slot></slot>', () => {
          if (this.getAttribute('type') === 'submit') this.internals.form.requestSubmit()
        }))
      }
      connectedCallback() {
        const href = this.getAttribute('href')
        if (href) this.shadowRoot.innerHTML = '<a href="' + href + '"><slot></slot></a>'
      }
    })
    /** Draws one button for each name. Other names go into the buttons that are there. */
    customElements.define('x-names', class extends Control {
      set names(names) {
        const root = this.shadowRoot ?? this.attachShadow({ mode: 'open' })
        queueMicrotask(() => names.split(',').forEach((name, i) => {
          if (!root.children[i]) root.append(press('', (label) => this.tell('x-remove', label.slice(7))))
          root.children[i].textContent = 'Remove ' + name
        }))
      }
      connectedCallback() { this.names = this.getAttribute('names') }
    })`,
  'src/components/Order.tsx': `import { signal } from 'fyrqo'
    export function Order() {
      const who = signal('')
      const agree = signal(false)
      const log = signal([])
      const say = (text) => { log.value = [...log.value, text] }
      return <form
        onSubmit={(e) => { e.preventDefault(); say('submit ' + new URLSearchParams(new FormData(e.currentTarget))) }}
        onClick={(e) => say('click on ' + e.target.id)}
      >
        <x-field id="who" name="who" value={who.value}
          on:x-input={(e) => { who.value = e.target.value; say('input ' + who.value) }}
          on:x-change={(e) => say('change ' + e.target.value)}
          onChange={(e) => say('changed ' + e.target.value)}
          onKeyDown={(e) => say('key ' + e.key)} />
        <x-closed id="hidden" onInput={(e) => say('hidden ' + e.target.value)} />
        <x-check id="agree" name="agree" checked={agree.value}
          on:x-change={(e) => { agree.value = e.target.checked; say('agree ' + agree.value) }} />
        <x-count id="count" on:x-change={(e) => say('count ' + e.target.value)} />
        <x-button id="add" onClick={(e) => { say('add ' + e.currentTarget.id); e.stopPropagation() }}>Add</x-button>
        <x-button id="send" type="submit">Send</x-button>
        <x-button id="help" href="/overlays">Help</x-button>
        <output>{log.value.join(', ')}</output>
        <p>{who.value} {agree.value ? 'agrees' : 'does not agree'}</p>
      </form>
    }`,
  'src/routes/order/+page.tsx': `import { Order } from '../../components/Order.tsx'
    export default function Page() { return <Order client:interaction /> }`,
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

async function open(path: string, options: BrowserContextOptions = {}): Promise<Page> {
  const page = await browser.newPage({ baseURL: `http://127.0.0.1:${server?.port}`, ...options })
  page.setDefaultTimeout(5000)
  await page.goto(path)
  return page
}
const live = 'fyrqo-island[data-fyrqo-state="ready"]'

test('handlers next to a spread and inside one run from the inside out and can be stopped', async () => {
  const page = await open('/handlers', { hasTouch: true })
  try {
    await page.waitForSelector(live)
    /** What the handlers noted while `act` ran. */
    const noted = async (act: () => Promise<unknown>): Promise<string> => {
      const output = page.locator('output')
      const before = (await output.textContent()) ?? ''
      await act()
      return ((await output.textContent()) ?? '').slice(before.length).trim()
    }
    expect(await noted(() => page.click('#delete'))).toBe('delete')
    expect(await noted(() => page.click('#title'))).toBe('open')
    expect(await noted(() => page.click('#remove'))).toBe('remove')
    expect(await noted(() => page.press('#field', 'Escape'))).toBe('field')
    expect(await noted(() => page.click('#deep'))).toBe('inner outer')
    // A touch listener on the document could not hold back scrolling.
    expect(await noted(() => page.tap('#alone'))).toBe('touchstart held')
    expect(await noted(() => page.tap('#inside'))).toBe('touchstart held')
  } finally {
    await page.close()
  }
}, 20000)

/** Which of the page's elements are defined. */
const defined = (page: Page): Promise<string[]> =>
  page.evaluate(() => ['x-dialog', 'x-menu', 'x-far'].filter((tag) => customElements.get(tag)))

test('a closed dialog and a menu load when the browser is idle, and their buttons open them', async () => {
  const page = await open('/overlays')
  try {
    await page.waitForFunction(() => customElements.get('x-dialog') && customElements.get('x-menu'))
    // What has a box still waits until it is near the viewport.
    expect(await defined(page)).toEqual(['x-dialog', 'x-menu'])
    expect(await page.locator('#ask p').isVisible()).toBe(false)
    await page.click('text=Delete project')
    expect(await page.locator('#ask p').isVisible()).toBe(true)
    await page.keyboard.press('Escape')
    await page.click('text=Actions')
    expect(await page.locator('#actions').isVisible()).toBe(true)
  } finally {
    await page.close()
  }
}, 20000)

/** Opens `/overlays` in a browser that is never idle: only a press can load the definitions. */
async function overlays(): Promise<Page> {
  const page = await browser.newPage({ baseURL: `http://127.0.0.1:${server?.port}` })
  page.setDefaultTimeout(5000)
  await page.addInitScript(() => {
    window.requestIdleCallback = () => 0
  })
  await page.goto('/overlays')
  await page.waitForSelector(`${live}[data-e="Elements"]`, { state: 'attached' })
  expect(await defined(page)).toEqual([])
  return page
}

test('the button of an element that is not loaded yet loads it at once and opens it', async () => {
  const page = await overlays()
  try {
    await page.click('text=Delete project')
    await page.waitForSelector('#ask p')
    expect(await defined(page)).toEqual(['x-dialog'])
    expect(await page.getAttribute('#ask', 'data-commands')).toBe('--open')
    await page.keyboard.press('Escape')
    await page.click('#arrow')
    await page.waitForSelector('#actions button')
    expect(await defined(page)).toEqual(['x-dialog', 'x-menu'])
  } finally {
    await page.close()
  }
}, 20000)

test('an element that is a popover from the start stays as its button left it', async () => {
  for (const presses of [1, 2]) {
    const page = await overlays()
    try {
      await page.evaluate((presses) => {
        const button = document.querySelector<HTMLElement>('[popovertarget=more]')
        for (let n = 0; n < presses; n++) button?.click()
      }, presses)
      await page.waitForFunction(() => customElements.get('x-menu'))
      expect(await page.locator('#more').evaluate((el) => el.matches(':popover-open'))).toBe(
        presses === 1,
      )
    } finally {
      await page.close()
    }
  }
}, 20000)

/** Opens `/cart` as a visitor whose device kept `items` in the cart `name`. */
async function returning(name: string, items: string[]): Promise<Page> {
  const page = await open('/cart')
  await page.evaluate(([key, value]) => localStorage.setItem(key, value), [
    `fyrqo:${name}`,
    JSON.stringify({ v: 1, d: { items } }),
  ] as const)
  await page.reload()
  return page
}
/** What stands in the cart, and what its other buttons did. */
const cart = (page: Page, name: string): Promise<{ rows: string[]; log: string }> =>
  page.evaluate(
    (id) => ({
      rows: [...document.querySelectorAll(`#${id} b`)].map((item) => item.textContent),
      log: document.querySelector(`#${id} output`)?.textContent ?? '',
    }),
    name,
  )

test('an early click never presses another button of a cart that was saved on the device', async () => {
  for (const { name, saved, press, rows, log } of [
    // The server drew the empty cart: a saved item stands where the pressed button was.
    { name: 'empty', saved: ['Lamp', 'Chair'], press: '.browse', rows: ['Lamp', 'Chair'], log: '' },
    {
      name: 'empty',
      saved: ['Lamp', 'Chair'],
      press: '.open',
      rows: ['Lamp', 'Chair'],
      log: 'open ',
    },
    // As many rows as the server drew, with other items in them.
    {
      name: 'known',
      saved: ['Chair', 'Sofa'],
      press: '.row:nth-of-type(2) button',
      rows: ['Sofa'],
      log: '',
    },
    {
      name: 'known',
      saved: ['Chair', 'Sofa'],
      press: '.row button',
      rows: ['Chair', 'Sofa'],
      log: '',
    },
    // The same inside a custom element that draws the names itself.
    {
      name: 'known',
      saved: ['Chair', 'Sofa'],
      press: 'x-names button',
      rows: ['Chair', 'Sofa'],
      log: '',
    },
    { name: 'known', saved: ['Lamp', 'Sofa'], press: 'x-names button', rows: ['Sofa'], log: '' },
    {
      name: 'known',
      saved: ['Chair', 'Sofa'],
      press: '.open',
      rows: ['Chair', 'Sofa'],
      log: 'open ',
    },
  ]) {
    const page = await returning(name, saved)
    try {
      await page.click(`#${name} ${press}`)
      await page.waitForSelector(`${live} #${name}`)
      expect({ press, ...(await cart(page, name)) }).toEqual({ press, rows, log })
    } finally {
      await page.close()
    }
  }
}, 30000)

/** Opens `/order` with its elements defined and the code of its island held back until `ready()`. */
async function ordering(): Promise<{ page: Page; ready: () => Promise<string[]> }> {
  const page = await open('/order')
  await page.waitForFunction(() =>
    [...document.querySelectorAll('form *')].every((el) => el.matches(':defined')),
  )
  const gate = Promise.withResolvers<void>()
  await page.route('**/*.js', async (route) => {
    await gate.promise
    await route.continue()
  })
  return {
    page,
    ready: async () => {
      gate.resolve()
      await page.waitForSelector(`${live} form`)
      return ((await page.textContent('output')) ?? '').split(', ')
    },
  }
}
/** What the controls hold. */
const controls = (page: Page): Promise<unknown[]> =>
  page.evaluate(() => {
    const read = (id: string, name: string): unknown =>
      Reflect.get(document.getElementById(id) ?? {}, name)
    return [read('who', 'value'), read('agree', 'checked'), read('count', 'value')]
  })

test('a press inside a custom element waits for its island, and what is typed in one is there at once', async () => {
  const { page, ready } = await ordering()
  try {
    await page.click('#who')
    await page.keyboard.type('Ann')
    await page.click('#agree')
    await page.click('#count button:last-child')
    await page.click('#add')
    // A press that acted now would change the element behind the back of the island.
    expect(await controls(page)).toEqual(['Ann', false, 1])
    expect(await page.textContent('output')).toBe('')
    expect(await ready()).toEqual([
      // The text once, then everything else in its order.
      'input Ann',
      'change Ann',
      'changed Ann',
      'click on who',
      'key A',
      'key n',
      'key n',
      'click on agree',
      'agree true',
      'count 2',
      'click on count',
      'add add',
    ])
    expect(await controls(page)).toEqual(['Ann', true, 2])
    expect(await page.textContent('form p')).toBe('Ann agrees')
  } finally {
    await page.close()
  }
}, 20000)

test('a form with custom elements is sent once its island is ready, with what was typed', async () => {
  for (const send of ['Enter', 'button']) {
    const { page, ready } = await ordering()
    try {
      await page.click('#who')
      await page.keyboard.type('Ann')
      if (send === 'Enter') await page.keyboard.press('Enter')
      else await page.click('#send')
      const heard = await ready()
      expect(heard.filter((text) => text.startsWith('submit'))).toEqual(['submit who=Ann'])
      expect(heard.indexOf('input Ann')).toBeLessThan(heard.indexOf('submit who=Ann'))
      expect(new URL(page.url()).search).toBe('')
    } finally {
      await page.close()
    }
  }
}, 30000)

test('typing goes on in a custom element while its island gets ready', async () => {
  const { page, ready } = await ordering()
  try {
    await page.click('#who')
    await page.keyboard.type('Ann')
    // Still in the field: it is not left, so nothing has changed for good.
    expect((await ready()).filter((text) => !text.startsWith('key'))).toEqual([
      'input Ann',
      'click on who',
    ])
    await page.keyboard.type('a')
    expect(await controls(page)).toEqual(['Anna', false, 1])
    expect(await page.textContent('form p')).toBe('Anna does not agree')
  } finally {
    await page.close()
  }
}, 20000)

test('a custom element that hides its field keeps all that was typed in it', async () => {
  const { page, ready } = await ordering()
  try {
    await page.click('#hidden')
    await page.keyboard.type('Ann')
    expect(await ready()).toContain('hidden Ann')
    expect(
      await page.evaluate(() => Reflect.get(document.getElementById('hidden') ?? {}, 'value')),
    ).toBe('Ann')
  } finally {
    await page.close()
  }
}, 20000)

test('a link inside a custom element works before the code of its island is there', async () => {
  const { page } = await ordering()
  try {
    await page.click('#help')
    await page.waitForURL('**/overlays')
  } finally {
    await page.close()
  }
}, 20000)
