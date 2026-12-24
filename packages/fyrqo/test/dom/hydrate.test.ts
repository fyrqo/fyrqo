import { describe, expect, test } from 'bun:test'
import { hydrate, render } from '../../src/dom/index.ts'
import { withoutComments } from '../core/markup.ts'
import { click, identical, islands, nodes, removals } from './islands.ts'

const { serve } = islands('hydrate')

const COUNTER = `import { computed, signal } from 'fyrqo'
export function Counter(props: { start: number }) {
  const count = signal(props.start)
  const double = computed(() => count.value * 2)
  return (
    <div class="counter">
      <button type="button" onClick={() => count.value--}>-</button>
      <output> {count.value} </output>
      <button type="button" class="inc" onClick={() => count.value++}>+</button>
      <p class="enter">Double: {double.value}</p>
    </div>
  )
}`

describe('hydrate', () => {
  test('adopts the server nodes instead of rendering new ones', async () => {
    const { el, Comp, html } = await serve(COUNTER, 'Counter', { start: 3 })
    expect(html).toContain('<output> <!--[-->3<!--]--> </output>')
    const before = nodes(el)
    const removed = await removals(el, () => hydrate(() => Comp({ start: 3 }), el))
    expect(removed).toEqual([])
    // Same nodes, same order, same markup.
    expect(identical(nodes(el), before)).toBe(true)
    expect(el.innerHTML).toBe(html)
  })

  test('events and reactive updates work on the adopted nodes', async () => {
    const { el, Comp } = await serve(COUNTER, 'Counter', { start: 3 })
    const output = el.querySelector('output') as HTMLOutputElement
    const text = nodes(output).find((n) => n.nodeType === 3 && n.nodeValue === '3')
    const p = el.querySelector('p')
    hydrate(() => Comp({ start: 3 }), el)
    click(el.querySelector('.inc'))
    expect(output.textContent).toBe(' 4 ')
    expect(text?.nodeValue).toBe('4')
    expect(el.querySelector('p') === p).toBe(true)
    expect(p?.textContent).toBe('Double: 8')
    click(el.querySelector('button'))
    click(el.querySelector('button'))
    expect(output.textContent).toBe(' 2 ')
  })

  test('nested components, fragments, adjacent texts, refs and non-delegated events', async () => {
    const source = `import { signal } from 'fyrqo'
function Badge(props: { label: string; n: number }) {
  return <><b>{props.label}</b> {props.n}{props.n}!</>
}
export function Card(props: { title: string }) {
  const n = signal(1)
  let scrolled = 0
  ;(globalThis as Record<string, unknown>).cardScrolls = () => scrolled
  const icon = <svg viewBox="0 0 2 2"><circle r={n.value} /></svg>
  return (
    <section ref={(e) => ((globalThis as Record<string, unknown>).cardRef = e)} onScroll={() => scrolled++}>
      <h2>{props.title}: {icon}</h2>
      <Badge label="count" n={n.value} />
      <button onClick={() => n.value++}>more</button>
    </section>
  )
}`
    const { el, Comp, html } = await serve(source, 'Card', { title: 'Hi' })
    const section = el.querySelector('section')
    const circle = el.querySelector('circle')
    const before = nodes(el)
    const removed = await removals(el, () => hydrate(() => Comp({ title: 'Hi' }), el))
    expect(removed).toEqual([])
    expect(el.querySelector('section') === section).toBe(true)
    expect(el.querySelector('circle') === circle).toBe(true)
    // Adjacent texts in a fragment (" ", "1", "1", "!") arrive as one text node and are split.
    expect(
      nodes(el)
        .filter((n) => !before.includes(n))
        .map((n) => n.nodeValue),
    ).toEqual(['1', '1', '!'])
    expect(el.textContent).toBe(new DOMParser().parseFromString(html, 'text/html').body.textContent)
    const g = globalThis as Record<string, unknown>
    expect(g.cardRef === section).toBe(true)
    section?.dispatchEvent(new Event('scroll'))
    expect((g.cardScrolls as () => number)()).toBe(1)
    click(el.querySelector('button'))
    expect(el.querySelector('section')?.textContent).toContain('count 22!')
    expect(el.querySelector('circle') === circle).toBe(true)
    expect(circle?.getAttribute('r')).toBe('2')
  })

  test('For, Show and Suspense claim their nodes, and keep updating them', async () => {
    const source = `import { For, Show, signal, Suspense } from 'fyrqo'
export function List(props: { items: string[] }) {
  const items = signal(props.items)
  const open = signal(true)
  return (
    <div>
      <ul>
        <For each={items.value} fallback={<li>none</li>}>{(item) => <li>{item}</li>}</For>
      </ul>
      <Show when={open.value} fallback={<p class="closed">closed</p>}>
        <p class="open">open</p>
      </Show>
      <Suspense fallback={<i>…</i>}>
        <span>{items.value.length} items</span>
      </Suspense>
      <button class="add" onClick={() => (items.value = [...items.value, 'c'])}>add</button>
      <button class="toggle" onClick={() => (open.value = !open.value)}>toggle</button>
    </div>
  )
}`
    const { el, Comp } = await serve(source, 'List', { items: ['a', 'b'] })
    const lis = [...el.querySelectorAll('li')]
    const span = el.querySelector('span')
    const removed = await removals(el, () => hydrate(() => Comp({ items: ['a', 'b'] }), el))
    expect(removed).toEqual([])
    expect(identical([...el.querySelectorAll('li')], lis)).toBe(true)
    click(el.querySelector('.add'))
    const after = [...el.querySelectorAll('li')]
    expect(after.map((li) => li.textContent)).toEqual(['a', 'b', 'c'])
    expect(identical(after.slice(0, 2), lis)).toBe(true)
    expect(el.querySelector('span') === span).toBe(true)
    expect(span?.textContent).toBe('3 items')
    click(el.querySelector('.toggle'))
    expect(el.querySelector('.open')).toBeNull()
    expect(el.querySelector('.closed')?.textContent).toBe('closed')
    click(el.querySelector('.toggle'))
    expect(el.querySelector('.open')).not.toBeNull()
  })

  test('a list rendered with map claims its items and their bindings', async () => {
    const source = `import { signal } from 'fyrqo'
export function Todos(props: { todos: string[] }) {
  const done = signal<string[]>([])
  return (
    <ul>
      {props.todos.map((t) => (
        <li class={done.value.includes(t) ? 'done' : ''} onClick={() => (done.value = [...done.value, t])}>
          {t}
        </li>
      ))}
    </ul>
  )
}`
    const { el, Comp } = await serve(source, 'Todos', { todos: ['x', 'y'] })
    const lis = [...el.querySelectorAll('li')]
    hydrate(() => Comp({ todos: ['x', 'y'] }), el)
    expect(identical([...el.querySelectorAll('li')], lis)).toBe(true)
    click(lis[1] as Element)
    expect(lis.map((li) => li.className)).toEqual(['', 'done'])
  })

  test('a style the server already wrote is not written again', async () => {
    const source = `import { signal } from 'fyrqo'
export function Icon(props: { attrs: Record<string, string>; css: string }) {
  const css = signal(props.css)
  ;(globalThis as Record<string, unknown>).iconCss = (next: string) => (css.value = next)
  return <p><svg {...props.attrs} /><b style={css.value}>x</b><i style="margin: 0">y</i></p>
}`
    const props = {
      attrs: { viewBox: '0 0 2 2', style: 'width: 1em; height: 1em' },
      css: 'color: red',
    }
    const { el, Comp, html } = await serve(source, 'Icon', props)
    expect(html).toContain('style="width: 1em; height: 1em"')
    expect(html).toContain('style="color: red"')
    const written: string[] = []
    const observer = new MutationObserver((records) => {
      for (const r of records) written.push(`${r.target.nodeName.toLowerCase()} ${r.attributeName}`)
    })
    observer.observe(el, { attributes: true, subtree: true })
    hydrate(() => Comp(props), el)
    await Promise.resolve()
    for (const r of observer.takeRecords())
      written.push(`${r.target.nodeName.toLowerCase()} ${r.attributeName}`)
    expect(written).toEqual([])
    expect(el.innerHTML).toBe(html)

    // A style that changes is still written.
    const set = (globalThis as Record<string, unknown>).iconCss
    if (typeof set !== 'function') throw new Error('the island did not start')
    set('color: blue')
    await Promise.resolve()
    observer.disconnect()
    expect(el.querySelector('b')?.getAttribute('style')).toContain('blue')
  })

  test('server text that differs is patched in place, without a fallback', async () => {
    const source = `export function Clock(props: { t: string }) {
  'use island'
  return <time>{props.t}</time>
}`
    const { el, Comp } = await serve(source, 'Clock', { t: '10:00' })
    const time = el.querySelector('time')
    let mismatches = 0
    el.addEventListener('fyrqo:mismatch', () => mismatches++)
    hydrate(() => Comp({ t: '10:01' }), el)
    expect(el.querySelector('time') === time).toBe(true)
    expect(time?.textContent).toBe('10:01')
    expect(mismatches).toBe(0)
  })

  test('a mismatch falls back to rendering that island, reported once', async () => {
    const { el, Comp } = await serve(COUNTER, 'Counter', { start: 3 })
    // Something (a browser extension, a stale cache) changed the server HTML.
    el.querySelector('p')?.replaceWith(document.createElement('table'))
    const reports: unknown[] = []
    el.addEventListener('fyrqo:mismatch', (e) => reports.push((e as CustomEvent).detail))
    const dispose = hydrate(() => Comp({ start: 3 }), el)
    expect(reports).toHaveLength(1)
    expect(String(reports[0])).toContain('hydration mismatch')
    // Rendered from scratch, complete and interactive.
    expect(el.querySelector('table')).toBeNull()
    expect(el.querySelector('p')?.textContent).toBe('Double: 6')
    click(el.querySelector('.inc'))
    expect(el.querySelector('output')?.textContent).toBe(' 4 ')
    dispose()
    expect(el.innerHTML).toBe('')
  })

  test('extra or missing server nodes in a region are mismatches too', async () => {
    const source = `import { signal } from 'fyrqo'
export function Tags(props: { tags: string[] }) {
  const tags = signal(props.tags)
  return <p onClick={() => (tags.value = [])}>{tags.value.map((t) => <em>{t}</em>)}</p>
}`
    for (const edit of [
      (p: Element) => p.querySelector('em')?.after(document.createElement('em')),
      (p: Element) => p.querySelector('em')?.remove(),
    ]) {
      const { el, Comp } = await serve(source, 'Tags', { tags: ['a', 'b'] })
      edit(el.querySelector('p') as Element)
      let reports = 0
      el.addEventListener('fyrqo:mismatch', () => reports++)
      hydrate(() => Comp({ tags: ['a', 'b'] }), el)
      expect(reports).toBe(1)
      expect(el.querySelectorAll('em')).toHaveLength(2)
      click(el.querySelector('p'))
      expect(el.querySelectorAll('em')).toHaveLength(0)
    }
  })

  test('a mismatch caught by an ErrorBoundary still falls back', async () => {
    const source = `import { ErrorBoundary } from 'fyrqo'
export function Safe() {
  'use island'
  return <div><ErrorBoundary fallback={<b>oops</b>}><p><i>x</i></p></ErrorBoundary></div>
}`
    const { el, Comp } = await serve(source, 'Safe')
    ;(el.querySelector('p') as Element).innerHTML = '<u>changed</u>'
    let reports = 0
    el.addEventListener('fyrqo:mismatch', () => reports++)
    hydrate(() => Comp({}), el)
    expect(reports).toBe(1)
    expect(withoutComments(el.innerHTML)).toBe('<div><p><i>x</i></p></div>')
  })

  test.each([
    ['a text and an element of a choice', `Hello {props.on ? <b>one</b> : null}!`],
    [
      'texts between choices',
      `{props.on ? <b>one</b> : 'no'} and {props.n} {props.on && <i>two</i>} end`,
    ],
    [
      'adjacent texts and a component',
      `{props.n}{props.n}<Part />{props.n}{[props.n, <u>three</u>]}`,
    ],
    [
      'a list and <Show>',
      `<p>a</p><For each={[1, 2]}>{(n) => <li>{n}</li>}</For><Show when={props.on}>yes</Show>`,
    ],
    [
      'a boundary in it',
      `x{props.n}<ErrorBoundary fallback="no"><s>in</s>{props.n}</ErrorBoundary>{props.on ? <b>one</b> : null}`,
    ],
  ])('an ErrorBoundary around %s keeps the nodes of the server', async (_name, children) => {
    const source = `import { ErrorBoundary, For, Show, signal } from 'fyrqo'
function Part() { return <em>part</em> }
export function Safe(props) {
  'use island'
  return <div><ErrorBoundary fallback={<b>oops</b>}>${children}</ErrorBoundary><hr /></div>
}`
    const { el, Comp, html } = await serve(source, 'Safe', { on: true, n: 5 })
    // Not the texts: the parser made one of those that stand side by side.
    const elements = (): Node[] => nodes(el).filter((n) => n.nodeType !== 3)
    const before = elements()
    const removed = await removals(el, () => hydrate(() => Comp({ on: true, n: 5 }), el))
    expect(removed).toEqual([])
    expect(identical(elements(), before)).toBe(true)
    expect(withoutComments(el.innerHTML)).toBe(withoutComments(html))
  })

  test('an ErrorBoundary whose child fails on the server and in the browser keeps its fallback', async () => {
    for (const child of [
      `<p>a</p>{fail()}`,
      `{fail()}`,
      `<p>a</p><Part />`,
      `a {props.on ? fail() : ''} b`,
    ]) {
      const source = `import { ErrorBoundary } from 'fyrqo'
const fail = () => { throw new Error('boom') }
function Part() { return <em>{fail()}</em> }
export function Safe(props) {
  'use island'
  return <div><ErrorBoundary fallback={<b>oops</b>}>${child}</ErrorBoundary><hr /></div>
}`
      const { el, Comp } = await serve(source, 'Safe', { on: true })
      hydrate(() => Comp({ on: true }), el)
      expect(withoutComments(el.innerHTML), child).toBe('<div><b>oops</b><hr></div>')
    }
  })

  test('draws only the part that differs, and keeps the rest with what the visitor typed', async () => {
    const source = `import { signal } from 'fyrqo'
export function Sign(props) {
  'use island'
  const name = signal('')
  return <form><input value={name.value} onInput={(e) => { name.value = e.currentTarget.value }} />{props.member ? <b>Welcome <i>back</i></b> : <p>Join us</p>}<output>{name.value}</output></form>
}`
    const { el, Comp } = await serve(source, 'Sign', { member: false })
    const [form, input, output] = ['form', 'input', 'output'].map((tag) => el.querySelector(tag))
    ;(input as HTMLInputElement).value = 'Ann'
    let reports = 0
    el.addEventListener('fyrqo:mismatch', () => reports++)
    hydrate(() => Comp({ member: true }), el)
    await new Promise((done) => setTimeout(done))
    expect(reports).toBe(1)
    expect(el.textContent).toBe('Welcome backAnn')
    expect((input as HTMLInputElement).value).toBe('Ann')
    expect(el.querySelector('form') === form).toBe(true)
    expect(el.querySelector('input') === input).toBe(true)
    expect(el.querySelector('output') === output).toBe(true)
  })

  test('draws an island whose code needs an element of its JSX at once', async () => {
    const source = `import { signal } from 'fyrqo'
export function Chart(props) {
  'use island'
  const n = signal(props.n)
  const view = <p><b>{n.value}</b></p>
  if (props.browser) view.querySelector('b').title = 'value'
  return <div>{view}<button onClick={() => n.value++}>+</button></div>
}`
    const { el, Comp } = await serve(source, 'Chart', { n: 1 })
    let reports = 0
    el.addEventListener('fyrqo:mismatch', () => reports++)
    hydrate(() => Comp({ n: 1, browser: true }), el)
    expect(reports).toBe(1)
    click(el.querySelector('button'))
    expect(el.querySelector('b')?.outerHTML).toBe('<b title="value">2</b>')
    expect(el.textContent).toBe('2+')
  })

  test('render takes the place of all that was in the container, a comment at its end too', async () => {
    const { Comp } = await serve(COUNTER, 'Counter', { start: 3 })
    const el = document.createElement('div')
    el.innerHTML = '<p>Loading</p> text<!---->'
    render(() => Comp({ start: 3 }), el)
    expect(el.textContent).not.toContain('Loading')
    expect(el.children).toHaveLength(1)
  })

  test('render still renders from scratch (client-only pages)', async () => {
    const { el, Comp } = await serve(COUNTER, 'Counter', { start: 3 })
    const p = el.querySelector('p')
    render(() => Comp({ start: 3 }), el)
    expect(el.querySelector('p') === p).toBe(false)
    expect(el.querySelector('p')?.textContent).toBe('Double: 6')
  })
})

