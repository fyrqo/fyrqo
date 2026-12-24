import './setup.ts'
import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { begin, mergeHead, morph, ready, remember } from '../../src/dom/morph.ts'

const parse = (html: string): HTMLElement => {
  const doc = new DOMParser().parseFromString(`<!doctype html><body>${html}</body>`, 'text/html')
  return doc.body
}
const live = (html: string): HTMLElement => {
  const el = document.createElement('body')
  el.innerHTML = html
  return el
}

describe('morph', () => {
  test('keeps unchanged nodes and patches only what differs', () => {
    const body = live(
      '<header id="h"><a href="/a" aria-current="page">A</a><a href="/b">B</a></header><main><h1>A</h1><p>one</p></main>',
    )
    const header = body.querySelector('header')
    const linkB = body.querySelectorAll('a')[1]
    morph(
      body,
      parse(
        '<header id="h"><a href="/a">A</a><a href="/b" aria-current="page">B</a></header><main><h1>B</h1><p>two</p><p>three</p></main>',
      ),
    )
    expect(body.querySelector('header')).toBe(header)
    expect(body.querySelectorAll('a')[1]).toBe(linkB)
    expect(linkB?.getAttribute('aria-current')).toBe('page')
    expect(body.querySelector('a')?.hasAttribute('aria-current')).toBe(false)
    expect(body.innerHTML).toBe(
      '<header id="h"><a href="/a">A</a><a href="/b" aria-current="page">B</a></header><main><h1>B</h1><p>two</p><p>three</p></main>',
    )
  })

  test('islands with the same inputs are left alone; changed ones are replaced', () => {
    const body = live(
      '<fyrqo-island data-c="/x.js" data-e="X" data-p="{}"><b>live state</b></fyrqo-island><fyrqo-island data-c="/y.js" data-e="Y" data-p="{&quot;n&quot;:1}"><i>1</i></fyrqo-island>',
    )
    const [x, y] = body.querySelectorAll('fyrqo-island')
    morph(
      body,
      parse(
        '<fyrqo-island data-c="/x.js" data-e="X" data-p="{}"><b>server</b></fyrqo-island><fyrqo-island data-c="/y.js" data-e="Y" data-p="{&quot;n&quot;:2}"><i>2</i></fyrqo-island>',
      ),
    )
    const [x2, y2] = body.querySelectorAll('fyrqo-island')
    expect(x2).toBe(x)
    expect(x2?.textContent).toBe('live state')
    expect(y2).not.toBe(y)
    expect(y2?.textContent).toBe('2')
  })

  test('data-persist elements survive; data-fyrqo-keep elements are not removed', () => {
    const body = live(
      '<div data-persist="player">playing</div><div data-fyrqo-keep>announcer</div><p>old</p>',
    )
    const player = body.firstElementChild
    morph(body, parse('<div data-persist="player">fresh</div><p>new</p>'))
    expect(body.firstElementChild).toBe(player)
    expect(player?.textContent).toBe('playing')
    expect(body.textContent).toContain('announcer')
    expect(body.textContent).toContain('new')
  })

  test('elements are matched by id across moves; scripts are recreated so they run', () => {
    const body = live('<p id="a">A</p><p id="b">B</p>')
    const a = body.querySelector('#a')
    morph(body, parse('<p id="b">B</p><p id="a">A!</p><script>window.__ran = 1</script>'))
    expect(body.querySelector('#a')).toBe(a)
    expect(body.lastElementChild?.tagName).toBe('SCRIPT')
    expect(body.innerHTML).toBe('<p id="b">B</p><p id="a">A!</p><script>window.__ran = 1</script>')
    // A changed inline script is replaced by a fresh element.
    const script = body.querySelector('script')
    morph(body, parse('<p id="b">B</p><p id="a">A!</p><script>window.__ran = 2</script>'))
    expect(body.querySelector('script')).not.toBe(script)
    // A script another one is put before has run already: it stays the element it is, and only the new one is
    // added (a host that adds a script of its own to some pages, before the island loader).
    const ran = body.querySelector('script')
    morph(
      body,
      parse(
        '<p id="b">B</p><p id="a">A!</p><script src="/host.js"></script><script>window.__ran = 2</script>',
      ),
    )
    const scripts = [...body.querySelectorAll('script')]
    expect(scripts.map((s) => s.getAttribute('src') ?? '')).toEqual(['/host.js', ''])
    expect(scripts[1] === ran).toBe(true)
    // And it stays when the other one goes again.
    morph(body, parse('<p id="b">B</p><p id="a">A!</p><script>window.__ran = 2</script>'))
    expect(body.querySelectorAll('script').length).toBe(1)
    expect(body.querySelector('script')).toBe(ran)
    // Different element types are replaced, text and comments updated in place.
    morph(body, parse('<section>s</section><!--c-->text'))
    expect(body.innerHTML).toBe('<section>s</section><!--c-->text')
  })
})

