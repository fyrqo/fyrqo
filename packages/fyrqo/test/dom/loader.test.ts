import './setup.ts'
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { ISLAND_IDLE_TIMEOUT } from '#config/defaults'
import { type Signal, signal } from '#core'
import { begin, mergeHead, morph, type Noted } from '../../src/dom/morph.ts'
import { growth, MAX_GROWTH } from '../core/leak.ts'

/*
 * The island loader on a machine that is never idle: `requestIdleCallback` never calls back, and
 * IntersectionObserver reports only what a test tells it to.
 */

interface Entry {
  target: Element
  isIntersecting: boolean
}

let observe: ((entries: Entry[]) => void) | undefined
const observed = new Set<Element>()
const mounted: { el: Element; how: string }[] = []

const dir = join(import.meta.dir, '.compiled')
const chunk = join(dir, 'loader-island.ts')
const w = window as unknown as Record<string, unknown>
const saved = { ric: w.requestIdleCallback, io: w.IntersectionObserver }
afterAll(() => {
  // Other test files share this window (the router waits for idle callbacks).
  for (const [key, value] of [
    ['requestIdleCallback', saved.ric],
    ['IntersectionObserver', saved.io],
  ] as const) {
    if (value === undefined) delete w[key]
    else w[key] = value
  }
  rmSync(dir, { recursive: true, force: true })
})

beforeAll(async () => {
  w.requestIdleCallback = () => 0
  w.IntersectionObserver = class {
    constructor(cb: (entries: Entry[]) => void) {
      observe = cb
    }
    observe(el: Element): void {
      observed.add(el)
    }
    unobserve(el: Element): void {
      observed.delete(el)
    }
  }
  ;(globalThis as Record<string, unknown>).__mounted = mounted
  await Bun.write(
    chunk,
    `const mount = (how) => (fn, el) => { fn(); globalThis.__mounted.push({ el, how }); return () => {} }
export const __fi_Chrome = () => null
export const __fi_Busy = ({ name }) => globalThis.__busy(name)
export const __fh = mount('hydrate')
export const __fr = mount('render')
`,
  )
  await import('../../src/dom/loader.ts')
})

function captureTimers(action: () => void): { run: () => void; ms: number }[] {
  const timers: { run: () => void; ms: number }[] = []
  const real = globalThis.setTimeout
  globalThis.setTimeout = ((run: () => void, ms: number) => {
    timers.push({ run, ms })
    return 0
  }) as unknown as typeof setTimeout
  try {
    action()
  } finally {
    globalThis.setTimeout = real
  }
  return timers
}

/** Connects an island and returns it with the timers its connection scheduled. */
function connect(html: string): { island: HTMLElement; timers: { run: () => void; ms: number }[] } {
  const host = document.createElement('div')
  const timers = captureTimers(() => {
    host.innerHTML = `<fyrqo-island data-c="${chunk}" data-e="Chrome" data-p="{}"${html}</fyrqo-island>`
    document.body.append(host)
  })
  return { island: host.firstElementChild as HTMLElement, timers }
}

const settle = (): Promise<void> => Bun.sleep(20)
const isMounted = (el: Element): string | undefined => mounted.find((m) => m.el === el)?.how

test('an empty island hydrates within the idle timeout, even if the browser is never idle', async () => {
  const { island, timers } = connect('>')
  expect(timers.map((t) => t.ms)).toEqual([ISLAND_IDLE_TIMEOUT])
  await settle()
  expect(isMounted(island)).toBeUndefined()
  for (const t of timers) t.run()
  await settle()
  expect(isMounted(island)).toBe('hydrate')
})

test('a visible island whose content has no box (hidden until defined) still hydrates', async () => {
  const { island } = connect('><pm-drawer></pm-drawer>')
  const drawer = island.firstElementChild as Element
  expect(observed.has(drawer)).toBe(true)
  drawer.getClientRects = () => [] as unknown as DOMRectList
  const timers = captureTimers(() => observe?.([{ target: drawer, isIntersecting: false }]))
  expect(timers).toHaveLength(1)
  for (const timer of timers) timer.run()
  await settle()
  expect(isMounted(island)).toBe('hydrate')
})