test('a static slot adopts its exact server nodes once, and is no input of the island', async () => {
  const source = `'use island'
    export function Frame({children}) { return <section><i>before</i>{children}<i>after</i></section> }`
  let reads = 0
  const { el, Comp, data } = await serve(source, 'Frame', {
    get children() {
      reads++
      return 'server-only text'
    },
  })
  expect(reads).toBe(1)
  expect(data).not.toContain('server-only text')
  const before = nodes(el)
  const dispose = hydrate(() => Comp(JSON.parse(data)), el)
  expect(el.textContent).toBe('beforeserver-only textafter')
  expect(identical(nodes(el), before)).toBe(true)
  // With other children a navigation keeps the island: these have a tag of their own (morph-children.test.ts).
  const next = await serve(source, 'Frame', { children: 'changed' })
  expect(next.data).toBe(data)
  dispose()
  el.remove()
  next.el.remove()
})

test('element spreads merge once, forward content, ignore missing attrs and honor explicit children', async () => {
  const source = `export function Form(props){
    const attrs={type:'submit',class:'primary',children:'Save',ref:undefined}
    return <form ref={props.ref}>
      <button type="button" class="base" {...attrs}/>
      <button {...attrs} {...props.missing} type="reset">Clear</button>
      <span {...{textContent:'a < b'}}/>
      <span {...{innerHTML:'<b>trusted</b>'}}/>
    </form>
  }`
  const { el, Comp } = await serve(source, 'Form')
  const before = nodes(el)
  const check = () => {
    const [submit, reset] = el.querySelectorAll('button')
    expect([submit?.type, submit?.className, submit?.textContent]).toEqual([
      'submit',
      'primary',
      'Save',
    ])
    expect([reset?.type, reset?.textContent]).toEqual(['reset', 'Clear'])
    expect(el.querySelector('span')?.textContent).toBe('a < b')
    expect(el.querySelector('span b')?.textContent).toBe('trusted')
  }
  check()
  hydrate(() => Comp({}), el)
  check()
  expect(identical(nodes(el), before)).toBe(true)
})

