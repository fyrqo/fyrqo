import './setup.ts'
import { afterAll, describe, expect, test } from 'bun:test'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { compile } from '#compiler'
import { DISPATCH_KEY } from '#config/keys'
import { currentScope, For, onMount, runInScope, Show, signal } from '#core'
import {
  attr,
  delegate,
  insert,
  prop,
  render,
  spread,
  style,
  template,
} from '../../src/dom/index.ts'

let seq = 0

/** Compiles TSX in dom mode, writes it next to the tests and imports it with the real runtime. */
async function load(source: string): Promise<Record<string, unknown>> {
  const { code } = compile(source, 'test.tsx', {
    mode: 'dom',
    domRuntime: '#dom',
    ssrRuntime: '#server/runtime',
  })
  const file = join(import.meta.dir, '.compiled', `m${seq++}-${Bun.hash(code)}.ts`)
  await Bun.write(file, code)
  return import(file)
}

afterAll(() => rmSync(join(import.meta.dir, '.compiled'), { recursive: true, force: true }))

describe('scope and onMount', () => {
  test('onMount runs after render and cleans up on dispose', async () => {
    const log: string[] = []
    const el = document.createElement('div')
    const Comp = () => {
      onMount(() => {
        log.push(`mounted:${el.textContent}`)
        return () => log.push('cleanup')
      })
      return 'hi'
    }
    const dispose = render(() => Comp(), el)
    expect(log).toEqual([])
    await Promise.resolve()
    expect(log).toEqual(['mounted:hi'])
    dispose()
    expect(log).toEqual(['mounted:hi', 'cleanup'])
  })

  test('onMount is skipped in a server scope', async () => {
    let ran = false
    runInScope({ data: new Map() }, () => {
      expect(currentScope()).not.toBeNull()
      onMount(() => {
        ran = true
      })
    })
    expect(currentScope()).toBeNull()
    await Promise.resolve()
    expect(ran).toBe(false)
  })
})

