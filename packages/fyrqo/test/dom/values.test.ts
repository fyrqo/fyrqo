import { afterEach, describe, expect, test } from 'bun:test'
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

describe('a choice that somebody takes back', () => {
  const source = `import { For } from 'fyrqo'
    const Options = (p) => <For each={p.list.value}>{(o) => <option value={o}>{o}</option>}</For>
    export const all = {
      after: (p) => <form><select value={p.city.value} onChange={p.hear}><Options list={p.list} /></select></form>,
      before: (p) => <form><select onChange={p.hear} value={p.city.value}><Options list={p.list} /></select></form>,
      input: (p) => <form><select onInput={p.hear} value={p.city.value}><Options list={p.list} /></select></form>,
      spread: (p) => <form><select {...{ onChange: p.hear, value: p.city.value }}><Options list={p.list} /></select></form>,
    }`
  const orders = ['after', 'before', 'input', 'spread'] as const

  const pause = () => new Promise((done) => setTimeout(done))

  /** A list of cities in which the visitor chooses `par`, which `hear` is told. */
  const choose = async (order: (typeof orders)[number], hear: (e: Event) => void) => {
    const { all } = (await load(source, 'dom')) as unknown as { all: Record<string, Component> }
    const list = signal(['ber', 'par'])
    const city = signal('ber')
    document.body.replaceChildren()
    render(() => all[order]?.({ list, city, hear: (e: Event) => hear(e) }), document.body)
    const select = document.querySelector('select') as HTMLSelectElement
    select.value = 'par'
    for (const type of ['input', 'change']) select.dispatchEvent(new Event(type, { bubbles: true }))
    await pause()
    /** What is chosen once other options came. */
    const after = async (...options: string[]): Promise<string> => {
      list.value = options
      await pause()
      return select.value
    }
    return { select, city, after }
  }

  test.each(orders)('by the app, past its state: %s', async (order) => {
    const page = await choose(order, (e) => {
      ;(e.target as HTMLSelectElement).value = 'ber'
    })
    expect(page.select.value).toBe('ber')
    expect(await page.after('ber', 'par', 'rom')).toBe('ber')
  })

  test.each(orders)('by the state, for one that has no option yet: %s', async (order) => {
    let set: (() => void) | undefined
    const page = await choose(order, () => set?.())
    set = () => {
      page.city.value = 'rom'
    }
    page.select.value = 'ber'
    for (const type of ['input', 'change'])
      page.select.dispatchEvent(new Event(type, { bubbles: true }))
    expect(await page.after('ber', 'par', 'rom')).toBe('rom')
  })

  test('by a reset of the form', async () => {
    const page = await choose('after', () => {})
    expect(page.select.value).toBe('par')
    page.select.form?.reset()
    await pause()
    expect(page.select.value).toBe('ber')
    expect(await page.after('ber', 'par', 'rom')).toBe('ber')
  })
})

test('a select in a row that goes leaves nothing on its form', async () => {
  const { all } = (await load(
    `import { For, Show } from 'fyrqo'
    const City = (p) => <select value={p.value}><option value="ber">b</option><option value="par">p</option></select>
    export const all = {
      Rows: (p) => <form><For each={p.rows.value}>{(r) => <p><City value={r} /></p>}</For></form>,
      One: (p) => <form><Show when={p.rows.value.length}><City value="ber" /></Show></form>,
    }`,
    'dom',
  )) as unknown as { all: Record<string, Component> }
  for (const name of ['Rows', 'One']) {
    const rows = signal(['ber', 'par'])
    document.body.replaceChildren()
    render(() => all[name]?.({ rows }), document.body)
    const form = document.querySelector('form') as HTMLFormElement
    const heard = new Set<unknown>()
    const { addEventListener, removeEventListener } = form
    form.addEventListener = (...args: Parameters<typeof addEventListener>) => {
      heard.add(args[1])
      addEventListener.apply(form, args)
    }
    form.removeEventListener = (...args: Parameters<typeof removeEventListener>) => {
      heard.delete(args[1])
      removeEventListener.apply(form, args)
    }
    for (const select of form.querySelectorAll('select'))
      for (const value of ['par', 'ber', 'par']) {
        select.value = value
        select.dispatchEvent(new Event('change', { bubbles: true }))
      }
    expect([name, heard.size]).toEqual([name, name === 'Rows' ? 2 : 1])
    rows.value = []
    expect([name, form.querySelectorAll('select').length, heard.size]).toEqual([name, 0, 0])
  }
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