test('a visible island below the fold waits until it is near the viewport', async () => {
  const { island } = connect('><nav>menu</nav>')
  const nav = island.firstElementChild as Element
  nav.getClientRects = () => [{ width: 100, height: 20 }] as unknown as DOMRectList
  observe?.([{ target: nav, isIntersecting: false }])
  await settle()
  expect(isMounted(island)).toBeUndefined()
  // Scrolled near: hydrates when idle, within the timeout at the latest.
  const timers = captureTimers(() => observe?.([{ target: nav, isIntersecting: true }]))
  for (const timer of timers) timer.run()
  await settle()
  expect(isMounted(island)).toBe('hydrate')
})

test('islands hydrate; a client-only page renders', async () => {
  const loaded = connect(' data-s="load">')
  const only = connect(' data-s="load" data-u>')
  await settle()
  expect(isMounted(loaded.island)).toBe('hydrate')
  expect(isMounted(only.island)).toBe('render')
})

const mounts = (el: Element): number => mounted.filter((m) => m.el === el).length

test('islands that load together each start in a task of their own', async () => {
  const started: string[] = []
  const waiting: (() => void)[] = []
  const real = globalThis.setTimeout
  Reflect.set(globalThis, '__busy', (name: string) => started.push(name))
  Reflect.set(globalThis, 'setTimeout', (run: () => void, ms?: number) =>
    ms === undefined ? waiting.push(run) : real(run, ms),
  )
  // After an idle callback on a busy page its turn does not come: it is no more urgent than what asked for it.
  Reflect.set(window, 'scheduler', { yield: () => new Promise<void>(() => {}) })
  const host = document.createElement('div')
  document.body.append(host)
  try {
    host.innerHTML = ['one', 'two']
      .map((name) => {
        const props = `{&quot;name&quot;:&quot;${name}&quot;}`
        return `<fyrqo-island data-c="${chunk}" data-e="Busy" data-s="load" data-p="${props}"></fyrqo-island>`
      })
      .join('')
    await settle()
    expect([started, waiting.length]).toEqual([[], 2])
    waiting.shift()?.()
    await settle()
    expect(started).toEqual(['one'])
    waiting.shift()?.()
    await settle()
    expect(started).toEqual(['one', 'two'])
  } finally {
    globalThis.setTimeout = real
    Reflect.deleteProperty(window, 'scheduler')
    Reflect.deleteProperty(globalThis, '__busy')
    host.remove()
  }
})

test('an island removed while its module loads never mounts off the page', async () => {
  const { island } = connect(' data-s="load">')
  island.remove()
  await settle()
  expect(mounts(island)).toBe(0)
})

test('a removed island ignores idle work and releases its visibility targets', async () => {
  const { island, timers } = connect(' data-s="idle">')
  const visible = connect('><button>Run</button>').island
  const target = visible.firstElementChild
  if (!target) throw new Error('missing target')
  expect(observed.has(target)).toBe(true)
  visible.remove()
  island.remove()
  await Promise.resolve()
  for (const timer of timers) timer.run()
  await settle()
  document.body.append(island)
  island.dispatchEvent(new Event('focusin', { bubbles: true }))
  await settle()
  expect(mounts(island)).toBe(1)
  expect(observed.has(target)).toBe(false)
  island.remove()
})

