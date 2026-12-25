import './setup.ts'
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { watchElements } from '../../src/dom/elements.ts'

/*
 * The loader of custom element definitions. IntersectionObserver reports what a test tells it to, and the browser is
 * idle when a test says so.
 */

interface Entry {
  target: Element
  isIntersecting: boolean
}

const IDLE = 2000
const FALLBACK = 200
const saved = {
  IntersectionObserver: Object.getOwnPropertyDescriptor(globalThis, 'IntersectionObserver'),
  requestIdleCallback: Object.getOwnPropertyDescriptor(globalThis, 'requestIdleCallback'),
  setTimeout: Object.getOwnPropertyDescriptor(globalThis, 'setTimeout'),
}
const observed = new Set<Element>()
let report: (entries: Entry[]) => void = () => {}
let idle: { run: () => void; ms: number | undefined }[] = []
let timers: { run: () => void; ms: number | undefined }[] = []
let stop: (() => void) | undefined

beforeEach(() => {
  idle = []
  timers = []
  observed.clear()
  Object.defineProperties(globalThis, {
    IntersectionObserver: {
      configurable: true,
      value: class {
        constructor(callback: (entries: Entry[]) => void) {
          report = callback
        }
        observe(el: Element): void {
          observed.add(el)
        }
        unobserve(el: Element): void {
          observed.delete(el)
        }
        disconnect(): void {
          observed.clear()
        }
      },
    },
    requestIdleCallback: {
      configurable: true,
      value: (run: () => void, options?: { timeout?: number }) =>
        idle.push({ run, ms: options?.timeout }),
    },
    setTimeout: {
      configurable: true,
      value: (run: () => void, ms?: number) => timers.push({ run, ms }),
    },
  })
})
afterEach(() => {
  stop?.()
  document.body.innerHTML = ''
  for (const [name, descriptor] of Object.entries(saved)) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor)
    else Reflect.deleteProperty(globalThis, name)
  }
})

/** Puts `html` on the page and watches `tag`. `load` counts the requests for its definition. */
function watch(tag: string, html: string, when: 'visible' | 'idle' | 'load' = 'visible') {
  document.body.innerHTML = html
  const loads: string[] = []
  const load = async () => {
    loads.push(tag)
  }
  stop = watchElements({ [tag]: [load, when] }, '200px', IDLE, FALLBACK)
  const el = document.querySelector(tag)
  if (!el) throw new Error(`<${tag}> is not on the page`)
  return { el, loads }
}
/** What the browser says about an element: how many boxes it has, and whether it is near the viewport. */
function see(target: Element, boxes: number, isIntersecting: boolean): void {
  Object.defineProperty(target, 'getClientRects', {
    configurable: true,
    value: () => ({ length: boxes }),
  })
  report([{ target, isIntersecting }])
}

test('an element without a box loads its definition when the browser is idle', () => {
  const { el, loads } = watch('x-closed', '<x-closed>Closed</x-closed>')
  see(el, 0, false)
  expect(loads).toEqual([])
  expect(idle.map((i) => i.ms)).toEqual([IDLE])
  idle[0]?.run()
  expect(loads).toEqual(['x-closed'])
  // The timer that bounds the wait, for a browser that is never idle, comes second here.
  for (const timer of timers) timer.run()
  expect(loads).toEqual(['x-closed'])
})

test('a browser that is never idle loads it within the idle timeout', () => {
  const { el, loads } = watch('x-busy', '<x-busy>Closed</x-busy>')
  see(el, 0, false)
  expect(timers.map((t) => t.ms)).toEqual([IDLE])
  timers[0]?.run()
  expect(loads).toEqual(['x-busy'])
})

test('an element without a box that is shown before the browser is idle loads at once', () => {
  const { el, loads } = watch('x-shown', '<x-shown>Closed</x-shown>')
  see(el, 0, false)
  see(el, 1, true)
  expect(loads).toEqual(['x-shown'])
  idle[0]?.run()
  expect(loads).toEqual(['x-shown'])
})

