import { afterEach, expect, test } from 'bun:test'
import { signal } from '#core'
import { hydrate, render } from '../../src/dom/index.ts'
import { type Component, islands, mismatches } from './islands.ts'

/* The `value` that an element is given, and the one that a visitor chooses. */

const { load, serve } = islands('values')
afterEach(() => document.body.replaceChildren())

test('what the visitor chose stays chosen when the list grows, and the state still wins', async () => {
  const { all } = (await load(
    `import { For } from 'fyrqo'
    export const all = {
      City: (p) => (
        <select value={p.value} onChange={p.onChange}>
          <For each={p.list.value}>{(o) => <option value={o}>{o}</option>}</For>
        </select>
      ),
    }`,
    'dom',
  )) as unknown as { all: { City: Component } }
  const list = signal(['ber', 'par'])
  const city = signal('par')
  render(
    // It only sends the choice, and leaves its state as it is.
    () =>
      all.City({
        list,
        get value() {
          return city.value
        },
        onChange: () => {},
      }),
    document.body,
  )
  const select = document.body.querySelector('select') as HTMLSelectElement
  expect(select.value).toBe('par')
  select.value = 'ber'
  select.dispatchEvent(new Event('change', { bubbles: true }))
  list.value = ['ber', 'par', 'rom']
  await Bun.sleep(0)
  expect(select.value).toBe('ber')
  city.value = 'rom'
  expect(select.value).toBe('rom')
  list.value = ['rom', 'ber', 'par']
  await Bun.sleep(0)
  expect(select.value).toBe('rom')
})

test('a value that is no number, or none, does not stop an island', async () => {
  const source = `export function Bars(p) {
    'use island'
    return <div><progress value={p.v.value} max="4" /><meter value={p.v.value} /><li value={p.v.value} /></div>
  }`
  const v = signal<number | undefined>(Number.NaN)
  const { el, Comp } = await serve(source, 'Bars', { v })
  const problems = mismatches(el)
  hydrate(() => Comp({ v }), el)
  const values = (): (string | null)[] =>
    [...(el.firstElementChild?.children ?? [])].map((x) => x.getAttribute('value'))
  expect(values()).toEqual(['NaN', 'NaN', 'NaN'])
  v.value = 2
  expect(values()).toEqual(['2', '2', '2'])
  // A bar without a value has no end yet.
  v.value = undefined
  expect([values(), problems]).toEqual([[null, null, null], []])
})