for (const failed of [false, true]) {
  test(`reconnecting ignores a stale import's ${failed ? 'error' : 'captured click'}`, async () => {
    const entry = join(dir, `delayed-${failed}.ts`)
    const gate = Promise.withResolvers<void>()
    Object.assign(globalThis, { __islandDelay: gate.promise })
    await Bun.write(
      entry,
      `await globalThis.__islandDelay
      ${failed ? 'throw new Error("stale")' : ''}`,
    )
    const { island } = connect(' data-s="interaction"><button>Open</button>')
    let errors = 0
    island.addEventListener('fyrqo:island-error', () => errors++)
    try {
      island.dataset.c = entry
      const click = () => island.querySelector('button')?.click()
      click()
      island.remove()
      await Promise.resolve()
      island.dataset.c = chunk
      document.body.append(island)
      gate.resolve()
      await settle()
      expect(errors).toBe(0)
      expect(mounts(island)).toBe(0)
      click()
      await settle()
      expect(mounts(island)).toBe(1)
    } finally {
      gate.resolve()
      island.remove()
      Reflect.deleteProperty(globalThis, '__islandDelay')
    }
  })
}

test('an island removed and put back hydrates again; a same-turn move keeps its mount', async () => {
  const { island } = connect(' data-s="load">')
  await settle()
  expect(mounts(island)).toBe(1)
  // Moved within the same turn: still the same mount.
  const host = island.parentElement as HTMLElement
  island.remove()
  host.append(island)
  await settle()
  expect(mounts(island)).toBe(1)
  // Removed for good, then put back: disposed, then hydrated again.
  island.remove()
  await settle()
  host.append(island)
  await settle()
  expect(mounts(island)).toBe(2)
})

test('in another language an island that waits is the one of that page, and one that has started stays', async () => {
  const page = (lang: string, text: string): HTMLElement => {
    const el = document.createElement('div')
    for (const p of [1, 2])
      el.innerHTML += `<fyrqo-island data-c="${chunk}" data-e="Chrome" data-p="${p}" data-s="interaction" data-l="${chunk}?${lang}"><button>${text}</button></fyrqo-island>`
    return el
  }
  const host = page('en', 'Open')
  document.body.append(host)
  const press = async (el?: Element): Promise<number | undefined> => {
    el?.querySelector('button')?.click()
    await settle()
    return el && mounts(el)
  }
  const [started, waits] = host.children
  expect(await press(started)).toBe(1)
  morph(host, page('en', 'Open'))
  expect([...host.children]).toEqual([started, waits] as Element[])
  morph(host, page('es', 'Abrir'))
  // (The one that has started writes its texts by itself.)
  expect([...host.children].map((el) => el.textContent)).toEqual(['Open', 'Abrir'])
  expect(host.children[0] === started).toBe(true)
  expect([await press(host.children[0]), await press(host.children[1])]).toEqual([1, 1])
  host.remove()
})

test('the loader given to the page a second time leaves a live island with its one mount', async () => {
  const { island } = connect(' data-s="load">')
  await settle()
  expect(mounts(island)).toBe(1)
  // A page morphed into the next can be handed the inline loader again (a host that adds a script before it
  // moves it). A second copy that listened too would know no live island, and hydrate this one again.
  // (A query makes it a second module, as a second inline script is.)
  const again = '../../src/dom/loader.ts?again'
  await import(again)
  island.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  island.dispatchEvent(new Event('pointerover', { bubbles: true }))
  await settle()
  expect(mounts(island)).toBe(1)
})

