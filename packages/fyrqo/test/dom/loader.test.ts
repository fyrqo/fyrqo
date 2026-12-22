import './setup.ts'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { ISLAND_IDLE_TIMEOUT } from '#config/defaults'
import { type Signal, signal } from '#core'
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