describe('form fields', () => {
  /** A record's form as the server sends it: `action` names the record unless the page itself does. */
  const record = (name: string, extra = '', action = ''): string =>
    `<form${action ? ` action="${action}"` : ''} method="post">${extra}<input name="name" value="${name}"><input name="nick"><textarea name="notes">${name}</textarea><textarea name="memo"></textarea><input type="checkbox" name="news" checked><select name="plan"><option value="free">free</option><option value="pro" selected>pro</option><option value="team">team</option></select><input type="radio" name="tier" value="basic" checked><input type="radio" name="tier" value="max"></form>`
  const field = <T extends Element>(body: Element, selector: string): T => {
    const el = body.querySelector<T>(selector)
    if (!el) throw new Error(`no ${selector}`)
    return el
  }
  /** What the visitor did to every field. */
  const edit = (body: Element): void => {
    field<HTMLInputElement>(body, '[name=name]').value = 'Ada draft'
    field<HTMLInputElement>(body, '[name=nick]').value = 'draft nick'
    field<HTMLTextAreaElement>(body, '[name=notes]').value = 'draft note'
    field<HTMLTextAreaElement>(body, '[name=memo]').value = 'draft memo'
    field<HTMLInputElement>(body, '[name=news]').checked = false
    field<HTMLSelectElement>(body, '[name=plan]').value = 'team'
    field<HTMLInputElement>(body, '[value=max]').checked = true
  }
  const values = (body: Element): unknown[] => [
    field<HTMLInputElement>(body, '[name=name]').value,
    field<HTMLInputElement>(body, '[name=nick]').value,
    field<HTMLTextAreaElement>(body, '[name=notes]').value,
    field<HTMLTextAreaElement>(body, '[name=memo]').value,
    field<HTMLInputElement>(body, '[name=news]').checked,
    field<HTMLSelectElement>(body, '[name=plan]').value,
    field<HTMLInputElement>(body, '[value=max]').checked,
  ]
  const DRAFT = ['Ada draft', 'draft nick', 'draft note', 'draft memo', false, 'team', true]

  test('the same form again (a refresh) keeps every edit, and the elements', () => {
    const body = live(record('Ada', '', '/records/1'))
    const name = body.querySelector('[name=name]')
    edit(body)
    morph(body, parse(record('Ada', '', '/records/1')))
    expect(values(body)).toEqual(DRAFT)
    expect(body.querySelector('[name=name]')).toBe(name)
  })

  test('a field whose default the server changed takes it; the other edits stay', () => {
    const body = live(record('Ada', '', '/records/1'))
    edit(body)
    morph(body, parse(record('Ada Lovelace', '', '/records/1')))
    expect(values(body)).toEqual([
      'Ada Lovelace',
      'draft nick',
      'Ada Lovelace',
      'draft memo',
      false,
      'team',
      true,
    ])
    // A changed default of a checkbox, a select and a radio group.
    morph(
      body,
      parse(
        record('Ada Lovelace', '', '/records/1')
          .replace(' checked><select', '><select')
          .replace('"pro" selected', '"pro"')
          .replace('"free"', '"free" selected')
          .replace('"basic" checked', '"basic"')
          .replace('"max"', '"max" checked'),
      ),
    )
    edit(body)
    field<HTMLInputElement>(body, '[name=news]').checked = true
    field<HTMLInputElement>(body, '[value=basic]').checked = true
    morph(body, parse(record('Ada Lovelace', '', '/records/1')))
    expect(values(body).slice(4)).toEqual([true, 'pro', false])
  })

  test('a form that goes to another record shows that record, whatever was typed', () => {
    // The same defaults in the fields the visitor edited: only the `action` says it is another record.
    const body = live(record('Ada', '', '/records/1'))
    edit(body)
    morph(body, parse(record('Ada', '', '/records/3')))
    expect(values(body)).toEqual(['Ada', '', 'Ada', '', true, 'pro', false])
  })

  test('so does a form that carries another record in a hidden field', () => {
    const body = live(record('Ada', '<input type="hidden" name="id" value="1">', '/save'))
    edit(body)
    morph(body, parse(record('Ada', '<input type="hidden" name="id" value="1">', '/save')))
    expect(values(body)).toEqual(DRAFT)
    morph(body, parse(record('Ada', '<input type="hidden" name="id" value="3">', '/save')))
    expect(values(body)).toEqual(['Ada', '', 'Ada', '', true, 'pro', false])
    expect(field<HTMLInputElement>(body, '[name=id]').value).toBe('3')
  })

  test('a field under another name or of another type is another field', () => {
    const body = live('<input name="a" value="1"><input name="file" value="2">')
    const [a, file] = body.querySelectorAll('input')
    if (!a || !file) throw new Error('no inputs')
    a.value = 'typed'
    file.value = 'typed'
    morph(body, parse('<input name="b" value="1"><input type="file" name="file">'))
    expect(body.querySelector('[name=b]')).toBe(a)
    expect(a.value).toBe('1')
    expect(body.querySelector('[name=file]')).toBe(file)
    expect(file.value).toBe('')
  })

  test('a multiple select keeps what was chosen, and takes the default once its options change', () => {
    const tags = (selected: string[], values = ['a', 'b', 'c']): string =>
      `<select name="tags" multiple>${values.map((v) => `<option value="${v}"${selected.includes(v) ? ' selected' : ''}>${v}</option>`).join('')}</select>`
    const chosen = (body: Element): string[] =>
      [...field<HTMLSelectElement>(body, 'select').selectedOptions].map((o) => o.value)
    const choose = (body: Element): void => {
      for (const o of field<HTMLSelectElement>(body, 'select').options) o.selected = o.value !== 'a'
    }
    const body = live(tags(['a']))
    choose(body)
    morph(body, parse(tags(['a'])))
    expect(chosen(body)).toEqual(['b', 'c'])
    // Another default: the server's.
    morph(body, parse(tags(['a', 'b'])))
    expect(chosen(body)).toEqual(['a', 'b'])
    // Another list of options (one was added before the others): what was chosen sat at a place, and the
    // option at that place is another one now. The server's default is the only choice known to be meant.
    choose(body)
    morph(body, parse(tags(['a', 'b'], ['new', 'a', 'b', 'c'])))
    expect(chosen(body)).toEqual(['a', 'b'])
  })
})