test('islands mounted, then taken out of the page, are disposed and leave nothing (RFC 0017)', async () => {
  // An island whose component has an effect and a listener bound to a signal that lives on.
  const shared = signal(0)
  let ran = 0
  const g = globalThis as { __leak?: { shared: Signal<number>; ran: () => void } }
  g.__leak = { shared, ran: () => ran++ }
  const leaky = join(dir, 'leak-island.ts')
  await Bun.write(
    leaky,
    `import { effect } from ${JSON.stringify(join(import.meta.dir, '../../src/core/index.ts'))}
import { render } from ${JSON.stringify(join(import.meta.dir, '../../src/dom/runtime.ts'))}
export const __fi_Leak = () => {
  const { shared, ran } = globalThis.__leak
  const button = document.createElement('button')
  button.addEventListener('click', () => shared.value++)
  effect(() => {
    ran()
    button.textContent = String(shared.value)
  })
  return button
}
export const __fh = render
export const __fr = render
`,
  )
  try {
    // What happy-dom keeps of an element put into the document and taken out (an object or so, with no Fyrqo code
    // at all), with the same waits: not what is measured here.
    const own = await growth(async () => {
      const plain = document.createElement('x-plain')
      plain.append(document.createElement('button'))
      document.body.append(plain)
      await Bun.sleep(0)
      plain.remove()
      await Promise.resolve()
    })
    let mounted = 0
    const objects = await growth(async () => {
      const island = document.createElement('fyrqo-island')
      Object.assign(island.dataset, { c: leaky, e: 'Leak', p: '{}', s: 'load' })
      document.body.append(island)
      // Its module is loaded once; each island mounts a turn after it is connected.
      await Bun.sleep(0)
      if (island.firstElementChild) mounted++
      island.remove()
      // Disposed a microtask after it left (it may only be moving).
      await Promise.resolve()
    })
    expect(mounted).toBeGreaterThan(0)
    expect(objects - own).toBeLessThan(MAX_GROWTH)
    // No island's effect is left: changing the signal runs none.
    ran = 0
    shared.value++
    expect(ran).toBe(0)
  } finally {
    delete g.__leak
  }
})

test('idle work from a previous connection cannot claim a new interaction-only island', async () => {
  const { island, timers } = connect(' data-s="idle"><button>Run</button>')
  island.remove()
  await Promise.resolve()
  island.dataset.s = 'interaction'
  document.body.append(island)
  try {
    for (const timer of timers) timer.run()
    await settle()
    expect(mounts(island)).toBe(0)
    island.querySelector('button')?.click()
    await settle()
    expect(mounts(island)).toBe(1)
    expect(island.hasAttribute('data-fyrqo-state')).toBe(false)
  } finally {
    island.remove()
  }
})

test('an old visibility notification cannot activate a reconnected interaction island', async () => {
  const { island } = connect('><strong>First</strong>')
  const target = island.firstElementChild
  if (!target) throw new Error('missing target')
  island.remove()
  await Promise.resolve()
  island.dataset.s = 'interaction'
  document.body.append(island)
  const timers = captureTimers(() => observe?.([{ target, isIntersecting: true }]))
  island.remove()
  expect(timers).toHaveLength(0)
})

/** Runs `act` in an island of `html` before its code is there. Returns which elements hear `type` after `mount`. */
async function early(
  html: string,
  type: string,
  act: (island: HTMLElement) => void,
  mount: (island: HTMLElement) => void,
): Promise<Element[]> {
  const entry = join(dir, 'early-island.ts')
  await Bun.write(
    entry,
    `export const __fi_Early = () => null
export const __fh = (_, island) => { globalThis.__early(island); return () => {} }
`,
  )
  const heard: Element[] = []
  const { island } = connect(` data-s="interaction">${html}`)
  Object.assign(island.dataset, { c: entry, e: 'Early' })
  Object.assign(globalThis, {
    __early: (el: HTMLElement) => {
      mount(el)
      el.addEventListener(type, ({ target }) => target instanceof Element && heard.push(target))
    },
  })
  try {
    act(island)
    await settle()
    return heard
  } finally {
    island.remove()
    Reflect.deleteProperty(globalThis, '__early')
  }
}

/** As hydration does where the structure fits: the same elements, with the texts and labels of `html`. */
const patch = (html: string) => (island: HTMLElement) => {
  const next = document.createElement('div')
  next.innerHTML = html
  const walk = (from: Node, to: Node): void => {
    if (to.nodeType === Node.TEXT_NODE) from.textContent = to.textContent
    const label = to instanceof Element && to.getAttribute('aria-label')
    if (label && from instanceof Element) from.setAttribute('aria-label', label)
    for (const [i, child] of to.childNodes.entries()) {
      const same = from.childNodes[i]
      if (same) walk(same, child)
    }
  }
  walk(island, next)
}
const draw = (html: string) => (island: HTMLElement) => {
  island.innerHTML = html
}
const list = (...names: string[]) =>
  `<ul>${names.map((name) => `<li>${name} <button>Remove</button></li>`).join('')}</ul>`
