import { describe, expect, test } from 'bun:test'
import { hydrate, render } from '../../src/dom/index.ts'
import { click, islands, mismatches, nodes } from './islands.ts'

/*
 * A browser that translates the page changes it behind the island's back. Chrome puts `<font><font>…</font></font>` in
 * the place of every text, and does so again for each new one. Firefox keeps the texts and takes every comment out,
 * the marks of the regions included.
 */
const { serve } = islands('translated')

const TRANSLATORS: Record<string, (root: Element) => void> = {
  'Chrome (a <font> for each text)': (root) => {
    for (const n of nodes(root)) {
      if (n.nodeType !== 3 || !n.nodeValue?.trim() || n.parentElement?.closest('font')) continue
      const font = document.createElement('font')
      font.append(document.createElement('font'))
      font.firstElementChild?.append(n.nodeValue)
      n.parentNode?.replaceChild(font, n)
    }
  },
  'Firefox (no comments)': (root) => {
    for (const n of nodes(root)) if (n.nodeType === 8) n.parentNode?.removeChild(n)
  },
}

const source = `import { For, Show, signal } from 'fyrqo'
export function Cart(props) {
  'use island'
  const n = signal(props.n)
  const said = signal('')
  const more = () => { n.value++; said.value = 'added ' + n.value }
  return <section>
    <p>Total: {n.value * 12} euros</p>
    <p>{n.value} of {n.value * 2}</p>
    <p>{n.value > 1 ? 'Order sent' : 'Nothing sent yet'}</p>
    <p><Show when={n.value % 2} fallback="even">odd</Show>, <Show when={n.value > 1}>many</Show>!</p>
    <ul><li>first</li><For each={Array.from({ length: n.value }, (_, i) => i)}>{(i) => <li>No {i} of {n.value}</li>}</For><li>last</li></ul>
    <button onClick={more}>One more</button><output>{said.value}</output>
  </section>
}`

/** What the island says for `n`, after a click on its button or before any. */
const said = (n: number, clicked = true): string =>
  [
    `Total: ${n * 12} euros`,
    `${n} of ${n * 2}`,
    n > 1 ? 'Order sent' : 'Nothing sent yet',
    `${n % 2 ? 'odd' : 'even'}, ${n > 1 ? 'many' : ''}!`,
    `first${Array.from({ length: n }, (_, i) => `No ${i} of ${n}`).join('')}last`,
    `One more${clicked ? `added ${n}` : ''}`,
  ].join('')

for (const [translator, translate] of Object.entries(TRANSLATORS)) {
  describe(`a page translated by ${translator}`, () => {
    for (const [start, mount] of Object.entries({ hydrated: hydrate, drawn: render }))
      test(`an island that was ${start} shows each new value once, and its handlers run to the end`, async () => {
        const { el, Comp } = await serve(source, 'Cart', { n: 1 })
        const end = mount(() => Comp({ n: 1 }), el)
        for (let n = 1; n < 5; n++) {
          translate(el)
          expect(el.textContent).toBe(said(n, n > 1))
          click(el.querySelector('button'))
          expect(el.textContent).toBe(said(n + 1))
        }
        translate(el)
        end()
        expect(el.textContent).toBe('')
      })

    test('an island that starts afterwards shows its values once, too', async () => {
      const { el, Comp } = await serve(source, 'Cart', { n: 1 })
      translate(el)
      hydrate(() => Comp({ n: 1 }), el)
      expect(el.textContent).toBe(said(1, false))
      for (let n = 2; n < 5; n++) {
        click(el.querySelector('button'))
        expect(el.textContent).toBe(said(n))
        translate(el)
      }
    })
  })
}

test('an island keeps the server HTML that Chrome translated before it started', async () => {
  const { el, Comp } = await serve(source, 'Cart', { n: 2 })
  Object.values(TRANSLATORS)[0]?.(el)
  const button = el.querySelector('button')
  const items = [...el.querySelectorAll('li')]
  const reports = mismatches(el)
  hydrate(() => Comp({ n: 2 }), el)
  expect(reports).toEqual([])
  expect(el.querySelector('button') === button).toBe(true)
  expect([...el.querySelectorAll('li')].every((li, i) => li === items[i])).toBe(true)
  // Each value is the island's own. A fixed text stays translated, unless `compare()` runs on the page.
  const fixed = ['Total: ', ' euros', ' of ', ', ', '!', 'first', 'No ', 'last', 'One more']
  const translated = [...el.querySelectorAll('font')].map((font) => font.textContent)
  expect(translated.filter((text) => !fixed.includes(text))).toEqual([])
})

test('the children of a translated island stay translated', async () => {
  const { el, Comp, data } = await serve(
    `import { signal } from 'fyrqo'
export function Fold(props) {
  'use island'
  const n = signal(0)
  return <div><button onClick={() => n.value++}>{n.value}</button>{props.children}</div>
}
export function Page() { return <Fold>A <b>long</b> story</Fold> }`,
    'Fold',
    {},
    'Page',
  )
  for (const when of ['before', 'after']) {
    Object.values(TRANSLATORS)[0]?.(el)
    const fonts = [...el.querySelectorAll('div > font, b > font')]
    expect(fonts).toHaveLength(3)
    if (when === 'before') hydrate(() => Comp(JSON.parse(data)), el)
    else click(el.querySelector('button'))
    expect(fonts.every((font) => el.contains(font))).toBe(true)
    expect(el.textContent).toBe(`${when === 'before' ? 0 : 1}A long story`)
  }
})

test('what a script puts next to a value stays, and nothing outside the place of a value is ever touched', async () => {
  const { el, Comp } = await serve(
    `import { signal } from 'fyrqo'
export function Sum(props) {
  'use island'
  const n = signal(0)
  return <p><i>a</i>{n.value}<i>z</i><button onClick={() => n.value++}>+</button></p>
}`,
    'Sum',
  )
  hydrate(() => Comp({}), el)
  const [first, last] = el.querySelectorAll('i')
  const mark = document.createElement('mark')
  last?.previousSibling?.before(mark)
  click(el.querySelector('button'))
  expect(el.textContent).toBe('a1z+')
  expect(mark.parentNode === first?.parentNode).toBe(true)
  // The value itself was taken away: its place is cleared for the new one.
  mark.previousSibling?.remove()
  click(el.querySelector('button'))
  expect(el.textContent).toBe('a2z+')
  expect([...el.querySelectorAll('i')].every((i) => i === first || i === last)).toBe(true)
})

test('nodes of an island that a script took away do not leave others of them behind', async () => {
  const { el, Comp } = await serve(
    `import { For, signal } from 'fyrqo'
export function Items(props) {
  'use island'
  const items = signal(['a', 'b', 'c'])
  const list = () => <For each={items.value}>{(i) => <li>{i}</li>}</For>
  return <div>
    <ul>{list()}<li>end</li></ul>
    <ol><li>start</li>{list()}</ol>
    <p>All: {items.value.map((i) => <b>{i}</b>)}</p>
    <button onClick={() => { items.value = ['d'] }}>new</button>
  </div>
}`,
    'Items',
  )
  for (const start of [hydrate, render]) {
    start(() => Comp({}), el)
    expect(el.textContent).toBe('abcendstartabcAll: abcnew')
    for (const gone of el.querySelectorAll('ul > li:first-child, ol > li:nth-child(2), p > b'))
      if (gone.textContent !== 'c') gone.remove()
    click(el.querySelector('button'))
    expect(el.textContent).toBe('dendstartdAll: dnew')
  }
})