describe('runtime primitives', () => {
  test('a drawn copy has no mark of a last child, and a fixed attribute its text', async () => {
    const m = await load(
      `export const A = (p) => <p title="<b><!></b>">Hi {p.a}, <b>all {p.b}</b> and {p.c}</p>`,
    )
    const el = document.createElement('div')
    const A = m.A as (p: Record<string, unknown>) => Node
    render(() => A({ a: 1, b: 2, c: 3 }), el)
    expect(el.firstElementChild?.getAttribute('title')).toBe('<b><!></b>')
    expect(el.textContent).toBe('Hi 1, all 2 and 3')
    // The one that is left stands before a text, where its value goes.
    expect(el.innerHTML.split('<!--')).toHaveLength(2)
  })

  test('a new text is written once, and rows go in the order of the page', async () => {
    const m = await load(
      `import { For, signal } from 'fyrqo'
       export const rows = signal(['a', 'b', 'c'])
       export const A = () => <ul><For each={rows.value}>{(r) => <li>{r}</li>}</For></ul>`,
    )
    const el = document.createElement('div')
    document.body.append(el)
    const read: string[] = []
    const data = Object.getOwnPropertyDescriptor(CharacterData.prototype, 'data')
    if (!data) throw new Error('no data')
    Object.defineProperty(CharacterData.prototype, 'data', {
      ...data,
      get(this: CharacterData) {
        const text: string = data.get?.call(this)
        read.push(text)
        return text
      },
    })
    const dispose = render(m.A as () => unknown, el)
    Object.defineProperty(CharacterData.prototype, 'data', data)
    expect([el.textContent, read]).toEqual(['abc', []])
    const gone: string[] = []
    const ul = el.firstElementChild
    if (!ul) throw new Error('no list')
    ul.removeChild = (node) => {
      gone.push(node.textContent ?? '')
      return Element.prototype.removeChild.call<Element, [typeof node], typeof node>(ul, node)
    }
    ;(m.rows as { value: string[] }).value = ['b']
    expect([el.textContent, gone]).toEqual(['b', ['a', 'c']])
    dispose()
    el.remove()
  })

  test('a row that takes another along when it leaves', () => {
    class Pair extends HTMLElement {
      other?: Element
      disconnectedCallback() {
        this.other?.remove()
      }
    }
    customElements.define('x-pair', Pair)
    const [first, second, third] = [new Pair(), new Pair(), new Pair()]
    first.other = second
    const rows = signal([first, second, third])
    const dispose = render(() => () => rows.value, document.body)
    expect([...document.body.childNodes]).toEqual([first, second, third])
    rows.value = [third]
    expect([...document.body.childNodes]).toEqual([third])
    dispose()
    document.body.replaceChildren()
  })

  test('template clones parsed html', () => {
    const t = template('<p class="a">hi</p>')
    const a = t() as HTMLElement
    const b = t() as HTMLElement
    expect(a.outerHTML).toBe('<p class="a">hi</p>')
    expect(a).not.toBe(b)
    const svg = template(' <svg><circle r="2"></circle></svg>')() as Element
    expect(svg.outerHTML).toBe('<circle r="2"></circle>')
    expect(svg.namespaceURI).toBe('http://www.w3.org/2000/svg')
    // An `svg` of its own with the same content is another template.
    const whole = template('<svg><circle r="2"></circle></svg>')() as Element
    expect(whole.outerHTML).toBe('<svg><circle r="2"></circle></svg>')
  })

  test('insert renders and updates values', () => {
    const el = document.createElement('div')
    const s = signal('a')
    insert(el, () => s.value)
    expect(el.textContent).toBe('a')
    const text = el.firstChild
    s.value = 'b'
    expect(el.textContent).toBe('b')
    expect(el.firstChild).toBe(text)
    insert(el, [1, null, false, ' ', s])
    expect(el.textContent).toBe('b1 b')
  })

  test('insert respects the marker position', () => {
    const el = document.createElement('div')
    el.innerHTML = '<b></b><!----><i></i>'
    const n = signal(1)
    insert(el, () => (n.value > 1 ? ['x', 'y'] : 'z'), el.childNodes[1] as Node)
    expect(el.innerHTML).toBe('<b></b>z<!----><i></i>')
    n.value = 2
    expect(el.innerHTML).toBe('<b></b>xy<!----><i></i>')
  })

  test('attr, prop and style bind reactively', () => {
    const el = document.createElement('input')
    const on = signal(true)
    attr(el, 'disabled', () => on.value)
    attr(el, 'class', { a: true, b: false })
    attr(el, 'data-x', 1)
    prop(el, 'value', () => (on.value ? 'yes' : 'no'))
    style(el, () => ({ color: on.value ? 'red' : undefined, marginTop: '1px' }))
    expect(el.hasAttribute('disabled')).toBe(true)
    expect(el.getAttribute('class')).toBe('a')
    expect(el.value).toBe('yes')
    expect(el.style.getPropertyValue('color')).toBe('red')
    on.value = false
    expect(el.hasAttribute('disabled')).toBe(false)
    expect(el.value).toBe('no')
    expect(el.style.getPropertyValue('color')).toBe('')
    expect(el.style.getPropertyValue('margin-top')).toBe('1px')
    style(el, 'display: none')
    expect(el.style.display).toBe('none')
  })

  test('an object for a custom element is a property; other values stay attributes', () => {
    const el = document.createElement('x-chart') as HTMLElement & { data?: unknown }
    const rows = signal([{ x: 1 }])
    attr(el, 'data', () => rows.value)
    attr(el, 'label', 'Sales')
    expect(el.data).toEqual([{ x: 1 }])
    expect(el.hasAttribute('data')).toBe(false)
    expect(el.getAttribute('label')).toBe('Sales')
    rows.value = [{ x: 2 }]
    expect(el.data).toEqual([{ x: 2 }])
    // A built-in element keeps attributes, objects included (as before).
    const div = document.createElement('div')
    attr(div, 'data-x', { toString: () => 'y' })
    expect(div.getAttribute('data-x')).toBe('y')
  })

  test('boolean ARIA states are written as "true" and "false"', () => {
    const el = document.createElement('button')
    const on = signal(false)
    attr(el, 'aria-pressed', () => on.value)
    expect(el.getAttribute('aria-pressed')).toBe('false')
    on.value = true
    expect(el.getAttribute('aria-pressed')).toBe('true')
    attr(el, 'aria-current', undefined)
    expect(el.hasAttribute('aria-current')).toBe(false)
  })

  test('spread applies mixed props', () => {
    const el = document.createElement('button')
    let clicked = 0
    let ref: Element | null = null
    spread(el, {
      class: 'x',
      onClick: () => clicked++,
      ref: (e: Element) => {
        ref = e
      },
      children: 'go',
      'client:load': true,
    })
    document.body.append(el)
    el.click()
    el.remove()
    expect(el.outerHTML).toBe('<button class="x">go</button>')
    expect(clicked).toBe(1)
    expect(ref as Element | null).toBe(el)
  })

  test('spread preserves custom event names, including case', () => {
    const el = document.createElement('x-card')
    let calls = 0
    spread(el, { 'on:item-Select': () => calls++ })
    el.dispatchEvent(new CustomEvent('item-select'))
    el.dispatchEvent(new CustomEvent('item-Select'))
    expect(calls).toBe(1)
  })

  test('spread attaches touchstart and touchmove to the element, where they can hold back scrolling', () => {
    const el = document.createElement('div')
    const log: string[] = []
    const handler = (e: Event) => log.push(e.type)
    spread(el, { onTouchStart: handler, onTouchMove: handler })
    el.dispatchEvent(new Event('touchstart'))
    el.dispatchEvent(new Event('touchmove'))
    expect(log).toEqual(['touchstart', 'touchmove'])
  })

  test('spread sets no handler from a string and skips names no attribute has', () => {
    const el = document.createElement('div')
    spread(el, { title: 't', onclick: 'alert(1)', '"><b>': 1, 'a b': 1 })
    expect(el.outerHTML).toBe('<div title="t"></div>')
  })

  test('render replaces content and disposes', () => {
    const el = document.createElement('div')
    el.innerHTML = '<span>ssr</span>'
    const s = signal(1)
    const dispose = render(() => () => s.value, el)
    expect(el.textContent).toBe('1')
    dispose()
    s.value = 2
    expect(el.textContent).toBe('')
  })
})

