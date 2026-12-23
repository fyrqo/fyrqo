import { afterEach, expect, test } from 'bun:test'
import { type RenderContext, renderToString, ssr, c as ssrCall } from '#server/runtime'
import { hydrate } from '../../src/dom/index.ts'
import { morph } from '../../src/dom/morph.ts'
import { type Component, islands, press } from './islands.ts'

/*
 * An island on two pages: what the visitor did in it stays, and its children are those of the page that is open.
 * Both pages are rendered by the server's code, and the island runs as compiled for the browser. It is started by hand:
 * the loader (loader.test.ts) takes no double click.
 */
const { load } = islands('morph-children')

const ctx: RenderContext = { resolveIsland: () => '/island.js', islands: [], dev: false }

/** An island with a counter, and a button that hides its children. */
const panel = (children = '{props.children}') => `import { Show, signal } from 'fyrqo'
export function Panel(props) {
  'use island'
  const count = signal(0)
  const open = signal(true)
  return (
    <section>
      <button class="count" onDblClick={() => count.value++}>{count.value}</button>
      <button class="fold" onDblClick={() => (open.value = !open.value)}>{open.value ? 'Hide' : 'Show'}</button>
      <Show when={open.value}>${children}</Show>
    </section>
  )
}`

/** Renders pages with the island `Panel` of `source` around `children`, and opens one after the other. */
async function site(source = panel()) {
  const server = await load(source, 'ssr')
  const browser = await load(source, 'dom')
  const island = (children: string, props: object = {}): string =>
    renderToString(
      () =>
        ssrCall(server.Panel as Component, {
          ...props,
          get children() {
            return children.includes('<') ? ssr([children]) : children
          },
        }),
      ctx,
    )
  const body = (html: string): HTMLElement =>
    new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html').body
  document.body.innerHTML = ''
  const $ = (selector: string): HTMLElement => {
    const el = document.querySelector<HTMLElement>(selector)
    if (!el) throw new Error(`no ${selector}`)
    return el
  }
  return {
    $,
    island,
    open: (html: string) => morph(document.body, body(html)),
    /** Starts the island, as the loader does. */
    start: () => {
      const el = $('fyrqo-island')
      const start = browser.__fi_Panel as Component
      return hydrate(() => start(JSON.parse(el.getAttribute('data-p') ?? '')), el)
    },
    texts: (selector: string) => [...document.querySelectorAll(selector)].map((n) => n.textContent),
  }
}

afterEach(() => {
  document.body.innerHTML = ''
})

test('an island keeps its state and what is typed in its children, which are those of the page that opens', async () => {
  const { $, island, open, start, texts } = await site()
  const form = '<form><input name="note"><div class="box"><p>terms</p></div></form>'
  open(island(`<h1>Orders</h1>${form}`))
  start()
  press($('.count'))
  press($('.count'))
  const field = $('input') as HTMLInputElement
  field.value = 'call back'
  $('.box').scrollTop = 40
  const [host, box] = [$('fyrqo-island'), $('.box')]

  open(island(`<h1>Invoices</h1>${form}<p id="new">due today</p>`))
  expect($('fyrqo-island') === host).toBe(true)
  expect(texts('.count')).toEqual(['2'])
  expect(texts('h1, #new')).toEqual(['Invoices', 'due today'])
  expect($('input') === field).toBe(true)
  expect(field.value).toBe('call back')
  expect($('.box') === box && box.scrollTop).toBe(40)
  // And back.
  open(island(`<h1>Orders</h1>${form}`))
  expect(texts('h1, #new')).toEqual(['Orders'])
  expect(field.value).toBe('call back')
  press($('.count'))
  expect(texts('.count')).toEqual(['3'])
})

test('children that the server sends as before are left alone, with what the page made of them', async () => {
  const { $, island, open, start } = await site()
  open(island('<p>slide 1</p><p>slide 2</p>'))
  start()
  for (const p of document.querySelectorAll('p')) p.hidden = p.textContent === 'slide 2'
  open(`<h1>Next</h1>${island('<p>slide 1</p><p>slide 2</p>')}`)
  expect($('h1').textContent).toBe('Next')
  expect([...document.querySelectorAll('p')].map((p) => p.hidden)).toEqual([false, true])
})

test('an island hides all of its children after a page change, and shows them again', async () => {
  const { $, island, open, start, texts } = await site()
  open(island('<p>one</p>'))
  start()
  open(island('<h2>two</h2><p>three</p><p>four</p>'))
  const seen = [...document.querySelectorAll('h2, p')]
  for (const shown of [[], ['two', 'three', 'four'], [], ['two', 'three', 'four']]) {
    press($('.fold'))
    expect(texts('h2, p')).toEqual(shown)
  }
  expect([...document.querySelectorAll('h2, p')].every((n, i) => n === seen[i])).toBe(true)
})

test('a panel that the visitor closed stays closed, and opens with the children of the page', async () => {
  const { $, island, open, start, texts } = await site()
  open(island('<p>one</p>'))
  start()
  press($('.count'))
  press($('.fold'))
  open(island('<p>two</p><p>three</p>'))
  expect(texts('.fold, p')).toEqual(['Show'])
  open(island('<p>four</p>'))
  press($('.fold'))
  expect(texts('.count, .fold, p')).toEqual(['1', 'Hide', 'four'])
})