const cards = (...names: string[]) =>
  names
    .map((name) => `<div><b>${name}</b><p><button>Edit</button><button>Remove</button></p></div>`)
    .join('')
const icons = (...names: string[]) =>
  names
    .map((name) => `<div><button aria-label="Remove ${name}"><svg></svg></button></div>`)
    .join('')

for (const { name, html, press, mount, heard } of [
  {
    name: 'goes to the pressed button when nothing else changed',
    html: '<h2>Cart</h2><button>Open</button>',
    press: 'button',
    mount: () => {},
    heard: ['Open'],
  },
  {
    name: 'goes to the same button when only a number in it changed',
    html: '<button>Cart (0)</button><p>Empty</p>',
    press: 'button',
    mount: patch('<button>Cart (2)</button><p>Lamp</p>'),
    heard: ['Cart (2)'],
  },
  {
    name: 'finds the button in an island that was drawn again',
    html: '<button>Cart (0)</button><button>Browse</button>',
    press: 'button',
    mount: draw('<b>Hello</b><button>Clear</button><button>Cart (2)</button>'),
    heard: ['Cart (2)'],
  },
  {
    name: 'is dropped when another button stands in its place',
    html: '<h2>Cart</h2><button>Browse products</button>',
    press: 'button',
    mount: draw('<h2>Cart</h2><button>Remove Lamp</button><button>Remove Chair</button>'),
    heard: [],
  },
  {
    name: 'is dropped when the button itself now says something else',
    html: '<button>Save</button>',
    press: 'button',
    mount: patch('<button>Saved</button>'),
    heard: [],
  },
  {
    name: 'follows its row when the rows changed in place',
    html: list('Lamp', 'Chair'),
    press: 'li:last-child button',
    mount: patch(list('Chair', 'Sofa')),
    heard: ['Chair Remove'],
  },
  {
    name: 'follows its row when the list was drawn again',
    html: list('Order 1001', 'Order 1002'),
    press: 'li:last-child button',
    mount: draw(list('Order 1002', 'Order 1003', 'Order 1004')),
    heard: ['Order 1002 Remove'],
  },
  {
    name: 'is dropped when its row is gone',
    html: list('Order 1001', 'Order 1002'),
    press: 'li:last-child button',
    mount: patch(list('Order 1003', 'Order 1004')),
    heard: [],
  },
  {
    name: 'is dropped when the only row is another one',
    html: list('Lamp'),
    press: 'button',
    mount: patch(list('Chair')),
    heard: [],
  },
  {
    name: 'knows rows that are no list',
    html: cards('Lamp', 'Chair'),
    press: 'div:last-child button:last-child',
    mount: patch(cards('Chair', 'Sofa')),
    heard: ['Remove in Chair'],
  },
  {
    name: 'on an icon counts for its button',
    html: icons('Lamp', 'Chair'),
    press: 'div:last-child svg',
    mount: patch(icons('Chair', 'Sofa')),
    heard: ['Remove Chair'],
  },
  {
    name: 'on an icon is dropped when its button is gone',
    html: icons('Lamp', 'Chair'),
    press: 'div:last-child svg',
    mount: patch(icons('Sofa', 'Table')),
    heard: [],
  },
  {
    name: 'is dropped when two elements could be meant',
    html: list('Lamp', 'Chair'),
    press: 'button',
    mount: draw(list('Lamp', 'Lamp')),
    heard: [],
  },
]) {
  test(`an early click ${name}`, async () => {
    const elements = await early(
      html,
      'click',
      (island) =>
        island.querySelector(press)?.dispatchEvent(new MouseEvent('click', { bubbles: true })),
      mount,
    )
    const read = (el: Element): string => {
      const button = el.closest('button')
      const row = el.closest('li')
      const card = el.closest('div')?.querySelector('b')
      return card
        ? `${el.textContent} in ${card.textContent}`
        : (((row ?? button)?.textContent || button?.getAttribute('aria-label')) ?? '')
    }
    expect(elements.map(read)).toEqual(heard)
  })
}

