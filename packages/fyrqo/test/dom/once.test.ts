import './setup.ts'
import { describe, expect, test } from 'bun:test'
import { isSignal } from '#core'
import { hydrate, render } from '../../src/dom/index.ts'
import { islands, mismatches } from './islands.ts'

/*
 * A component is made once for as long as it is shown, wherever it stands and whatever it returns. Made again, it
 * would lose its state: a dialog that opens would be gone at once.
 */

/** What the component returns, and what of it changes with `on`. */
const BODIES = {
  'an element': '<div>{on.value ? <b>on</b> : null}</div>',
  'a fragment with a Show': '<><i /><Show when={on.value}><b>on</b></Show></>',
  'a fragment with a condition': '<><i />{on.value ? <b>on</b> : null}</>',
  'a fragment with a text': "<><i />{on.value ? 'on' : ''}</>",
  'a fragment in a fragment': '<><i /><><Show when={on.value}><b>on</b></Show></></>',
  'a Show': '<Show when={on.value}><b>on</b></Show>',
  'a condition': '<>{on.value ? <b>on</b> : null}</>',
  'a list': "<><i /><For each={on.value ? ['on'] : []}>{(one) => <b>{one}</b>}</For></>",
  'an own component': '<><i /><Inner /></>',
}
/** Where the component stands. */
const PLACES = {
  alone: '<Many />',
  'in a ternary': '{a.value ? <Many /> : null}',
  'in an &&': '{a.value && <Many />}',
  'in a Show': '<Show when={a.value}><Many /></Show>',
  'in a Show with a function': '<Show when={a.value}>{() => <Many />}</Show>',
  'in a list': '<For each={a.value ? [1] : []}>{() => <Many />}</For>',
  'in a map': '{(a.value ? [1] : []).map(() => <Many />)}',
  'in a list with keys': '<For each={a.value ? [1] : []} key={(one) => one}>{() => <Many />}</For>',
  'in a boundary': '<ErrorBoundary fallback="no">{a.value ? <Many /> : null}</ErrorBoundary>',
  'in a component': '{a.value ? <Around><Many /></Around> : null}',
}

const source = (app: string, body: string, shown: boolean): string => `
import { ErrorBoundary, For, Show, signal } from '#core'
export const a = signal(${shown})
export const on = signal(false)
export const other = signal('x')
export const items = signal([1])
export let made = 0
function Around(props) { return <>{other.value}{props.children}</> }
function Inner() { return <Show when={on.value}><b>on</b></Show> }
function Many() { made++; return ${body} }
export function App() { return ${app} }`

const { serve } = islands('once')

/** The app in the page: drawn there, or taken over from the HTML of the server. */
async function open(code: string, hydrated: boolean) {
  const { el, Comp, browser: m } = await serve(code, 'App')
  const wrong = mismatches(el)
  if (!hydrated) el.textContent = ''
  const stop = (hydrated ? hydrate : render)(() => Comp({}), el)
  expect(wrong).toEqual([])
  const set = (name: string, value: unknown): void => {
    const s = m[name]
    if (isSignal(s)) Reflect.set(s, 'value', value)
  }
  return { m, el, stop, set }
}

const WAYS = [
  ['drawn', false],
  ['taken over', true],
] as const

describe.each(WAYS)('in a page that is %s', (_way, hydrated) => {
  describe.each(Object.entries(PLACES))('a component %s', (_place, place) => {
    test.each(Object.entries(BODIES))('is made once when it returns %s', async (_body, body) => {
      for (const shown of [true, false]) {
        const { m, el, stop, set } = await open(
          source(`<main onClick={() => on.value}>${place}</main>`, body, shown),
          hydrated,
        )
        set('a', true)
        expect(el.textContent).not.toContain('on')
        for (const now of [true, false, true]) {
          set('on', now)
          set('other', `x${now}`)
          const seen = { made: m.made, on: el.textContent?.includes('on') }
          expect(seen).toEqual({ made: 1, on: now })
        }
        set('a', place === PLACES.alone)
        set('on', false)
        set('on', true)
        expect(m.made).toBe(1)
        stop()
        el.remove()
      }
    })
  })

  test('one keeps its state when what stands beside it changes', async () => {
    const app =
      '<><i onClick={() => on.value} />{other.value}{a.value ? <Many /> : null}{items.value.length}</>'
    const { m, el, stop, set } = await open(source(app, BODIES['a Show'], true), hydrated)
    set('on', true)
    const shown = el.querySelector('b')
    set('other', 'y')
    set('items', [1, 2])
    expect([m.made, el.textContent]).toEqual([1, 'yon2'])
    expect(el.querySelector('b') === shown).toBe(true)
    stop()
  })

  test.each(['', ' key={(one) => one}'])('so does one in a row of a list%s', async (key) => {
    const app = `<ul onClick={() => on.value}><For each={items.value}${key}>{() => <><i />{a.value ? <Many /> : null}</>}</For></ul>`
    const { m, el, stop, set } = await open(source(app, BODIES['a Show'], true), hydrated)
    set('on', true)
    const shown = el.querySelector('b')
    set('items', [3, 1])
    expect([m.made, el.querySelectorAll('b').length]).toEqual([2, 2])
    expect(el.querySelectorAll('b')[1] === shown).toBe(true)
    set('items', [1])
    expect([m.made, el.querySelector('b') === shown]).toEqual([2, true])
    stop()
  })
})