test("a choice among options that are the children stays while the list does, and is the next page's otherwise", async () => {
  const { $, island, open, start } = await site(panel('<select>{props.children}</select>'))
  const options = (...names: string[]) => names.map((n) => `<option>${n}</option>`).join('')
  open(island(options('red', 'green', 'blue')))
  start()
  const list = $('select') as HTMLSelectElement
  list.value = 'blue'
  // The same list with a class on one of them: the choice is the visitor's.
  open(island(options('red', 'green', 'blue').replace('<option>', '<option class="new">')))
  expect([$('select') === list, list.value]).toEqual([true, 'blue'])
  open(island(options('small', 'middle', 'large')))
  expect([$('select') === list, list.value]).toEqual([true, 'small'])
  open(
    island(
      `<optgroup label="Sizes">${options('one', 'two')}<option selected>three</option></optgroup>`,
    ),
  )
  expect(list.value).toBe('three')
})

test('children that arrived late, or came late among them, are all of the island', async () => {
  const { $, island, open, start, texts } = await site()
  const late = '<fyrqo-suspense id="fq1"><p>loading</p></fyrqo-suspense>'
  open(island(late))
  start()
  press($('.count'))
  // The end of the stream.
  const [price, note] = ['12', 'in stock'].map((text) => {
    const p = document.createElement('p')
    p.textContent = text
    return p
  })
  $('#fq1').replaceWith(price as Node, note as Node)
  press($('.fold'))
  expect(texts('p')).toEqual([])
  press($('.fold'))
  expect(texts('p')).toEqual(['12', 'in stock'])
  // The router has put the late part of the next page in its place before the page changes.
  for (const text of ['15', '15', '9']) {
    open(island(late).replace(late, `<p>${text}</p><p>in stock</p>`))
    expect(texts('.count, p')).toEqual(['1', text, 'in stock'])
  }
  expect($('p') === price).toBe(true)
})

test('children that are all others stand where the ones before them stood', async () => {
  const { $, island, open, start } = await site(
    panel('<div class="in">{props.children}<i>all</i></div>'),
  )
  const items = '<p>item</p>'.repeat(12)
  open(island(items))
  start()
  const inside = () => [...$('.in').children].map((n) => n.localName)
  open(island('<h2>Nothing here</h2>'))
  expect(inside()).toEqual(['h2', 'i'])
  open(island(items))
  expect(inside()).toEqual([...Array(12).fill('p'), 'i'])
})

test('an island that has not started is that of the page that opens', async () => {
  const { $, island, open, start, texts } = await site()
  open(island('<p>one</p>'))
  const before = $('fyrqo-island')
  open(island('<p>two</p>'))
  expect($('fyrqo-island') === before).toBe(false)
  start()
  press($('.count'))
  expect(texts('.count, p')).toEqual(['1', 'two'])
})

test('an island starts again when its children are elsewhere in it too, or one of its props is another', async () => {
  for (const [view, text] of [
    ['<div>{props.children}<i>{props.children}</i></div>', '<b>one</b>'],
    ['<div title={props.children}>{props.children}</div>', 'one'],
  ] as const) {
    const { $, island, open, start, texts } = await site(panel(view))
    open(island(text))
    start()
    press($('.count'))
    open(island(text.replace('one', 'two')))
    expect(texts('.count')).toEqual(['0'])
    expect($('div').textContent).toStartWith('two')
    expect($('div').outerHTML).not.toContain('one')
  }
  const { $, island, open, start, texts } = await site()
  open(island('<p>one</p>', { record: 1 }))
  start()
  press($('.count'))
  open(island('<p>two</p>', { record: 2 }))
  expect(texts('.count, p')).toEqual(['0', 'two'])
})

test('an island among the children is one of its own', async () => {
  const { $, island, open, start, texts } = await site()
  const inner = (children: string): string =>
    `<i class="own">x</i>${island(children).replace('/island.js', '/inner.js')}`
  open(island(inner('<p>one</p>')))
  start()
  press($('.count'))
  const kept = $('fyrqo-island fyrqo-island')
  Reflect.set(kept, 'state', 'live')
  // The same children: the one inside is left alone too.
  open(island(inner('<p>one</p>')))
  open(island(`<h1>new</h1>${inner('<p>one</p>')}`))
  expect($('fyrqo-island fyrqo-island') === kept).toBe(true)
  expect(texts('h1, p')).toEqual(['new', 'one'])
  // Others inside of that one: it has not started, so it comes from the page. The outer one stays.
  open(island(inner('<p>two</p>')))
  expect(texts('.count, h1, p')).toEqual(['1', '0', 'two'])
})

test('an island that ends has the children of the page that is open, to start again with', async () => {
  const { $, island, open, start, texts } = await site()
  open(island('<p>one</p>'))
  const end = start()
  open(island('<p>two</p><p>three</p>'))
  end()
  await Promise.resolve()
  expect(texts('p')).toEqual(['two', 'three'])
  start()
  expect(texts('.count, p')).toEqual(['0', 'two', 'three'])
  expect($('section p').textContent).toBe('two')
})