describe('the record a field belongs to is its form owner', () => {
  /**
   * An order whose fields are not all inside its form: one before it, the record id and a file after it, tied
   * by `form="order"`. The form posts to the same address for every order: only the id tells them apart.
   */
  const order = (id: string): string =>
    `<input form="order" name="before"><input type="hidden" form="order" name="id" value="${id}"><form id="order" action="/orders/save" method="post"><input name="note"></form><input form="order" name="after"><input form="order" type="file" name="file">`
  const typed = (body: Element): string[] =>
    ['before', 'note', 'after'].map(
      (name) => body.querySelector<HTMLInputElement>(`[name=${name}]`)?.value ?? '',
    )
  const type = (body: Element): void => {
    for (const name of ['before', 'note', 'after']) {
      const input = body.querySelector<HTMLInputElement>(`[name=${name}]`)
      if (input) input.value = `${name} #1`
    }
  }

  test('fields tied by form="…", before and after the form, keep the draft while the record is the same', () => {
    const body = live(order('1'))
    type(body)
    morph(body, parse(order('1')))
    expect(typed(body)).toEqual(['before #1', 'note #1', 'after #1'])
  })

  test("and take the next record's defaults once its id, outside the form, says it is another", () => {
    const body = live(order('1'))
    // The page as the server sent it (the router notes it when it starts, a morph when it ends).
    morph(body, parse(order('1')))
    const file = body.querySelector('[type=file]')
    type(body)
    let cleared = 0
    if (file instanceof HTMLInputElement)
      Object.defineProperty(file, 'value', {
        get: () => (cleared ? '' : 'C:\\fakepath\\invoice-one.pdf'),
        set: (v: string) => {
          if (v === '') cleared++
        },
      })
    morph(body, parse(order('2')))
    expect(typed(body)).toEqual(['', '', ''])
    expect(cleared).toBe(1)
  })

  test("a field tied to another form now is the new form's", () => {
    const body = live('<input form="a" name="x"><form id="a"></form><input form="a" name="y">')
    for (const input of body.querySelectorAll('input')) input.value = 'typed'
    morph(body, parse('<input form="b" name="x"><form id="b"></form><input form="b" name="y">'))
    expect([...body.querySelectorAll('input')].map((i) => i.value)).toEqual(['', ''])
  })

  test('a field tied elsewhere is not reset with the form it is inside', () => {
    const body = live(
      '<form id="search"></form><form action="/records/1"><input name="a"><input form="search" name="q"></form>',
    )
    for (const input of body.querySelectorAll('input')) input.value = 'typed'
    morph(
      body,
      parse(
        '<form id="search"></form><form action="/records/2"><input name="a"><input form="search" name="q"></form>',
      ),
    )
    expect([...body.querySelectorAll('input')].map((i) => i.value)).toEqual(['', 'typed'])
  })
})