test('early typing stays in its field, also when the island was drawn again', async () => {
  const form = (note: string, first = '') =>
    `<p>${note}</p>${first}<input name="mail"><input name="city"><textarea></textarea>`
  const type = (selector: string) => (island: HTMLElement) => {
    const field = island.querySelector(selector)
    if (!field || !('value' in field)) throw new Error('missing field')
    field.value = 'Bonn'
    field.dispatchEvent(new Event('input', { bubbles: true }))
  }
  for (const mount of [
    patch(form('Your saved address')),
    draw(form('Your saved address', '<input name="name">')),
  ]) {
    for (const selector of ['[name=city]', 'textarea']) {
      const [field, ...more] = await early(form('Your address'), 'input', type(selector), mount)
      expect(field?.matches(selector)).toBe(true)
      expect(field && Reflect.get(field, 'value')).toBe('Bonn')
      expect(more).toEqual([])
    }
  }
})

test('typing and links keep their native defaults while the island module is loading', () => {
  const { island } = connect(' data-s="interaction"><input><a href="#now">Link</a>')
  for (const key of ['x', 'Tab', 'Enter', 'F5']) {
    const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
    island.querySelector('input')?.dispatchEvent(e)
    expect(e.defaultPrevented).toBe(false)
  }
  const click = new MouseEvent('click', { bubbles: true, cancelable: true })
  island.querySelector('a')?.dispatchEvent(click)
  expect(click.defaultPrevented).toBe(false)
  island.remove()
})

describe('with the client router', () => {
  const { head, body } = document
  // (Another copy of the module each time: a page runs it once.)
  const load = (name: string): Promise<unknown> => import(`../../src/dom/loader-router.ts?${name}`)
  afterEach(() => {
    // Other test files share this document.
    body.innerHTML = ''
    for (const name of ['class', 'data-theme']) body.removeAttribute(name)
    for (const note of ['$$page', '$$tag']) Reflect.deleteProperty(body, note)
  })

  test('it notes what the server sent for the elements of an app, and not the page around them', async () => {
    body.innerHTML =
      '<x-noted-app>Shop<fyrqo-outlet><x-noted-card>1</x-noted-card></fyrqo-outlet></x-noted-app>'
    await load('elements')
    const noted = [...body.querySelectorAll<Noted>('*')].map((el) => [
      el.localName,
      el.$$html === el.outerHTML,
    ])
    expect(noted).toEqual([
      ['x-noted-app', true],
      ['fyrqo-outlet', false],
      ['x-noted-card', true],
    ])
  })

  test('what an island adds before the router starts is not of the page, and stays when the page changes', async () => {
    const page = (menu: string, html: string): string =>
      `<fyrqo-island data-s="interaction">${menu}</fyrqo-island><main>${html}</main>`
    body.innerHTML = page('<i>Menu</i>', '<p>one</p>')
    await load('first')
    const add = (to: Element, tag: string): Element => {
      const el = to.appendChild(document.createElement(tag))
      el.className = 'added'
      return el
    }
    const styles = add(head, 'style')
    add(body, 'ul')
    body.className = 'ready'
    body.dataset.theme = 'dark'
    // It takes its menu out of itself. A part of the page that a script moves is still the page's, and so is what the
    // stream brings last: the state of the stores.
    for (const part of ['i', 'p']) body.append(body.querySelector(part) ?? '')
    add(body, 'script').setAttribute('type', 'application/json')
    begin()
    const next = document.implementation.createHTMLDocument('')
    next.body.innerHTML = page('<i>Menu</i>', 'two')
    // (A page that comes later can bring the loader once more.)
    for (const again of [false, true]) {
      if (again) await load('again')
      mergeHead(next)
      morph(body, next.body)
      expect(body.outerHTML).toBe(
        `<body class="ready" data-theme="dark">${page('', 'two')}<ul class="added"></ul><i>Menu</i></body>`,
      )
      expect(styles.isConnected).toBe(true)
    }
    styles.remove()
  })
})