describe('compiled components', () => {
  test('counter with delegated click', async () => {
    const mod = await load(`
      import { signal } from 'fyrqo'
      export function Counter(props: { start: number }) {
        const count = signal(props.start)
        return <div>
          <button onClick={() => count.value++}>+</button>
          <span>Count: {count.value}</span>
        </div>
      }`)
    const root = document.createElement('div')
    document.body.append(root)
    render(() => (mod.Counter as (p: { start: number }) => Node)({ start: 2 }), root)
    expect(root.innerHTML).toBe('<div><button>+</button><span>Count: 2</span></div>')
    ;(root.querySelector('button') as HTMLButtonElement).click()
    expect(root.querySelector('span')?.textContent).toBe('Count: 3')
    root.remove()
  })

  test('For, Show, fragments and nested components', async () => {
    const mod = await load(`
      import { For, Show } from 'fyrqo'
      const Item = (props: { name: string }) => <li>{props.name}</li>
      export const List = (props: { items: { value: string[] }; open: { value: boolean } }) => <>
        <ul><For each={props.items.value}>{(name) => <Item name={name} />}</For></ul>
        <Show when={props.open.value} fallback={<em>closed</em>}><strong>open</strong></Show>
      </>`)
    void For
    void Show
    const items = signal(['a', 'b'])
    const open = signal(false)
    const root = document.createElement('div')
    render(() => (mod.List as (p: unknown) => Node)({ items, open }), root)
    expect(root.innerHTML).toBe('<ul><li>a</li><li>b</li></ul><em>closed</em>')
    const first = root.querySelector('li')
    items.value = ['c', 'a']
    open.value = true
    expect(root.innerHTML).toBe('<ul><li>c</li><li>a</li></ul><strong>open</strong>')
    expect(root.querySelectorAll('li')[1] ?? null).toBe(first)
  })

  test('duplicate delegates fire once and stop at stopPropagation', () => {
    delegate(['click'])
    delegate(['click'])
    const outer = document.createElement('div') as HTMLDivElement & Record<string, unknown>
    const inner = document.createElement('button') as HTMLButtonElement & Record<string, unknown>
    outer.append(inner)
    document.body.append(outer)
    const log: string[] = []
    outer.$$click = () => log.push('outer')
    inner.$$click = (e: Event) => {
      log.push('inner')
      e.stopPropagation()
    }
    inner.click()
    expect(log).toEqual(['inner'])
    outer.click()
    expect(log).toEqual(['inner', 'outer'])
    outer.remove()
  })

  test('copies of the runtime that live updates load run a handler once', async () => {
    const dev = process.env.DEV
    process.env.DEV = 'true'
    // A name of its own: the files share this document, and one before may have asked for a browser's own event.
    const button = document.createElement('button')
    document.body.append(button)
    let calls = 0
    Reflect.set(button, '$$copied', () => calls++)
    try {
      for (const copy of ['1', '2']) {
        const runtime: { delegate: typeof delegate } = await import(
          `../../src/dom/runtime.ts?copy=${copy}`
        )
        expect(runtime.delegate).not.toBe(delegate)
        runtime.delegate(['copied'])
      }
    } finally {
      if (dev === undefined) delete process.env.DEV
      else process.env.DEV = dev
    }
    button.dispatchEvent(new Event('copied', { bubbles: true }))
    expect(calls).toBe(1)
    button.remove()
    // The other files share this document with their own copy of the runtime.
    document.removeEventListener('copied', Reflect.get(document, DISPATCH_KEY))
    Reflect.deleteProperty(document, DISPATCH_KEY)
  })

  test('a handler behaves the same alone, next to a spread and inside one', async () => {
    const mod = await load(`
      const Alone = (p) => <div onClick={p.onClick} onKeyDown={p.onKeyDown}>{p.children}</div>
      const Next = ({ onClick, onKeyDown, ...rest }) =>
        <div {...rest} onClick={onClick} onKeyDown={onKeyDown} />
      const Inside = (p) => <div {...p} />
      export const ways = { Alone, Next, Inside }`)
    const ways = mod.ways as Record<string, (p: Record<string, unknown>) => Node>
    const root = document.createElement('main')
    document.body.append(root)
    const run = (outer: string, inner: string, stop: boolean): string[] => {
      const log: string[] = []
      const props = (name: string, children: unknown) => {
        const handler = (e: Event) => {
          log.push(`${name} ${e.type}`)
          if (stop) e.stopPropagation()
        }
        return { onClick: handler, onKeyDown: handler, children }
      }
      const view = () => ways[inner]?.(props('inner', 'x'))
      const dispose = render(() => ways[outer]?.(props('outer', view)), root)
      const target = root.firstElementChild?.firstElementChild
      target?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      target?.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' }))
      dispose()
      return log
    }
    for (const outer of Object.keys(ways))
      for (const inner of Object.keys(ways)) {
        const way = `outer ${outer}, inner ${inner}: `
        expect(way + run(outer, inner, false)).toBe(
          `${way}inner click,outer click,inner keydown,outer keydown`,
        )
        expect(way + run(outer, inner, true)).toBe(`${way}inner click,inner keydown`)
      }
    root.remove()
  })
})