describe('checkboxes and radios', () => {
  const boxes = (checked: boolean, action: string): string =>
    `<form action="${action}">${['', ' value=""', ' value="yes"']
      .map(
        (value) =>
          `<input type="checkbox" name="c"${value}${checked ? ' checked' : ''}><input type="radio" name="r"${value}${checked ? ' checked' : ''}>`,
      )
      .join('')}<input type="submit"><input type="hidden" name="h"></form>`
  const state = (body: Element): unknown[] =>
    [...body.querySelectorAll('input')].map((i) => [i.getAttribute('value'), i.value, i.checked])

  test('another record: checked as the server sent them, a missing value still missing', () => {
    const body = live(boxes(false, '/orders/1'))
    morph(body, parse(boxes(true, '/orders/2')))
    expect(state(body)).toEqual([
      [null, 'on', true],
      [null, 'on', false], // radios of one group: the last checked wins
      ['', '', true],
      ['', '', false],
      ['yes', 'yes', true],
      ['yes', 'yes', true],
      [null, '', false], // a submit button keeps its label
      [null, '', false],
    ])
  })

  test('a missing value and an empty one are different defaults', () => {
    const page = (value: string): string =>
      `<form action="/orders/1"><input type="checkbox" name="c"${value} checked></form>`
    const body = live(page(''))
    const box = body.querySelector('input')
    if (box) box.checked = false
    // Same record, and the server now sends `value=""`: what the box sends changed, so the server's state.
    morph(body, parse(page(' value=""')))
    expect([box?.getAttribute('value'), box?.checked]).toEqual(['', true])
  })
})

describe('form-associated custom elements', () => {
  class Field extends HTMLElement {
    static formAssociated = true
    live = ''
  }
  customElements.define('x-face', Field)
  const page = (action: string, name: string): string =>
    `<form action="${action}"><x-face name="contact" value="${name}"></x-face><x-face name="external" value=""></x-face><x-other value=""></x-other></form>`
  const els = (body: Element): Element[] => [...body.querySelectorAll('x-face, x-other')]

  test('another record replaces them, with or without a changed default; the same record keeps them', () => {
    const body = live(page('/orders/1', 'Ada'))
    const [contact, external, other] = els(body)
    morph(body, parse(page('/orders/1', 'Ada')))
    expect(els(body)).toEqual([contact, external, other] as Element[])
    morph(body, parse(page('/orders/2', 'Bea')))
    const [contact2, external2, other2] = els(body)
    expect([contact2 === contact, external2 === external, other2 === other]).toEqual([
      false,
      false,
      true,
    ])
    expect(contact2?.getAttribute('value')).toBe('Bea')
    expect(contact2).toBeInstanceOf(Field)
  })

  test('tied to a form elsewhere, they follow its record', () => {
    const tied = (action: string): string =>
      `<x-face form="f" name="a" value=""></x-face><form id="f" action="${action}"></form>`
    const body = live(tied('/orders/1'))
    const field = body.querySelector('x-face')
    morph(body, parse(tied('/orders/1')))
    expect(body.querySelector('x-face')).toBe(field)
    morph(body, parse(tied('/orders/2')))
    expect(body.querySelector('x-face')).not.toBe(field)
  })
})

