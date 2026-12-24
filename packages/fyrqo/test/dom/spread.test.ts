import { afterEach, describe, expect, test } from 'bun:test'
import { type Signal, signal } from '#core'
import { hydrate, render } from '../../src/dom/index.ts'
import { islands, mismatches } from './islands.ts'

/* A spread that reads a signal, `{...field.value}`: the element or the component follows it, names included. */

const { serve, load } = islands('spread')
type Look = Record<string, unknown> | false | undefined

const SOURCE = `import { signal } from 'fyrqo'
export function Alone(p) { 'use island'; return <button {...p.look.value} /> }
export function Between(p) { 'use island'; return <button class="own" title="own" {...p.look.value} id="last"><b>{p.look.value ? 'on' : 'off'}</b></button> }
export function Given(p) { 'use island'; return <Button title="own" {...p.look.value} id="last" /> }
export function Twice(p) { 'use island'; return <Outer {...p.look.value} /> }
const Button = (p) => <button {...p} />
const Outer = (p) => <Button class="outer" {...p} />
export const all = { Alone, Between, Given, Twice }`

const heard: string[] = []
const first = { class: 'a', disabled: false, onClick: () => heard.push('first') }
const second = { class: 'b', title: 'new', onClick: () => heard.push('second'), children: 'Go' }

/** What the button is for each look, one after the other: its attributes, its text and the handler that ran. */
function follow(look: Signal<Look>, root: Element): string[] {
  const button = root.querySelector('button') as HTMLButtonElement
  const looks: Look[] = [first, second, false, first]
  return looks.map((next) => {
    look.value = next
    // The same element, with what it holds.
    expect(root.querySelector('button') === button).toBe(true)
    button.click()
    const attributes = [...button.attributes].map(({ name, value }) => `${name}=${value}`).sort()
    return `${attributes.join(' ')} | ${button.textContent} | ${heard.splice(0).join()}`
  })
}

const WANTED = {
  Alone: ['class=a |  | first', 'class=b title=new | Go | second', ' |  | ', 'class=a |  | first'],
  Between: [
    'class=a id=last title=own | on | first',
    'class=b id=last title=new | on | second',
    'class=own id=last title=own | off | ',
    'class=a id=last title=own | on | first',
  ],
  Given: [
    'class=a id=last title=own |  | first',
    'class=b id=last title=new | Go | second',
    'id=last title=own |  | ',
    'class=a id=last title=own |  | first',
  ],
  Twice: [
    'class=a |  | first',
    'class=b title=new | Go | second',
    'class=outer |  | ',
    'class=a |  | first',
  ],
}

describe('a spread that reads a signal', () => {
  afterEach(() => document.body.replaceChildren())

  for (const [name, wanted] of Object.entries(WANTED)) {
    test(`is followed when it is drawn: ${name}`, async () => {
      const { all } = (await load(SOURCE, 'dom')) as unknown as {
        all: Record<string, (p: { look: Signal<Look> }) => unknown>
      }
      const look = signal<Look>(undefined)
      const root = document.createElement('main')
      document.body.append(root)
      const dispose = render(() => all[name]?.({ look }), root)
      expect(follow(look, root)).toEqual(wanted)
      dispose()
      expect(root.innerHTML).toBe('')
    })

    test(`is followed on the elements of the server: ${name}`, async () => {
      const look = signal<Look>(first)
      const { el, Comp } = await serve(SOURCE, name, { look })
      const problems = mismatches(el)
      const button = el.querySelector('button')
      hydrate(() => Comp({ look }), el)
      expect(el.querySelector('button') === button).toBe(true)
      expect(follow(look, el)).toEqual(wanted)
      expect(problems).toEqual([])
    })
  }

  test('takes a handler and a `ref` that have no value yet when they come', async () => {
    const { B } = await load('export const B = (p) => <button {...p.look.value}>go</button>', 'dom')
    const heard: string[] = []
    const hear = (what: string) => () => heard.push(what)
    const look = signal<Record<string, unknown>>({ onClick: undefined, onScroll: null, ref: false })
    const root = document.createElement('main')
    document.body.append(root)
    render(() => B?.({ look }), root)
    look.value = { onClick: hear('click'), onScroll: hear('scroll'), ref: hear('ref') }
    const press = () => {
      for (const type of ['click', 'scroll'])
        root.querySelector('button')?.dispatchEvent(new Event(type, { bubbles: true }))
      return heard.splice(0)
    }
    expect(press()).toEqual(['ref', 'click', 'scroll'])
    look.value = { onClick: hear('other'), onScroll: undefined }
    expect(press()).toEqual(['other'])
  })

  test('reads a value only where it is used, and only what comes after it in the source', async () => {
    const mod = await load(
      `const read = []
      export const seen = read
      const Card = (p) => <p title={p.title}>{p.text}</p>
      export const A = (p) => <Card {...(read.push('early'), p.early.value)} title="own" {...(read.push('late'), p.late.value)} />`,
      'dom',
    )
    const { A, seen } = mod as unknown as { A: (p: object) => unknown; seen: string[] }
    const early = signal<Look>({ title: 'a', text: 'x' })
    const late = signal<Look>({})
    const root = document.createElement('main')
    render(() => A({ early, late }), root)
    expect([root.innerHTML, seen.splice(0).sort()]).toEqual([
      '<p title="own">x</p>',
      ['early', 'late'],
    ])
    late.value = { title: 'b' }
    expect([root.innerHTML, seen.splice(0)]).toEqual(['<p title="b">x</p>', ['late']])
    early.value = { title: 'c', text: 'y' }
    expect([root.innerHTML, seen.splice(0)]).toEqual(['<p title="b">y</p>', ['early']])
  })
})

test('`{...(on && props)}` spreads nothing while it is off, alone and beside other props', async () => {
  const source = `const Card = (p) => <p class={p.look}>{p.text}</p>
  export function A(p) {
    'use island'
    const extra = p.on && { title: 'extra', look: 'big' }
    return <div {...extra}><i class="x" {...extra} /><Card text="a" {...extra} /><Card {...extra} text="b" /></div>
  }`
  for (const on of [false, true]) {
    const { el, Comp } = await serve(source, 'A', { on })
    const html = el.innerHTML
    const problems = mismatches(el)
    hydrate(() => Comp({ on }), el)
    expect([el.innerHTML, problems]).toEqual([html, []])
    expect(el.querySelectorAll('[title=extra]')).toHaveLength(on ? 2 : 0)
    expect(el.querySelectorAll('p.big')).toHaveLength(on ? 2 : 0)
    el.remove()
  }
})