test('forms and raw text survive hydration, including edits before startup and options loaded later', async () => {
  const source = `export function Form(p){
    'use island'
    return <form>
      <select value={p.country}><option value="a">A</option><optgroup label="More"><option value="b">B</option></optgroup></select>
      <select multiple value={p.codes}><option value="a">A</option><option value="b">B</option><option value="c">C</option></select>
      <select value="later"></select>
      <textarea value={p.bio}/>
      <textarea>before {p.bio} after</textarea>
      <svg><title>{p.country} chart</title></svg>
      <style>.a {p.css} tail</style>
      <script type="application/ld+json">{p.json}</script>
      <section aria-hidden aria-expanded={false} draggable={true} contenteditable={false} spellcheck={p.enabled} />
      <span style={{color:'red !important'}}>{...p.codes}</span>
    </form>
  }`
  const props = {
    country: 'b',
    codes: ['a', 'c'],
    bio: 'A & B',
    css: '> .b { color:red }',
    enabled: false,
    json: '{"name":"A & B </script>"}',
  }
  const { el, Comp } = await serve(source, 'Form', props)
  expect(el.querySelector('option[selected]')?.getAttribute('value')).toBe('b')
  expect(
    [...el.querySelectorAll('select[multiple] option[selected]')].map((o) => o.textContent),
  ).toEqual(['A', 'C'])
  expect(el.querySelector('textarea')?.value).toBe('A & B')
  expect(el.querySelector('style')?.textContent).toBe('.a > .b { color:red } tail')
  expect(JSON.parse(el.querySelector('script')?.textContent ?? '{}')).toEqual({
    name: 'A & B </script>',
  })
  const section = el.querySelector('section')
  for (const [name, value] of Object.entries({
    'aria-hidden': 'true',
    'aria-expanded': 'false',
    draggable: 'true',
    contenteditable: 'false',
    spellcheck: 'false',
  }))
    expect(section?.getAttribute(name)).toBe(value)
  const [, editing] = el.querySelectorAll('textarea')
  if (!editing) throw new Error('missing textarea')
  editing.value = 'typed'
  const before = nodes(el)
  const dispose = hydrate(() => Comp(props), el)
  // Adjacent child strings can split a text node. Every original node must remain. Only the JSON is written again,
  // since the server says `<` in other words there.
  const adopted = new Set(nodes(el))
  const lost = before.filter((node) => !adopted.has(node))
  expect(lost.map((node) => node.textContent)).toEqual(['{"name":"A & B \\u003c/script>"}'])
  expect(JSON.parse(el.querySelector('script')?.textContent ?? '{}')).toEqual({
    name: 'A & B </script>',
  })
  expect(editing.value).toBe('typed')
  expect(el.querySelector('span')?.textContent).toBe('ac')
  expect(el.querySelector('span')?.style.getPropertyPriority('color')).toBe('important')
  const [single, multiple, later] = el.querySelectorAll('select')
  expect(single?.value).toBe('b')
  expect([...(multiple?.selectedOptions ?? [])].map((o) => o.value)).toEqual(['a', 'c'])
  if (!later) throw new Error('missing select')
  later.innerHTML = '<option>first</option><option value="later">second</option>'
  await new Promise((resolve) => setTimeout(resolve, 10))
  expect(later.value).toBe('later')
  dispose()
})