describe('defined custom elements run their own DOM', () => {
  /** Like a component library's tabs: once defined, it sets roles and slots on itself and its children. */
  class Tabs extends HTMLElement {
    connectedCallback() {
      this.setAttribute('role', 'tablist')
      for (const tab of this.children) {
        tab.setAttribute('role', 'tab')
        tab.setAttribute('slot', 'tab')
      }
    }
  }
  const page = (label: string): string =>
    `<x-tabs label="${label}"><x-tab>One</x-tab><x-tab>Two</x-tab></x-tabs><x-later a="1"></x-later>`
  const roles = (): (string | null)[] =>
    [...document.querySelectorAll('x-tabs, x-tab')].map((el) => el.getAttribute('role'))

  test('the same markup again keeps the element and what it set; other markup starts it again', () => {
    // As in a page: the server's markup is noted before the element's definition (loaded later) runs.
    document.body.innerHTML = page('Code')
    remember()
    customElements.define('x-tabs', Tabs)
    const tabs = document.querySelector('x-tabs')
    expect(roles()).toEqual(['tablist', 'tab', 'tab'])
    morph(document.body, parse(page('Code')))
    expect(document.querySelector('x-tabs')).toBe(tabs)
    expect(roles()).toEqual(['tablist', 'tab', 'tab'])
    expect(document.querySelector('x-tab')?.getAttribute('slot')).toBe('tab')
    // The server sends other markup: a new element, from that markup, which sets its own again.
    morph(document.body, parse(page('Docs')))
    const next = document.querySelector('x-tabs')
    expect(next).not.toBe(tabs)
    expect(next).toBeInstanceOf(Tabs)
    expect(next?.getAttribute('label')).toBe('Docs')
    expect(roles()).toEqual(['tablist', 'tab', 'tab'])
    // And that markup again keeps the new one.
    morph(document.body, parse(page('Docs')))
    expect(document.querySelector('x-tabs')).toBe(next)
    document.body.innerHTML = ''
  })

  test('the boxes a restarted element sits in keep their scroll position', async () => {
    // As a browser does: until the new element draws its content, the box has nothing to scroll and goes to its start.
    class Filter extends HTMLElement {
      connectedCallback() {
        const box = this.parentElement
        if (box) box.scrollTop = 0
      }
    }
    customElements.define('x-filter', Filter)
    const nav = (at: string): string =>
      `<aside id="side"><x-filter>${['a', 'b']
        .map((p) => `<a href="/${p}"${p === at ? ' aria-current="page"' : ''}>${p}</a>`)
        .join('')}</x-filter></aside>`
    document.body.innerHTML = nav('a')
    remember()
    const filter = document.querySelector('x-filter')
    const side = document.getElementById('side')
    if (side) side.scrollTop = 120
    morph(document.body, parse(nav('b')))
    expect(document.querySelector('x-filter')).not.toBe(filter)
    expect(side?.scrollTop).toBe(120)
    await new Promise((done) => requestAnimationFrame(done))
    expect(side?.scrollTop).toBe(120)
    document.body.innerHTML = ''
  })

  test('a custom element that is not defined is morphed like any element', () => {
    document.body.innerHTML = page('Code')
    const later = document.querySelector('x-later')
    later?.setAttribute('b', '2')
    morph(document.body, parse(page('Code')))
    expect(document.querySelector('x-later')).toBe(later)
    expect(later?.hasAttribute('b')).toBe(false)
    document.body.innerHTML = ''
  })
})

test("`open` is the visitor's while the server sends the same, and the server's once it changes", () => {
  for (const tag of ['details', 'dialog']) {
    const page = (open: boolean, attrs = ''): string =>
      `<${tag}${open ? ' open' : ''}${attrs}><p>more</p></${tag}>`
    const body = live(page(false))
    const el = body.firstElementChild as Element
    // The page as the server sent it (the router notes it when it starts, a morph when it ends).
    morph(body, parse(page(false)))
    // Opened by the visitor; sent closed again.
    el.setAttribute('open', '')
    morph(body, parse(page(false)))
    expect(body.firstElementChild).toBe(el)
    expect(el.hasAttribute('open')).toBe(true)
    // Closed by the visitor; sent open now, where it was sent closed.
    el.removeAttribute('open')
    morph(body, parse(page(true)))
    expect(el.hasAttribute('open')).toBe(true)
    // Closed by the visitor; still sent open.
    el.removeAttribute('open')
    morph(body, parse(page(true)))
    expect(el.hasAttribute('open')).toBe(false)
    // Opened by the visitor; sent closed now, where it was sent open.
    el.setAttribute('open', '')
    morph(body, parse(page(false)))
    expect(el.hasAttribute('open')).toBe(false)
    // Every other attribute follows the server as before.
    morph(body, parse(page(false, ' class="wide"')))
    expect(el.getAttribute('class')).toBe('wide')
  }
})

