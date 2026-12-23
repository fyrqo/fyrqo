import { describe, expect, test } from 'bun:test'
import { ssr } from '#server/runtime'
import { hydrate } from '../../src/dom/index.ts'
import { click, islands, mismatches, nodes, removals } from './islands.ts'

/*
 * The children of an island are HTML that only the server has. The browser never draws them: it finds them between
 * `<!--{-->` and `<!--}-->`, leaves them where they are, and takes them along when it draws the island itself.
 */
const { serve } = islands('slots')

/** What compiled code passes for `<Frame><p id="kid">kid</p> text</Frame>`. */
const kids = () => ({
  get children() {
    return ssr(['<p id="kid">kid</p> text'])
  },
})

const frame = (view: string) => `import { signal } from 'fyrqo'
function Pair(p) { return <>{p.n}<b>pair</b>{p.children}<i>end</i></> }
export function Frame(props) {
  'use island'
  const n = signal(0)
  const more = () => n.value++
  return ${view}
}`

/** Where a component can write its children, and the text of the island before and after one click. */
const PLACES: Record<string, [view: string, text: string, clicked: string]> = {
  'first in a fragment': [
    '<>{props.children}<button onClick={more}>{n.value}</button></>',
    'kid text0',
    'kid text1',
  ],
  'last in a fragment': [
    '<><h3>Title</h3><button onClick={more}>{n.value}</button>{props.children}</>',
    'Title0kid text',
    'Title1kid text',
  ],
  'between siblings in a fragment': [
    '<><header><button onClick={more}>menu {n.value}</button></header>{props.children}<footer>foot</footer></>',
    'menu 0kid textfoot',
    'menu 1kid textfoot',
  ],
  'after a text and a value': [
    '<>Label {n.value}: {props.children}<button onClick={more}>+</button></>',
    'Label 0: kid text+',
    'Label 1: kid text+',
  ],
  'in a component that returns a fragment': [
    '<div><button onClick={more}>{n.value}</button><Pair n={n.value}>{props.children}</Pair></div>',
    '00pairkid textend',
    '11pairkid textend',
  ],
  'alone in an element': [
    '<div><section>{props.children}</section><button onClick={more}>{n.value}</button></div>',
    'kid text0',
    'kid text1',
  ],
  'between siblings in an element': [
    '<section><i>a</i>{props.children}<button onClick={more}>{n.value}</button></section>',
    'akid text0',
    'akid text1',
  ],
}

