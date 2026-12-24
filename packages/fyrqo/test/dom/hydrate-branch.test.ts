import 'fake-indexeddb/auto'
import { describe, expect, test } from 'bun:test'
import { hydrate } from '../../src/dom/index.ts'
import { withoutComments } from '../core/markup.ts'
import { click, identical, islands, mismatches, nodes } from './islands.ts'

/*
 * The browser can want another branch than the server sent: a saved setting, a search parameter, the time. Two
 * branches with the same tags fit each other, so the island keeps the nodes and shows its own texts and attributes.
 */
const { serve } = islands('branch')

const attributes = (el: Element | null): Record<string, string> =>
  Object.fromEntries([...(el?.attributes ?? [])].map((a) => [a.name, a.value]))

/** Two branches with the same tags, `a` and `b`: which one shows depends on `on`. */
const PAIR = {
  a: '<a class="buy" href="/buy" title="Buy" data-plan="free"><b>Buy</b> Pro</a>',
  b: '<a class="cancel on" href="/cancel" aria-label="Cancel Pro" onClick={() => said.value = "cancel"}><b>Cancel</b> Pro</a>',
}

const FORMS: Record<string, string> = {
  'a ternary': `{on.value ? ${PAIR.b} : ${PAIR.a}}`,
  Show: `<Show when={on.value} fallback={${PAIR.a}}>${PAIR.b}</Show>`,
  'a switch': `{() => { switch (on.value) { case true: return ${PAIR.b}; default: return ${PAIR.a} } }}`,
  'a list': `<For each={[1]}>{() => <>{on.value ? ${PAIR.b} : ${PAIR.a}}</>}</For>`,
}