test('mergeHead puts kept and new tags in the next page order, reusing kept nodes', () => {
  document.head.innerHTML =
    '<meta charset="utf-8"><style>p{color:red}</style><style>p{color:blue}</style><meta name="old">'
  const [, red, blue] = [...document.head.children]
  const next = new DOMParser().parseFromString(
    '<html><head><meta charset="utf-8"><style>p{color:blue}</style><link rel="icon" href="/i.svg"><style>p{color:red}</style><title>B</title></head><body></body></html>',
    'text/html',
  )
  mergeHead(next)
  const tags = [...document.head.children].map((el) => el.outerHTML)
  expect(tags).toEqual([
    '<meta charset="utf-8">',
    '<style>p{color:blue}</style>',
    '<link rel="icon" href="/i.svg">',
    '<style>p{color:red}</style>',
    '<title>B</title>',
  ])
  // The same style elements, moved, not recreated.
  expect(document.head.children[1]).toBe(blue as Element)
  expect(document.head.children[3]).toBe(red as Element)
})

describe('inline module scripts (RFC 0017)', () => {
  test('one this document ran is not run again when navigation brings it back', () => {
    // happy-dom runs no module script: what runs is what the morph has the parser make (an imported copy does not run).
    const made = spyOn(Range.prototype, 'createContextualFragment')
    const fresh = (): number => made.mock.calls.length
    const body = document.createElement('div')
    document.body.append(body)
    const script = '<script type="module">globalThis.__modules++</script>'
    try {
      morph(body, parse(`<p>with</p>${script}`))
      expect(fresh()).toBe(1)
      // Left for a page without it, then back: the copy put back does not run (the browser keeps every inline
      // module it runs, so running it on each visit would grow the page).
      morph(body, parse('<p>without</p>'))
      morph(body, parse(`<p>with again</p>${script}`))
      expect(fresh()).toBe(1)
      expect(body.querySelector('script')?.textContent).toBe('globalThis.__modules++')
      // A module with other text runs, and so does a classic script each time it is brought in.
      morph(body, parse('<p>other</p><script type="module">globalThis.__modules += 10</script>'))
      morph(body, parse('<p>a</p><script>1</script>'))
      morph(body, parse('<p>b</p>'))
      morph(body, parse('<p>a</p><script>1</script>'))
      expect(fresh()).toBe(4)
    } finally {
      made.mockRestore()
      body.remove()
    }
  })
})

describe('a fetched page before it is put in', () => {
  const page = (html: string): Document => parse(html).ownerDocument
  const policy = new Headers({
    'content-security-policy': "default-src 'self'; script-src 'self' 'nonce-new' 'sha256-abc'",
  })
  const nonces = (doc: Document): (string | null)[] =>
    [...doc.querySelectorAll('script')].map((s) => s.getAttribute('nonce'))
  /** A script of the open page, with its nonce. */
  const withNonce = (run: () => void): void => {
    const script = document.createElement('script')
    script.nonce = 'open'
    script.setAttribute('nonce', 'open')
    document.head.append(script)
    try {
      run()
    } finally {
      script.remove()
    }
  }

  test('a script in a part that was streamed gets the nonce as well, and the part is in its place', () => {
    withNonce(() => {
      const next = page(
        '<fyrqo-outlet><fyrqo-suspense id="fq1"><p>wait</p></fyrqo-suspense></fyrqo-outlet>' +
          '<template data-fq="1"><p>late</p><script nonce="new">1</script><script nonce="old">2</script></template><fyrqo-swap></fyrqo-swap>',
      )
      expect(ready(next, policy)).toBe(true)
      expect(nonces(next)).toEqual(['open', 'old'])
      expect(next.body.innerHTML).toStartWith('<fyrqo-outlet><p>late</p><script')
      expect(next.querySelector('template, fyrqo-suspense, fyrqo-swap')).toBeNull()
    })
  })

  test("a page with a nonce of its own for a script is the browser's when the open page has none", () => {
    const script = '<script nonce="new">1</script>'
    expect(ready(page(`<fyrqo-outlet>${script}</fyrqo-outlet>`), policy)).toBe(false)
    // Fyrqo's own stand outside of the page: the policy names their hashes too.
    expect(ready(page(`<fyrqo-outlet><p>one</p></fyrqo-outlet>${script}`), policy)).toBe(true)
    const data = script.replace('<script', '<script type="application/ld+json"')
    expect(ready(page(`<fyrqo-outlet>${data}</fyrqo-outlet>`), policy)).toBe(true)
    // One that its own policy refuses runs nowhere.
    expect(ready(page('<fyrqo-outlet><script nonce="x">1</script></fyrqo-outlet>'), policy)).toBe(
      true,
    )
    withNonce(() =>
      expect(ready(page(`<fyrqo-outlet>${script}</fyrqo-outlet>`), policy)).toBe(true),
    )
  })

  test("a page whose policy keeps it apart (`sandbox`) is the browser's, also with a second policy", () => {
    const under = (policy: string) =>
      ready(page('<p>one</p>'), new Headers({ 'content-security-policy': policy }))
    for (const policy of [
      'sandbox',
      "default-src 'none'; Sandbox allow-forms",
      "img-src 'self', sandbox allow-scripts",
    ])
      expect(under(policy)).toBe(false)
    expect(under("default-src 'self'; img-src https://sandbox.example")).toBe(true)
  })
})

