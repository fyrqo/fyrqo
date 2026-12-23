import './setup.ts'
import { afterEach, describe, expect, test } from 'bun:test'
import { morph, ready, remember } from '../../src/dom/morph.ts'

/*
 * Custom elements that hold a layout, such as the app shell of a component library, over page changes: they and what
 * they did to the server's markup stay, and take what the server changed.
 */

let made = 0
/** The page as the server sends it first, with its custom elements defined after that, as in a browser. */
function first(html: string, define: Record<string, CustomElementConstructor> = {}): void {
  document.body.innerHTML = html
  remember()
  for (const [name, code] of Object.entries(define)) customElements.define(name, code)
}
const open = (html: string): void =>
  morph(document.body, new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html').body)
function $<T extends Element = HTMLElement>(selector: string): T {
  const el = document.querySelector<T>(selector)
  if (!el) throw new Error(`no ${selector}`)
  return el
}
const texts = (selector: string): (string | null)[] =>
  [...document.querySelectorAll(selector)].map((el) => el.textContent)

afterEach(() => {
  document.body.innerHTML = ''
})

/** An app shell: it marks itself and its parts, and hears about `heading`. */
function shell(): [string, CustomElementConstructor, string[]] {
  const heard: string[] = []
  class Shell extends HTMLElement {
    static observedAttributes = ['heading']
    connectedCallback() {
      // (A browser runs no custom element in a document that is only parsed.)
      if (!document.contains(this)) return
      this.classList.add('ready')
      this.querySelector('aside')?.setAttribute('popover', 'auto')
    }
    attributeChangedCallback(name: string, _: string | null, value: string | null) {
      if (document.contains(this)) heard.push(`${name}=${value}`)
    }
  }
  return [`x-shell-${++made}`, Shell, heard]
}
const PAGES = ['orders', 'people', 'reports']
/** A layout with the shell around the page. */
const layout =
  (tag: string) =>
  (page: string, main = `<h1>${page}</h1>`, { heading = 'Shop', pages = PAGES, more = '' } = {}) =>
    `<div><${tag} heading="${heading}"${more}><aside><b class="space">Acme</b><nav>${pages
      .map((p) => `<a href="/${p}"${p === page ? ' aria-current="page"' : ''}>${p}</a>`)
      .join(
        '',
      )}</nav><textarea name="note"></textarea><details><summary>Help</summary>…</details>` +
    `</aside><main><fyrqo-outlet>${main}</fyrqo-outlet></main></${tag}></div>`

describe('a custom element in a layout', () => {
  test('stays with all that is in it when another page opens, which takes the place of the page', () => {
    const [tag, code] = shell()
    const page = layout(tag)
    first(page('orders'), { [tag]: code })
    const parts = [tag, 'aside', 'nav', 'a[href="/people"]', 'textarea', 'details', 'main'].map($)
    $<HTMLTextAreaElement>('textarea').value = 'call Ada'
    $('details').setAttribute('open', '')
    // What its own script and those of the app changed.
    $('.space').textContent = 'Northwind'
    $('a[href="/reports"]').hidden = true
    let clicks = 0
    $('.space').addEventListener('click', () => clicks++)

    for (const name of ['people', 'orders', 'people']) {
      open(page(name, `<h1>${name}</h1><p>All ${name}</p>`))
      expect(texts('fyrqo-outlet *')).toEqual([name, `All ${name}`])
      expect(texts('[aria-current]')).toEqual([name])
    }
    // The same address again, after a change.
    open(page('people', '<h1>people</h1><p>One more</p>'))
    expect(texts('fyrqo-outlet *')).toEqual(['people', 'One more'])

    expect(
      [tag, 'aside', 'nav', 'a[href="/people"]', 'textarea', 'details', 'main'].map($),
    ).toEqual(parts)
    expect($<HTMLTextAreaElement>('textarea').value).toBe('call Ada')
    expect($('details').hasAttribute('open')).toBe(true)
    expect($(tag).className).toBe('ready')
    expect($('aside').getAttribute('popover')).toBe('auto')
    expect($('a[href="/reports"]').hidden).toBe(true)
    $('.space').click()
    expect([$('.space').textContent, clicks]).toEqual(['Northwind', 1])
  })

  test('takes what the server changes in it: an attribute it hears about, texts and nodes', () => {
    const [tag, code, heard] = shell()
    const page = layout(tag)
    first(page('orders'), { [tag]: code })
    const [element, people] = [$(tag), $('a[href="/people"]')]
    $<HTMLTextAreaElement>('textarea').value = 'call Ada'
    heard.length = 0

    open(page('orders', '', { heading: 'Shop (2)', pages: ['orders', 'people', 'files'] }))
    expect($(tag)).toBe(element)
    expect(heard).toEqual(['heading=Shop (2)'])
    expect(texts('nav a')).toEqual(['orders', 'people', 'files'])
    expect(document.querySelector('a[href="/reports"]')).toBeNull()
    open(page('orders', '', { pages: ['new', ...PAGES, 'files'] }))
    expect(texts('nav a')).toEqual(['new', 'orders', 'people', 'reports', 'files'])
    expect($(tag).getAttribute('heading')).toBe('Shop')
    expect([$(tag) === element, people.isConnected]).toEqual([true, true])
    expect($<HTMLTextAreaElement>('textarea').value).toBe('call Ada')
  })

  test('starts again when it cannot take a change: an attribute it does not hear about, or nodes it changed', () => {
    const [tag, code] = shell()
    const page = layout(tag)
    first(page('orders'), { [tag]: code })
    const start = $(tag)
    // `class` is where it keeps its own.
    open(page('orders', '', { more: ' class="wide"' }))
    expect($(tag)).not.toBe(start)
    expect($(tag).className).toBe('wide ready')

    // Nodes it added where the server changes nothing do not matter.
    const kept = $(tag)
    $('details').append(document.createElement('i'))
    open(page('people', '', { more: ' class="wide"' }))
    expect([$(tag) === kept, document.querySelectorAll('i').length]).toEqual([true, 1])
    // On the way to a change they do: the server's nodes cannot be told from its own.
    $('nav').prepend(document.createElement('i'))
    open(page('reports', '', { more: ' class="wide"' }))
    expect($(tag)).not.toBe(kept)
    expect(texts('[aria-current]')).toEqual(['reports'])
    expect($(tag).className).toBe('wide ready')
  })

  test('starts again when it put what the server changes into another order', () => {
    const tag = `x-sorted-${++made}`
    const page = (names: string[], more = '') =>
      `<${tag}><h2>Fruit${more}</h2><ul>${names.map((n) => `<li id="${n[0]}">${n}</li>`).join('')}</ul>` +
      `<div><p>${names[0]}</p><p>${names[1]}</p></div></${tag}><fyrqo-outlet></fyrqo-outlet>`
    first(page(['apple', 'bread', 'corn']), {
      [tag]: class extends HTMLElement {
        connectedCallback() {
          if (!document.contains(this)) return
          for (const list of this.querySelectorAll('ul, div'))
            list.append(...[...list.children].reverse())
        }
      },
    })
    const start = $(tag)
    // Where the server changes nothing its order stays.
    open(page(['apple', 'bread', 'corn'], ' (3)'))
    expect([$(tag) === start, texts('h2, li')]).toEqual([
      true,
      ['Fruit (3)', 'corn', 'bread', 'apple'],
    ])
    // A text, a node that goes and one that is new.
    for (const names of [
      ['avocado', 'bread', 'corn'],
      ['bread', 'corn'],
      ['bread', 'corn', 'dill'],
    ]) {
      const before = $(tag)
      open(page(names, ' (3)'))
      expect(texts('li')).toEqual([...names].reverse())
      expect(texts('p')).toEqual([names[1] ?? '', names[0] ?? ''])
      expect($(tag)).not.toBe(before)
    }
  })

  test('leaves what a script sorted in it as it is while the server sends the same', () => {
    const [tag, code] = shell()
    const [item, itemCode] = shell()
    const page = (title: string): string =>
      `<${tag}><b>${title}</b><ul>${PAGES.map((p) => `<li><${item} heading="${p}">${p}</${item}></li>`).join('')}</ul>` +
      `</${tag}><fyrqo-outlet></fyrqo-outlet>`
    first(page('one'), { [tag]: code, [item]: itemCode })
    // The visitor drags the last one to the top.
    $('ul').prepend($('li:last-child'))
    const sorted = [...document.querySelectorAll(item)]
    open(page('two'))
    expect(texts('b')).toEqual(['two'])
    expect([...document.querySelectorAll(item)]).toEqual(sorted)
    expect(texts('li')).toEqual(['reports', 'orders', 'people'])
    expect(sorted.map((el) => el.getAttribute('heading'))).toEqual(['reports', 'orders', 'people'])
  })

  test('gets another text as another node: its slot tells it of that, and not of a change in the same one', () => {
    const tag = `x-label-${++made}`
    const page = (label: string) => `<${tag}>${label}<b>${label}</b></${tag}>`
    first(page('one'), { [tag]: class extends HTMLElement {} })
    const el = $(tag)
    const [text, bold] = el.childNodes
    const inside = bold?.firstChild
    open(`${page('one')}<fyrqo-outlet>1</fyrqo-outlet>`)
    expect(el.firstChild === text).toBe(true)
    open(`${page('two')}<fyrqo-outlet>2</fyrqo-outlet>`)
    expect([$(tag) === el, el.textContent]).toEqual([true, 'twotwo'])
    expect([el.firstChild === text, el.lastChild === bold]).toEqual([false, true])
    expect(bold?.firstChild === inside).toBe(true)
  })

  test('is not moved, and neither is what is in it, when something before it goes or comes', () => {
    const tag = `x-calm-${++made}`
    const moves: string[] = []
    const page = (notices: string[], name: string): string =>
      `${notices.map((n) => `<p class="${n}">${n}</p>`).join('')}<${tag}><i>${notices}</i><${tag}></${tag}></${tag}>` +
      `<fyrqo-outlet>${name}</fyrqo-outlet>`
    first(page(['sale', 'news'], 'one'), {
      [tag]: class extends HTMLElement {
        connectedCallback() {
          moves.push('in')
        }
        disconnectedCallback() {
          moves.push('out')
        }
      },
    })
    moves.length = 0
    const element = $(tag)
    const added = document.body.insertBefore(document.createElement('div'), $(tag))
    added.setAttribute('data-fyrqo-keep', '')
    for (const notices of [['news'], [], ['sale', 'news'], ['sale']]) {
      open(page(notices, notices.join()))
      expect(texts('p')).toEqual(notices)
      expect(texts('fyrqo-outlet')).toEqual([notices.join()])
    }
    expect([$(tag) === element, moves, added.isConnected]).toEqual([true, [], true])
  })

  test('starts again when it is a field and the server sends another one: what was typed is not for that', () => {
    const tag = `x-field-${++made}`
    const page = (name: string, hint: string): string =>
      `<${tag} name="${name}" hint="${hint}"></${tag}><fyrqo-outlet></fyrqo-outlet>`
    first(page('settings', 'Find a setting'), {
      [tag]: class extends HTMLElement {
        static formAssociated = true
        static observedAttributes = ['name', 'hint']
        typed = ''
      },
    })
    const typed = () => Reflect.get($(tag), 'typed')
    Reflect.set($(tag), 'typed', 'dark mode')
    open(page('settings', 'Find one of 12 settings'))
    expect(typed()).toBe('dark mode')
    open(page('projects', 'Find a project'))
    expect(typed()).toBe('')
  })

  test('starts again when what the server sent for it is not known, and stays from then on', () => {
    const [tag, code] = shell()
    const page = layout(tag)
    customElements.define(tag, code)
    // Defined before its markup could be noted: it has changed itself by then.
    first(page('orders'))
    const start = $(tag)
    open(page('people'))
    const next = $(tag)
    expect([next === start, next.className]).toEqual([false, 'ready'])
    open(page('reports'))
    expect([$(tag) === next, next.className]).toEqual([true, 'ready'])
    expect(texts('fyrqo-outlet *')).toEqual(['reports'])
  })

  test('keeps its own rules for what is in it: other custom elements, and what is persisted', () => {
    const [outer, code] = shell()
    const [inner, innerCode] = shell()
    const page = (tab: string, played: string, search: string): string =>
      `<${outer}><${inner}${search}><b>${tab}</b></${inner}><div data-persist="player">${played}</div>` +
      `</${outer}><fyrqo-outlet></fyrqo-outlet>`
    first(page('one', 'a', ''), { [outer]: code, [inner]: innerCode })
    const kept = [$(outer), $(inner), $('[data-persist]')]
    $('[data-persist]').innerHTML = '<p>playing</p><p>1:20</p>'
    open(page('two', 'b', ''))
    expect([$(outer), $(inner), $('[data-persist]')]).toEqual(kept)
    expect([texts('b'), texts('p')]).toEqual([['two'], ['playing', '1:20']])
    // The one inside starts again, and the one around it stays.
    open(page('two', 'b', ' class="open"'))
    expect([$(outer) === kept[0], $(inner) === kept[1]]).toEqual([true, false])
    expect($(inner).className).toBe('open ready')
    expect($('[data-persist]')).toBe(kept[2] as HTMLElement)
  })

  test('gives the fields in it back what the server sends once their form holds another record', () => {
    const [tag, code] = shell()
    const page = (id: number): string =>
      `<${tag}><form action="/search"><input type="hidden" name="in" value="${id}"><input name="q"></form>` +
      `<input name="title" form="edit" value=""></${tag}>` +
      `<fyrqo-outlet><form id="edit" action="/orders/${id}"></form></fyrqo-outlet>`
    first(page(1), { [tag]: code })
    const type = () => {
      $<HTMLInputElement>('[name=q]').value = 'lamp'
      $<HTMLInputElement>('[name=title]').value = 'My order'
    }
    const typed = () => [
      $<HTMLInputElement>('[name=q]').value,
      $<HTMLInputElement>('[name=title]').value,
    ]
    const element = $(tag)
    type()
    open(page(1))
    expect(typed()).toEqual(['lamp', 'My order'])
    open(page(2))
    expect(typed()).toEqual(['', ''])
    expect($(tag)).toBe(element)
  })
})

describe('a shadow root that the server writes', () => {
  /** The page as the browser parses it when it loads one: the root is there, and its `<template>` is not. */
  const load = (html: string): void => {
    document.body.innerHTML = html
    for (const t of document.querySelectorAll('template')) {
      t.parentElement?.attachShadow({ mode: 'open' }).append(t.content)
      t.remove()
    }
    remember()
  }
  const open = (html: string): void => {
    const next = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html')
    expect(ready(next, new Headers())).toBe(true)
    morph(document.body, next.body)
  }

  test('is told from another one by what the server sent, not by what its element made of it', () => {
    const tag = `x-shell-${++made}`
    const page = (text: string, root = 'waits'): string =>
      `<${tag}><template shadowrootmode="open"><i>${root}</i><slot></slot></template>` +
      `<fyrqo-outlet>${text}</fyrqo-outlet></${tag}>`
    load(page('one'))
    const shell = $(tag)
    const root = (): string | null | undefined => $(tag).shadowRoot?.querySelector('i')?.textContent
    customElements.define(
      tag,
      class extends HTMLElement {
        connectedCallback() {
          const i = this.shadowRoot?.querySelector('i')
          if (i) i.textContent = 'started'
        }
      },
    )
    for (const text of ['two', 'three']) {
      open(page(text))
      expect([$(tag) === shell, root(), $(tag).textContent]).toEqual([true, 'started', text])
    }
    open(page('four', 'waits again'))
    expect([$(tag) === shell, $(tag).textContent]).toEqual([false, 'four'])
  })

  test('stays with its element inside another element of the layout', () => {
    const [outer, inner] = [`x-shell-${++made}`, `x-shell-${++made}`]
    const page = (text: string, root = 'menu'): string =>
      `<${outer}><${inner}><template shadowrootmode="open"><i>${root}</i></template></${inner}>` +
      `<fyrqo-outlet>${text}</fyrqo-outlet></${outer}>`
    load(page('one'))
    for (const tag of [outer, inner]) customElements.define(tag, class extends HTMLElement {})
    for (const root of ['menu', 'other']) {
      // (The second time for elements that came with a page change.)
      open(page('two', root))
      const [shell, menu] = [$(outer), $(inner)]
      for (const text of ['three', 'four']) {
        open(page(text, root))
        expect([$(outer) === shell, $(inner) === menu, shell.textContent]).toEqual([
          true,
          true,
          text,
        ])
      }
      expect(menu.shadowRoot?.textContent).toBe(root)
    }
  })
})

test('an element that is to be kept stays, also with another shadow root from the server', () => {
  const page = (text: string): string => `<section data-persist="player">${text}</section>`
  document.body.innerHTML = page('one')
  const player = $('section')
  player.attachShadow({ mode: 'open' }).innerHTML = '<i>one</i>'
  const template = '<template shadowrootmode="open"><i>two</i></template>'
  const next = new DOMParser().parseFromString(page(template), 'text/html')
  expect(ready(next, new Headers())).toBe(true)
  morph(document.body, next.body)
  expect([$('section') === player, player.textContent, player.shadowRoot?.textContent]).toEqual([
    true,
    'one',
    'one',
  ])
})

describe('any other custom element', () => {
  test('in the page starts again with other markup, and so does one of a page without a layout around it', () => {
    const [tag, code] = shell()
    const markup = (n: number): string => `<${tag} heading="${n}"><b>${n}</b></${tag}>`
    for (const page of [
      (n: number) => `<fyrqo-outlet>${markup(n)}</fyrqo-outlet>`,
      (n: number) => `<main>${markup(n)}</main>`,
    ]) {
      first(page(1), customElements.get(tag) ? {} : { [tag]: code })
      const start = $(tag)
      open(page(2))
      expect([$(tag) === start, texts('b')]).toEqual([false, ['2']])
      const next = $(tag)
      open(page(2))
      expect($(tag)).toBe(next)
    }
  })

  test('shows the page that is open when its definition arrives between two pages', () => {
    const [tag, code] = shell()
    const page = (text: string): string => `<main><${tag}><b>${text}</b></${tag}></main>`
    first(page('one'))
    open(page('two'))
    customElements.define(tag, code)
    open(page('one'))
    expect(texts('b')).toEqual(['one'])
  })
})

test('a `<template>` becomes the one the server sends', () => {
  const page = (text: string): string => `<main><template><b>${text}</b></template></main>`
  first(page('one'))
  const template = $<HTMLTemplateElement>('template')
  open(page('one'))
  expect($<HTMLTemplateElement>('template')).toBe(template)
  open(page('two'))
  expect($<HTMLTemplateElement>('template').content.textContent).toBe('two')
})