describe('a branch the server did not send', () => {
  for (const [form, view] of Object.entries(FORMS)) {
    test(`${form}: shows its own text, attributes and handler on the server's nodes`, async () => {
      const source = `import { For, Show, signal } from 'fyrqo'
export function Plan(props) {
  'use island'
  const on = signal(props.on)
  const said = signal('')
  return <div><p>${view}</p><button onClick={() => on.value = !on.value}>switch</button><output>{said.value}</output></div>
}`
      for (const on of [true, false]) {
        const { el, Comp } = await serve(source, 'Plan', { on: !on })
        const want = await serve(source, 'Plan', { on })
        const reports = mismatches(el)
        const before = [...el.querySelectorAll('*')]
        hydrate(() => Comp({ on }), el)
        expect(reports).toEqual([])
        expect(identical([...el.querySelectorAll('*')], before)).toBe(true)
        expect(el.querySelector('a')?.outerHTML).toBe(
          want.el.querySelector('a')?.outerHTML as string,
        )
        click(el.querySelector('a'))
        expect(el.querySelector('output')?.textContent).toBe(on ? 'cancel' : '')
        click(el.querySelector('button'))
        const other = await serve(source, 'Plan', { on: !on })
        expect(attributes(el.querySelector('a'))).toEqual(attributes(other.el.querySelector('a')))
      }
    })
  }

  for (const [name, storage] of [
    ['IndexedDB', "'indexeddb'"],
    ["a driver of the app's own", 'later'],
  ] as const)
    test(`a cart in ${name}: the HTML waits for it as the browser does`, async () => {
      const source = `import { Show, signal } from 'fyrqo'
import { defineStore, useStore } from 'fyrqo/store'
const later = { get: async () => undefined, set: async () => {}, remove: async () => {} }
const shop = defineStore('waits-${name.length}', () => ({ items: signal([]) }), {
  scope: 'browser',
  persist: { storage: ${storage} },
})
export function Cart() {
  'use island'
  const cart = useStore(shop)
  globalThis.cartRead = cart.$ready
  return <div><Show when={cart.$hydrated.value} fallback={<p class="skeleton">Loading cart…</p>}>
    <ul><li>{cart.items.value.length || 'Your cart is empty'}</li></ul>
  </Show></div>
}`
      const { el, Comp } = await serve(source, 'Cart')
      expect(el.textContent).toBe('Loading cart…')
      // Nor does the server say so once its own render has gone on.
      await Reflect.get(globalThis, 'cartRead')
      const reports = mismatches(el)
      const skeleton = el.querySelector('p')
      hydrate(() => Comp({}), el)
      expect(reports).toEqual([])
      expect(el.querySelector('p') === skeleton).toBe(true)
      await Reflect.get(globalThis, 'cartRead')
      expect(el.textContent).toBe('Your cart is empty')
    })

  test('the whole island can be one: its root changes too', async () => {
    const source = `export function Mute(props) {
  'use island'
  return props.on ? <button class="unmute" aria-label="Unmute">Unmute</button> : <button class="mute" aria-label="Mute">Mute</button>
}`
    const { el, Comp } = await serve(source, 'Mute', { on: false })
    const button = el.querySelector('button')
    hydrate(() => Comp({ on: true }), el)
    expect(el.innerHTML).toBe('<button class="unmute" aria-label="Unmute">Unmute</button>')
    expect(el.querySelector('button') === button).toBe(true)
  })

  test('components of other files, each with an island of its own', async () => {
    const button = (name: string, attributes: string) => `import { signal } from 'fyrqo'
export function ${name}(props) {
  const n = signal(props.n)
  return <button ${attributes} onClick={() => n.value++}>♥ {n.value}</button>
}`
    const others = {
      'Like.tsx': button('Like', 'class="like" aria-label="Like"'),
      'Unlike.tsx': button('Unlike', 'class="unlike on" aria-label="Unlike"'),
    }
    const source = `import { Like } from './Like.tsx'
import { Unlike } from './Unlike.tsx'
export function Post(props) {
  'use island'
  return <article>{props.on ? <Unlike n={props.n} /> : <Like n={props.n} />}</article>
}`
    for (const on of [true, false]) {
      const { el, Comp } = await serve(source, 'Post', { on: !on, n: 1 }, 'Post', others)
      const want = await serve(source, 'Post', { on, n: 1 }, 'Post', others)
      const button = el.querySelector('button')
      hydrate(() => Comp({ on, n: 1 }), el)
      expect(el.innerHTML).toBe(want.html)
      expect(el.querySelector('button') === button).toBe(true)
      click(button)
      expect(button?.textContent).toBe('♥ 2')
    }
  })

  test('a class or an attribute that only one of them has comes and goes', async () => {
    const source = `export function Tabs(props) {
  'use island'
  return <nav>{['a', 'b'].map((tab) => props.tab === tab
    ? <a class="tab active" aria-current="page" href="#">{tab}</a>
    : <a class="tab" href="#">{tab}</a>)}{props.busy
    ? <button disabled type="button">Save</button>
    : <button type="button">Save</button>}</nav>
}`
    const states = [
      { tab: 'a', busy: true },
      { tab: 'b', busy: false },
    ]
    for (const [was, now] of [states, [...states].reverse()]) {
      const { el, Comp } = await serve(source, 'Tabs', was)
      const want = await serve(source, 'Tabs', now)
      const before = [...el.querySelectorAll('*')]
      hydrate(() => Comp({ ...now }), el)
      expect([...el.querySelectorAll('*')].map(attributes)).toEqual(
        [...want.el.querySelectorAll('*')].map(attributes),
      )
      expect(identical([...el.querySelectorAll('*')], before)).toBe(true)
    }
  })

  test('so does one with a value, also if nothing else tells the two apart', async () => {
    const pairs = [
      ['<p class={p.kind}>{p.a}</p>', '<p>{p.b}</p>'],
      ['<p class={p.kind}>{p.a}</p>', '<p class="hint">{p.b}</p>'],
      ['<p class={p.kind} title={p.a}>{p.a}</p>', '<p title={p.b}>{p.b}</p>'],
      ['<p><b style={{ color: p.kind }}>{p.a}</b></p>', '<p><b>{p.b}</b></p>'],
      ['<button disabled={true && p.a}>{p.a}</button>', '<button>{p.b}</button>'],
      ['<svg><path class={p.kind} /></svg>', '<svg><path /></svg>'],
    ]
    const state = { a: 'a', b: 'b', kind: 'red' }
    const seen = (el: Element) =>
      [...el.querySelectorAll('*')].map((one) => {
        const { style, ...own } = attributes(one)
        return [one.tagName, own, (one as HTMLElement).style?.color, one.textContent]
      })
    for (const [a, b] of pairs)
      for (const on of [true, false]) {
        const source = `export function Note(p) { 'use island'; return <div>{p.on ? ${a} : ${b}}</div> }`
        const { el, Comp } = await serve(source, 'Note', { ...state, on: !on })
        const want = await serve(source, 'Note', { ...state, on })
        const before = [...el.querySelectorAll('*')]
        hydrate(() => Comp({ ...state, on }), el)
        expect(seen(el)).toEqual(seen(want.el))
        expect(identical([...el.querySelectorAll('*')], before)).toBe(true)
      }
  })

  test('a custom element keeps the attributes it gave itself', async () => {
    const source = `export function Entry(props) {
  'use island'
  return <p>{props.member
    ? <x-button href="/app" size="big">Open</x-button>
    : <x-button href="/login" disabled title={props.why}>Sign in</x-button>}</p>
}`
    const { el, Comp } = await serve(source, 'Entry', { member: false, why: 'Guest' })
    const button = el.querySelector('x-button')
    // What the element does when its code arrives, before that of the island.
    for (const [name, value] of Object.entries({ role: 'button', tabindex: '0', size: 'medium' }))
      button?.setAttribute(name, value)
    hydrate(() => Comp({ member: true }), el)
    expect(el.querySelector('x-button') === button).toBe(true)
    expect(button?.textContent).toBe('Open')
    const own = { href: '/app', role: 'button', size: 'big', tabindex: '0' }
    expect(attributes(button)).toMatchObject(own)
    expect(button?.hasAttribute('disabled')).toBe(false)
  })

  test('data for a custom element is one of its properties, also when the name has a dash', async () => {
    const source = `import { signal } from 'fyrqo'
export function Table(props) {
  'use island'
  const pinned = signal(['3'])
  return <div>
    <x-table rows={props.rows} page-sizes={[10, 20]} pinned-rows={pinned.value} row-label={props.label} {...props.more} />
    <button onClick={() => pinned.value = [...pinned.value, '4']}>Pin</button>
  </div>
}`
    const more = { 'sort-by': { name: 'up' }, 'max-rows': 5, 'aria-busy': false, class: ['a', 'b'] }
    const props = { rows: [{ id: 1 }], label: 'Row', more }
    const { el, Comp } = await serve(source, 'Table', props)
    const table = el.querySelector('x-table') as Element
    const names = ['rows', 'pageSizes', 'pinnedRows', 'sortBy']
    const data = () => names.map((name) => Reflect.get(table, name))
    hydrate(() => Comp(props), el)
    expect(data()).toEqual([[{ id: 1 }], [10, 20], ['3'], { name: 'up' }])
    click(el.querySelector('button'))
    expect(data()).toEqual([[{ id: 1 }], [10, 20], ['3', '4'], { name: 'up' }])
    // The island has the data already: it is not in the HTML a second time.
    const own = { 'row-label': 'Row', 'max-rows': '5', 'aria-busy': 'false', class: 'a b' }
    expect(attributes(table)).toEqual(own)
  })

  test('an element that shows nothing has nothing of the other one in it', async () => {
    const views: [filled: string, empty: string][] = [
      [
        '<table><tbody><tr><td>{props.n}</td></tr></tbody></table>',
        '<table><tbody><tr><td></td></tr></tbody></table>',
      ],
      ['<b class="badge">{props.n}</b>', '<b class="badge"></b>'],
      ['<b class="badge">{props.n}</b>', '<b></b>'],
      ['<i class="icon">x</i>', '<i class="icon"></i>'],
      ['<div class="result"><b>done</b></div>', '<div class="spinner"></div>'],
      ['<div class="result">{props.n}</div>', '<div class="spinner"></div>'],
      ['<p><em>{props.n}</em> <i>!</i></p>', '<p><em></em> <i>!</i></p>'],
    ]
    for (const [filled, empty] of views) {
      const source = `export function Cell(props) {
  'use island'
  return <section>{props.on ? ${filled} : ${empty}}<u>{props.n}</u></section>
}`
      for (const on of [false, true]) {
        const { el, Comp } = await serve(source, 'Cell', { on: !on, n: 3 })
        const want = await serve(source, 'Cell', { on, n: 3 })
        const u = el.querySelector('u')
        hydrate(() => Comp({ on, n: 3 }), el)
        expect(withoutComments(el.innerHTML)).toBe(withoutComments(want.html))
        expect(el.querySelector('u') === u).toBe(true)
      }
    }
  })

  test('an icon is told from those with the same tags, and compared with few of them', async () => {
    const icon = (i: number) =>
      `const Icon${i} = (p) => <svg viewBox="0 0 24 24" width={p.size}><path d="M${i} 0h${i}" /></svg>`
    const source = `${Array.from({ length: 30 }, (_, i) => icon(i)).join('\n')}
export function Icons(props) {
  'use island'
  return <p>{Array.from({ length: 20 }, () => props.play ? <Icon3 size={16} /> : <Icon4 size={16} />)}</p>
}`
    const paths = (el: Element) => [
      ...new Set([...el.querySelectorAll('path')].map((path) => path.getAttribute('d'))),
    ]
    for (const [play, d] of [
      [true, 'M3 0h3'],
      [false, 'M4 0h4'],
    ] as const) {
      const { el, Comp } = await serve(source, 'Icons', { play: true })
      let reads = 0
      const read = Element.prototype.getAttribute
      Element.prototype.getAttribute = function (name) {
        reads++
        return read.call(this, name)
      }
      try {
        hydrate(() => Comp({ play }), el)
      } finally {
        Element.prototype.getAttribute = read
      }
      expect(paths(el)).toEqual([d])
      // Each of 20 with each of 30 would be 1,200 at least.
      if (play) expect(reads).toBeLessThan(300)
    }
  })

  test('its bindings win over what the other branch left', async () => {
    const source = `export function Row(props) {
  'use island'
  return <ul>{props.done
    ? <li class="done" title={props.title}>Done: {props.name}</li>
    : <li hidden id={props.id}>Open: {props.name}</li>}</ul>
}`
    const props = { title: 'T', id: 'i', name: 'x' }
    for (const done of [true, false]) {
      const { el, Comp } = await serve(source, 'Row', { ...props, done: !done })
      const want = await serve(source, 'Row', { ...props, done })
      const reports = mismatches(el)
      hydrate(() => Comp({ ...props, done }), el)
      expect(reports).toEqual([])
      expect(attributes(el.querySelector('li'))).toEqual(attributes(want.el.querySelector('li')))
      expect(el.textContent).toBe(want.el.textContent as string)
    }
  })

  test('where one ends with a value and the other does not, each shows its own', async () => {
    const source = `export function Hello(props) {
  'use island'
  return <div>{props.on
    ? ${'{view}'}
    : ${'{other}'}}</div>
}`
    const views = [
      '<p>Hi {props.name}</p>',
      '<p>Hi </p>',
      '<p>{props.name}</p>',
      '<p>Guest</p>',
      '<p><b>x</b>{props.name}</p>',
      '<p><b>y</b></p>',
      '<p>{props.none}</p>',
      '<p textContent={props.name} />',
      '<p innerHTML={"<b>" + props.name + "</b>"} />',
    ]
    for (const view of views)
      for (const other of [...views, '<p></p>']) {
        const code = source.replace('{view}', view).replace('{other}', other)
        const { el, Comp } = await serve(code, 'Hello', { on: false, name: 'Bob' })
        const want = await serve(code, 'Hello', { on: true, name: 'Bob' })
        hydrate(() => Comp({ on: true, name: 'Bob' }), el)
        const shown = `${view} after ${other}: ${el.textContent}`
        expect(shown).toBe(`${view} after ${other}: ${want.el.textContent}`)
      }
  })
})