test('measures a shared custom-element scroller once per navigation', () => {
  const count = 80
  const body = live('<section>' + '<x-row>one</x-row>'.repeat(count) + '</section>')
  const next = parse('<section>' + '<x-row>two</x-row>'.repeat(count) + '</section>')
  const box = body.firstElementChild
  let reads = 0
  if (box)
    Object.defineProperty(box, 'scrollTop', {
      get() {
        reads++
        return 0
      },
    })
  morph(body, next)
  expect(reads).toBe(1)
})

describe('what is in `<body>` of a page that the router works on', () => {
  const { body, head } = document
  const open = (html: string): void => {
    mergeHead(document.implementation.createHTMLDocument(''))
    morph(body, parse(html))
  }
  // (The other tests have a page that no router works on.)
  const forget = (): void => {
    for (const note of ['$$page', '$$tag']) Reflect.deleteProperty(body, note)
    body.innerHTML = ''
  }
  afterEach(forget)

  test('what a page brought goes with it, also a text and a part that a script moved there', () => {
    // (In an app shell, that is: the page is not a part of that element.)
    const shell = (html: string): string =>
      `<x-frame><fyrqo-outlet><main>${html}</main></fyrqo-outlet></x-frame>`
    const page = `a text ${shell('<section><p class="menu">menu</p></section>')}`
    body.innerHTML = page
    begin()
    // One of another script stays.
    const chat = document.createElement('x-chat')
    body.append(chat)
    for (let i = 0; i < 2; i++) {
      body.append(body.querySelector('.menu') ?? '')
      open(shell('one'))
      expect(body.innerHTML).toBe(`${shell('one')}<x-chat></x-chat>`)
      open(page)
      expect(body.textContent).toBe('a text menu')
    }
  })

  test('what an island or an element of a layout took out of itself stays with it, and goes with it', () => {
    customElements.define('x-shell', class extends HTMLElement {})
    for (const [name, keep] of [
      ['fyrqo-island', ''],
      ['x-shell', ''],
      // The mark holds here too.
      ['x-shell', 'data-fyrqo-keep'],
    ]) {
      const parts = `<style class="panel" ${keep}></style><b class="panel" ${keep}>${name}</b>`
      const layout = `<${name} data-c="1"><p>${parts}</p></${name}>`
      body.innerHTML = `${layout}<main>one</main>`
      begin()
      head.append(body.querySelector('style') ?? '')
      body.append(body.querySelector('.panel') ?? '')
      const seen = () => [head.querySelectorAll('.panel').length, body.textContent]
      for (const text of ['two', 'three']) {
        open(`${layout}<main>${text}</main>`)
        expect(seen()).toEqual([1, `${text}${name}`])
      }
      open('<main>four</main>')
      expect(seen()).toEqual(keep ? [1, `four${name}`] : [0, 'four'])
      head.querySelector('.panel')?.remove()
      forget()
    }
  })
})