test('an element below the fold keeps waiting until it is near the viewport', () => {
  const { el, loads } = watch('x-below', '<x-below>Below</x-below>')
  see(el, 1, false)
  expect([loads, idle, timers]).toEqual([[], [], []])
  see(el, 1, true)
  expect(loads).toEqual(['x-below'])
})

test('an element that has left the page asks for nothing', () => {
  const { el, loads } = watch('x-gone', '<x-gone>Gone</x-gone>')
  el.remove()
  see(el, 0, false)
  expect([loads, idle, timers]).toEqual([[], [], []])
})

/** A `commandfor` button is pressed: the browser sends the element a `command`. */
function press(el: Element, command: string): void {
  const source = document.createElement('button')
  el.dispatchEvent(Object.assign(new Event('command'), { command, source }))
}

test('the button of an element loads it at once, and the last press reaches it once it is defined', async () => {
  const { el, loads } = watch('x-asked', '<x-asked>Closed</x-asked>')
  see(el, 0, false)
  press(el, '--toggle')
  // Nothing happened, so the visitor presses again: one toggle, not two.
  press(el, '--toggle')
  expect(loads).toEqual(['x-asked'])
  const heard: unknown[] = []
  el.addEventListener('command', (e) => heard.push(Reflect.get(e, 'command')))
  customElements.define('x-asked', class extends HTMLElement {})
  await customElements.whenDefined('x-asked')
  await Promise.resolve()
  expect(heard).toEqual(['--toggle'])
  // From now on the element hears its own events.
  press(el, '--close')
  await Promise.resolve()
  expect(heard).toEqual(['--toggle', '--close'])
})

test('a button does not reach an element of a page that is gone', async () => {
  const { el, loads } = watch('x-left', '<x-left>Closed</x-left>')
  press(el, '--open')
  expect(loads).toEqual(['x-left'])
  let heard = 0
  el.addEventListener('command', () => heard++)
  stop?.()
  customElements.define('x-left', class extends HTMLElement {})
  await customElements.whenDefined('x-left')
  await Promise.resolve()
  expect(heard).toBe(0)
})

/** A definition whose first `fails` requests are lost. */
function lose(tag: string, fails: number) {
  document.body.innerHTML = `<${tag}>Text</${tag}>`
  let asked = 0
  const errors: unknown[] = []
  const heard = (e: Event) => errors.push(Reflect.get(e, 'detail'))
  document.body.addEventListener('fyrqo:element-error', heard, { once: true })
  const lost = new TypeError('Failed to fetch dynamically imported module')
  stop = watchElements(
    { [tag]: [() => (++asked > fails ? Promise.resolve() : Promise.reject(lost)), 'load'] },
    '200px',
    IDLE,
    FALLBACK,
  )
  return { lost, errors, asked: () => asked }
}
const settled = () => new Promise<void>((done) => queueMicrotask(() => queueMicrotask(done)))

test('a definition that is lost on its way is asked for once more, after a pause', async () => {
  const { asked, errors } = lose('x-lost', 1)
  await settled()
  expect([asked(), errors, timers.map(({ ms }) => ms)]).toEqual([1, [], [IDLE]])
  timers[0]?.run()
  await settled()
  expect([asked(), errors, timers.length]).toEqual([2, [], 1])
})

test('a definition that is lost twice is an error, and is not asked for again', async () => {
  const { asked, errors, lost } = lose('x-lost-twice', 2)
  await settled()
  timers[0]?.run()
  await settled()
  expect([asked(), errors, timers.length]).toEqual([2, [lost], 1])
})

test('a page that is gone asks for nothing more', async () => {
  const { asked } = lose('x-lost-left', 1)
  await settled()
  stop?.()
  timers[0]?.run()
  expect(asked()).toBe(1)
})