describe('the same branch keeps what others added to it', () => {
  const VIEW = `import { signal } from 'fyrqo'
export function Page(props) {
  'use island'
  const n = signal(0)
  return <section class="page">
    <button class="save" type="button" onClick={() => n.value++}>Save {n.value}</button>
    <x-tabs class="tabs" label="Tabs"><button slot="tab">One</button></x-tabs>
    <details><summary>More</summary>Text</details>
    <div contenteditable="true">Write here</div>
    <noscript><p>Turn on <b>scripts</b></p></noscript>
    <style>{'.a'} b</style>
    <style>.a &gt; b {'{'} color: red {'}'}</style>
  </section>
}`

  test('attributes and classes of elements, extensions and scripts', async () => {
    const { el, Comp } = await serve(VIEW, 'Page')
    const save = el.querySelector('.save')
    save?.setAttribute('aria-describedby', 'tip-1')
    save?.setAttribute('data-extension', 'on')
    save?.classList.add('is-visible')
    const tabs = el.querySelector('x-tabs')
    tabs?.classList.add('hydrated')
    tabs?.setAttribute('role', 'tablist')
    const tab = tabs?.querySelector('button')
    tab?.setAttribute('role', 'tab')
    tab?.setAttribute('aria-selected', 'true')
    const before = el.innerHTML
    const reports = mismatches(el)
    hydrate(() => Comp({}), el)
    expect(reports).toEqual([])
    expect(el.innerHTML).toBe(before)
    click(save)
    expect(save?.textContent).toBe('Save 1')
  })

  test('a class, a style and a state that a script changed', async () => {
    const { el, Comp } = await serve(
      `import { signal } from 'fyrqo'
export function Reveal() {
  'use island'
  const n = signal(0)
  return <div class="reveal" style="opacity: 0" aria-expanded="false"><button onClick={() => n.value++}>{n.value}</button><x-pick selected="0" label="Size"></x-pick></div>
}`,
      'Reveal',
    )
    const box = el.querySelector('div') as HTMLElement
    box.setAttribute('class', 'is-in reveal')
    box.setAttribute('style', 'opacity: 1')
    box.setAttribute('aria-expanded', 'true')
    // A custom element that the visitor used before the island started.
    el.querySelector('x-pick')?.setAttribute('selected', '2')
    const before = el.innerHTML
    const reports = mismatches(el)
    hydrate(() => Comp({}), el)
    expect(reports).toEqual([])
    expect(el.innerHTML).toBe(before)
  })

  test('what a script put into an element that shows nothing of its own', async () => {
    const filled: [view: string, change: (own: Element) => void][] = [
      ['<ins class="ad" data-slot="1"></ins>', (own) => own.setAttribute('data-status', 'done')],
      ['<x-tabs></x-tabs>', () => {}],
      ['<div ref={(el) => {}}></div>', () => {}],
      ['<div contenteditable="true"></div>', () => {}],
    ]
    for (const [view, change] of filled) {
      const { el, Comp } = await serve(
        `export function Page(props) {
  'use island'
  return <section>{props.on ? ${view} : <b>none</b>}<u>{props.n}</u></section>
}`,
        'Page',
        { on: true, n: 1 },
      )
      const own = el.querySelector('section')?.firstElementChild as Element
      own.innerHTML = '<canvas></canvas><p>text</p>'
      change(own)
      const before = el.innerHTML
      const all = nodes(el)
      const reports = mismatches(el)
      hydrate(() => Comp({ on: true, n: 1 }), el)
      expect(reports).toEqual([])
      expect(el.innerHTML).toBe(before)
      expect(identical(nodes(el), all)).toBe(true)
    }
  })

  test('what a script or the visitor changed in the HTML of a value', async () => {
    const html =
      '<details><summary>More</summary>Text</details><x-code>let a</x-code><img src="a.png">'
    const source = `export function Post(props) { 'use island'; return <article innerHTML={props.html} /> }`
    const { el, Comp } = await serve(source, 'Post', { html })
    el.querySelector('details')?.setAttribute('open', '')
    el.querySelector('x-code')?.setAttribute('role', 'figure')
    const before = nodes(el)
    hydrate(() => Comp({ html }), el)
    expect(identical(nodes(el), before)).toBe(true)
    expect(el.querySelector('details')?.hasAttribute('open')).toBe(true)
    // Another value takes its place all the same, also one that only has other pictures.
    const { el: old, Comp: Post } = await serve(source, 'Post', { html: '<img src="a.png">' })
    hydrate(() => Post({ html: '<img src="b.png">' }), old)
    expect(old.innerHTML).toBe('<article><img src="b.png"></article>')
  })

  test('a drawing stays when it is the same one, not when only its title is', async () => {
    const path = (d: string): string => `<title>Theme</title><path d="${d}"/>`
    const svg = (d: string): string => `<svg viewBox="0 0 9 9">${path(d)}</svg>`
    const views: [view: string, html: (d: string) => string][] = [
      ['<i innerHTML={props.html} />', svg],
      ['<svg viewBox="0 0 9 9" innerHTML={props.html} />', path],
      ['<i innerHTML={props.html} />', (d) => `${svg('M0 0')} Theme ${svg(d)}`],
    ]
    for (const [view, html] of views) {
      const source = `export function Theme(props) { 'use island'; return ${view} }`
      // The saved theme is dark, which the server cannot know.
      for (const [d, same] of [
        ['M1 1', true],
        ['M2 2', false],
      ] as const) {
        const { el, Comp } = await serve(source, 'Theme', { html: html('M1 1') })
        const before = nodes(el)
        hydrate(() => Comp({ html: html(d) }), el)
        expect([...el.querySelectorAll('path')].at(-1)?.getAttribute('d')).toBe(d)
        expect(identical(nodes(el), before)).toBe(same)
      }
    }
  })

  test('a text beside a drawing is the one of the state, and what others changed around it stays', async () => {
    const source = `export function Count(props) { 'use island'; return <div innerHTML={props.html} /> }`
    const html = (n: number): string =>
      `${n} items <svg><path d="M1 1"/></svg><details><summary>More</summary>Text</details>`
    const { el, Comp } = await serve(source, 'Count', { html: html(2) })
    hydrate(() => Comp({ html: html(3) }), el)
    expect(el.textContent).toBe('3 items MoreText')
    const { el: same, Comp: Same } = await serve(source, 'Count', { html: html(2) })
    same.querySelector('details')?.setAttribute('open', '')
    const before = nodes(same)
    hydrate(() => Same({ html: html(2) }), same)
    expect(identical(nodes(same), before)).toBe(true)
  })

  test('details the visitor opened, and a text written in place', async () => {
    const { el, Comp } = await serve(VIEW, 'Page')
    const details = el.querySelector('details')
    details?.setAttribute('open', '')
    const text = el.querySelector('[contenteditable]') as HTMLElement
    text.firstChild?.replaceWith('Written')
    const reports = mismatches(el)
    hydrate(() => Comp({}), el)
    expect(reports).toEqual([])
    expect(details?.hasAttribute('open')).toBe(true)
    expect(text.innerHTML).toBe('Written')
  })

  test('what a script put into an element that is empty in the source', async () => {
    const { el, Comp } = await serve(
      `export function Shop() {
  'use island'
  return <section><div id="map"></div><button type="button" onClick={() => {}}>Find</button></section>
}`,
      'Shop',
    )
    const map = el.querySelector('#map') as HTMLElement
    map.innerHTML = '<canvas></canvas> © Maps'
    const before = nodes(el)
    const reports = mismatches(el)
    hydrate(() => Comp({}), el)
    expect(reports).toEqual([])
    expect(identical(nodes(el), before)).toBe(true)
  })

  test('noscript, which the browser reads as text', async () => {
    const { el, Comp } = await serve(VIEW, 'Page')
    const noscript = el.querySelector('noscript') as HTMLElement
    noscript.textContent = noscript.innerHTML
    const reports = mismatches(el)
    hydrate(() => Comp({}), el)
    expect(reports).toEqual([])
  })

  test('only the templates that are shown are parsed, and no icon', async () => {
    const items = Array.from(
      { length: 20 },
      (_, i) => `const Item${i} = () => <li class="i${i}"><b>${i}</b></li>`,
    )
    const source = `${items.join('\n')}
const icon = '<svg viewBox="0 0 24 24"><path d="M0 0h3"/><circle r="2"/></svg>'
export function Menu(props) {
  'use island'
  return <ul><Item3 /><Item4 />{Array.from({ length: 9 }, () => <li class="icon" innerHTML={icon} />)}</ul>
}`
    const { el, Comp } = await serve(source, 'Menu')
    const before = nodes(el)
    const parsed: string[] = []
    const kinds = [Element.prototype, HTMLTemplateElement.prototype].flatMap((proto) => {
      const own = Object.getOwnPropertyDescriptor(proto, 'innerHTML')
      return own ? [{ proto, own }] : []
    })
    for (const { proto, own } of kinds)
      Object.defineProperty(proto, 'innerHTML', {
        ...own,
        set(html: string) {
          parsed.push(html)
          own.set?.call(this, html)
        },
      })
    try {
      hydrate(() => Comp({}), el)
    } finally {
      for (const { proto, own } of kinds) Object.defineProperty(proto, 'innerHTML', own)
    }
    expect(identical(nodes(el), before)).toBe(true)
    // The list, two items, and the item around an icon.
    expect(parsed).toHaveLength(4)
  })

  test('nothing is written where nothing differs', async () => {
    const { el, Comp } = await serve(VIEW, 'Page')
    const written: string[] = []
    const observer = new MutationObserver((records) => {
      for (const r of records) written.push(`${r.type} ${r.target.nodeName} ${r.attributeName}`)
    })
    observer.observe(el, { attributes: true, characterData: true, childList: true, subtree: true })
    const before = nodes(el)
    hydrate(() => Comp({}), el)
    await Promise.resolve()
    expect(written).toEqual([])
    expect(identical(nodes(el), before)).toBe(true)
  })
})