describe('the children of an island', () => {
  for (const [place, [view, text, clicked]] of Object.entries(PLACES)) {
    test(`${place}: stay the same nodes in the same place`, async () => {
      const { el, Comp, data, html } = await serve(frame(view), 'Frame', kids())
      expect(el.textContent).toBe(text)
      const reports = mismatches(el)
      const before = nodes(el)
      const removed = await removals(el, () => hydrate(() => Comp(JSON.parse(data)), el))
      expect(reports).toEqual([])
      expect(removed).toEqual([])
      expect(el.innerHTML).toBe(html)
      expect(before.every((n) => el.contains(n))).toBe(true)
      const kid = el.querySelector('#kid')
      click(el.querySelector('button'))
      expect(el.textContent).toBe(clicked)
      expect(el.querySelector('#kid') === kid).toBe(true)
    })

    test(`${place}: move along when the page was changed and the island draws itself`, async () => {
      const { el, Comp, data } = await serve(frame(view), 'Frame', kids())
      const kid = el.querySelector('#kid')
      el.querySelector('button')?.before(document.createElement('hr'))
      const reports = mismatches(el)
      hydrate(() => Comp(JSON.parse(data)), el)
      expect(reports).toHaveLength(1)
      expect(el.querySelector('hr')).toBeNull()
      expect(el.textContent).toBe(text)
      expect(el.querySelector('#kid') === kid).toBe(true)
      click(el.querySelector('button'))
      expect(el.textContent).toBe(clicked)
      expect(el.querySelector('#kid') === kid).toBe(true)
    })
  }

  test('keep their nodes when the island hides and shows them', async () => {
    const source = `import { Show, signal } from 'fyrqo'
export function Panel(props) {
  'use island'
  const open = signal(true)
  return <div><button onClick={() => (open.value = !open.value)}>x</button><Show when={open.value}>{props.children}</Show></div>
}`
    const { el, Comp, data } = await serve(source, 'Panel', kids())
    const kid = el.querySelector('#kid')
    hydrate(() => Comp(JSON.parse(data)), el)
    expect(el.textContent).toBe('xkid text')
    click(el.querySelector('button'))
    expect(el.textContent).toBe('x')
    click(el.querySelector('button'))
    expect(el.textContent).toBe('xkid text')
    expect(el.querySelector('#kid') === kid).toBe(true)
  })

  test('come back when an island starts without them: a panel that was open on the server', async () => {
    const button = '<button onClick={more}>+</button>'
    const panel = '<Show when={open.value}>{props.children}</Show>'
    for (const view of [
      `<div>${button}${panel}</div>`,
      `<div>${panel}${button}</div>`,
      `<>${button}${panel}</>`,
      `<div>${button}<section>${panel}</section></div>`,
      `<div>${button}{open.value ? <section>{props.children}</section> : null}</div>`,
    ]) {
      const source = `import { Show, signal } from 'fyrqo'
export function Panel(props) {
  'use island'
  const open = signal(props.open)
  const more = () => { open.value = !open.value }
  return ${view}
}`
      const page = {
        open: true,
        get children() {
          return ssr(['<p id="kid">kid</p> text'])
        },
      }
      const { el, Comp, data } = await serve(source, 'Panel', page)
      const [button, kid] = ['button', '#kid'].map((one) => el.querySelector(one))
      hydrate(() => Comp({ ...JSON.parse(data), open: false }), el)
      expect(el.textContent).toBe('+')
      for (const text of ['kid text', '', 'kid text']) {
        click(button)
        expect(el.textContent?.replaceAll('+', '')).toBe(text)
      }
      expect(el.querySelector('#kid') === kid).toBe(true)
      expect(el.querySelector('button') === button).toBe(true)
    }
  })

  test('do not stop an island where the server sent none: a panel that was closed there', async () => {
    const button = "<button onClick={more}>{open.value ? 'close' : 'open'}</button>"
    const panel = '<Show when={open.value}>{props.children}</Show>'
    for (const view of [
      `<div>${button}${panel}</div>`,
      `<>${button}${panel}</>`,
      // Without a value in an element there is no comment in the HTML at all.
      `<><button onClick={more} title={open.value ? 'close' : 'open'}>x</button>${panel}<hr /></>`,
    ]) {
      const source = `import { Show, signal } from 'fyrqo'
export function Panel(props) {
  'use island'
  const open = signal(props.open)
  const more = () => { open.value = !open.value }
  return ${view}
}`
      // The visitor's own setting can have it open from the start.
      for (const open of [false, true]) {
        const { el, Comp, data } = await serve(source, 'Panel', kids())
        const button = el.querySelector('button')
        const says = () => button?.title || button?.textContent
        const reports = mismatches(el)
        hydrate(() => Comp({ ...JSON.parse(data), open }), el)
        expect(says()).toBe(open ? 'close' : 'open')
        click(button)
        expect(says()).toBe(open ? 'open' : 'close')
        expect(el.querySelector('button') === button).toBe(true)
        expect(reports).toEqual([])
      }
    }
  })

  test('are a text the browser leaves, also when nothing else in the island has a mark', async () => {
    for (const [view, seen] of [
      ['<button title={props.children} onClick={more}>Copy</button>', 'title'],
      ['<label>Note<textarea onInput={more}>{props.children}</textarea></label>', 'value'],
      ['<label>Name<input value={props.children} onInput={more} /></label>', 'value'],
      ['<p innerHTML={props.children} onClick={more} />', 'innerHTML'],
    ] as const) {
      const { el, Comp, data, html } = await serve(frame(view), 'Frame', { children: 'npm i' })
      expect(html).not.toContain('<!--')
      const shown = () => [...el.querySelectorAll('*')].map((node) => Reflect.get(node, seen))
      const reports = mismatches(el)
      hydrate(() => Comp(JSON.parse(data)), el)
      expect(shown()).toContain('npm i')
      expect(reports).toEqual([])
      expect(el.innerHTML).toBe(html)
    }
  })

  test('follow what the page changed between their marks', async () => {
    const view = '<>{props.children}<button onClick={more}>{n.value}</button></>'
    const { el, Comp, data } = await serve(frame(view), 'Frame', kids())
    hydrate(() => Comp(JSON.parse(data)), el)
    // A navigation patches the children in place: other nodes than the ones the island started with.
    const added = document.createElement('p')
    added.textContent = 'new'
    el.querySelector('#kid')?.replaceWith(added, document.createElement('hr'))
    click(el.querySelector('button'))
    expect(el.textContent).toBe('new text1')
    expect(el.firstElementChild === added).toBe(true)
    expect([...el.children].map((n) => n.localName)).toEqual(['p', 'hr', 'button'])
  })

  test('stay in the page when the island cannot draw itself', async () => {
    const source = `export function Broken(props) {
  'use island'
  const view = <div><h3>Title</h3><section>{props.children}</section></div>
  if (globalThis.brokenIsland) throw new Error('no storage')
  return view
}`
    const { el, Comp, data, html } = await serve(source, 'Broken', kids())
    const g = globalThis as Record<string, unknown>
    g.brokenIsland = true
    try {
      expect(() => hydrate(() => Comp(JSON.parse(data)), el)).toThrow('no storage')
    } finally {
      delete g.brokenIsland
    }
    expect(el.innerHTML).toBe(html)
  })

  test('stay in the page, with an error, when their marks are gone and the island would lose them', async () => {
    const view =
      '<div><button onClick={more}>{n.value}</button><section>{props.children}</section></div>'
    const { el, Comp, data } = await serve(frame(view), 'Frame', kids())
    // Firefox's page translation takes every comment out.
    for (const n of nodes(el)) if (n.nodeType === 8) n.parentNode?.removeChild(n)
    const left = el.innerHTML
    expect(() => hydrate(() => Comp(JSON.parse(data)), el)).toThrow('hydration mismatch')
    expect(el.innerHTML).toBe(left)
  })

  test('are left in the container when the island ends', async () => {
    const view =
      '<div><button onClick={more}>{n.value}</button><section>{props.children}</section></div>'
    const { el, Comp, data } = await serve(frame(view), 'Frame', kids())
    const kid = el.querySelector('#kid')
    hydrate(() => Comp(JSON.parse(data)), el)()
    await Promise.resolve()
    expect(el.textContent).toBe('kid text')
    expect(el.querySelector('#kid') === kid).toBe(true)
    // Put back into the page, the island starts again and has them.
    hydrate(() => Comp(JSON.parse(data)), el)
    expect(el.textContent).toBe('0kid text')
    expect(el.querySelector('section #kid') === kid).toBe(true)
  })

  test('are plain text where only text can be: no mark shows, and the browser leaves it', async () => {
    const source = `export function Texts(props) {
  'use island'
  return <form title={props.children} aria-label={'Say ' + props.children}>
    <textarea>{props.children}</textarea>
    <textarea>{props.children} and more</textarea>
    <select value="kid"><option>x</option><option>{props.children}</option></select>
    <style>{props.children}</style>
    <p innerHTML={props.children} />
  </form>
}`
    const { el, Comp, data } = await serve(source, 'Texts', { children: 'a > b' })
    const seen = () => [
      el.querySelector('form')?.getAttribute('title'),
      ...[...el.querySelectorAll('textarea')].map((t) => t.value),
      el.querySelectorAll('option')[1]?.textContent,
      el.querySelector('style')?.textContent,
      el.querySelector('p')?.textContent,
    ]
    const right = ['a > b', 'a > b', 'a > b and more', 'a > b', 'a > b', 'a > b']
    expect(seen()).toEqual(right)
    expect(el.querySelector('form')?.getAttribute('aria-label')).toBe('Say a > b')
    const reports = mismatches(el)
    hydrate(() => Comp(JSON.parse(data)), el)
    expect(reports).toEqual([])
    expect(seen()).toEqual(right)
    // The label of an option is its text, without the marks in it.
    const chosen = await serve(source, 'Texts', { children: 'kid' })
    expect(chosen.el.querySelector('select')?.value).toBe('kid')
  })

  test('that show nothing arrive as they are, so an island can ask for them', async () => {
    const source = `export function Box(props) {
  'use island'
  return <div>{props.children ? <b>{props.children}</b> : <i>empty</i>}</div>
}`
    for (const children of [false, null, undefined, '', 0, []]) {
      const { el, Comp, data, html } = await serve(source, 'Box', { children })
      const reports = mismatches(el)
      hydrate(() => Comp(JSON.parse(data)), el)
      expect(reports).toEqual([])
      expect(el.innerHTML).toBe(html)
      expect(el.textContent).toBe(Array.isArray(children) ? '' : 'empty')
    }
  })

  test('that are an expression or a function show nothing, or what they give each time', async () => {
    const source = `import { For, Show, signal } from 'fyrqo'
export function Box(props) {
  'use island'
  return <div>{props.children ? <b>{props.children}</b> : <i>empty</i>}</div>
}
export function List(props) {
  'use island'
  return <ul><For each={[1, 2]}>{props.children}</For><Show when={'x'}>{props.children}</Show></ul>
}
let calls = 0
const none = signal(null)
const rows = signal(2)
export function No() { return <Box>{none.value && <p>a</p>}</Box> }
export function NoSignal() { return <Box>{none}</Box> }
export function Yes() { return <Box>{rows.value}</Box> }
export function Rows() { return <List>{() => <li>{++calls}</li>}</List> }`
    for (const [page, text] of [
      ['No', 'empty'],
      ['NoSignal', 'empty'],
      ['Yes', '2'],
    ]) {
      const { el, Comp, data } = await serve(source, 'Box', {}, page)
      expect(el.textContent).toBe(text as string)
      const reports = mismatches(el)
      hydrate(() => Comp(JSON.parse(data)), el)
      expect(reports).toEqual([])
      expect(el.textContent).toBe(text as string)
    }
    // Each place gets a call of its own.
    const { el, Comp, data } = await serve(source, 'List', {}, 'Rows')
    expect(el.textContent).toBe('123')
    const reports = mismatches(el)
    hydrate(() => Comp(JSON.parse(data)), el)
    expect(reports).toEqual([])
    expect(el.textContent).toBe('123')
  })

  test('hold islands of their own, which the outer one leaves alone', async () => {
    const source = `import { signal } from 'fyrqo'
export function Outer(props) {
  'use island'
  const n = signal(0)
  return <><button id="outer" onClick={() => n.value++}>{n.value}</button>{props.children}</>
}
export function Inner(props) {
  'use island'
  const n = signal(0)
  return <button id="inner" onClick={() => n.value++}>{n.value}{props.children}</button>
}
export function Page() { return <Outer><Inner><em>deep</em></Inner></Outer> }`
    const { el, Comp, data } = await serve(source, 'Outer', {}, 'Page')
    const inner = el.querySelector('fyrqo-island')
    expect(inner?.innerHTML).toBe(
      '<button id="inner"><!--[-->0<!--]--><!--[--><!--{--><em>deep</em><!--}--><!--]--></button>',
    )
    hydrate(() => Comp(JSON.parse(data)), el)
    click(el.querySelector('#outer'))
    expect(el.textContent).toBe('10deep')
    expect(el.querySelector('fyrqo-island') === inner).toBe(true)
    // Drawn again, the outer island takes its own children, not those of the inner one.
    const again = await serve(source, 'Outer', {}, 'Page')
    again.el.querySelector('#outer')?.before(document.createElement('hr'))
    hydrate(() => again.Comp(JSON.parse(again.data)), again.el)
    expect(again.el.textContent).toBe('00deep')
    expect(again.el.querySelector('fyrqo-island #inner em')?.textContent).toBe('deep')
  })
})
