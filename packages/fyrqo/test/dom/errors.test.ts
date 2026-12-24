import './setup.ts'
import { afterAll, describe, expect, test } from 'bun:test'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { compile } from '#compiler'
import { ErrorBoundary, signal } from '#core'
import { insert, render } from '../../src/dom/index.ts'

let seq = 0
async function load(source: string): Promise<Record<string, unknown>> {
  const { code } = compile(source, 'test.tsx', {
    mode: 'dom',
    domRuntime: '#dom',
    ssrRuntime: '#server/runtime',
  })
  const file = join(import.meta.dir, '.compiled-errors', `m${seq++}-${Bun.hash(code)}.ts`)
  await Bun.write(file, code)
  return import(file)
}
afterAll(() => rmSync(join(import.meta.dir, '.compiled-errors'), { recursive: true, force: true }))

/** The HTML in `el` without the comments that mark places. */
function withoutComments(el: Element): string {
  const copy = el.cloneNode(true) as Element
  const drop = (node: Node): void => {
    for (const child of [...node.childNodes])
      if (child.nodeType === Node.COMMENT_NODE) child.remove()
      else drop(child)
  }
  drop(copy)
  return copy.innerHTML
}

describe('ErrorBoundary in the browser', () => {
  test('shows the fallback from compiled TSX', async () => {
    const m = await load(`
      import { ErrorBoundary } from 'fyrqo'
      function Bad(): JSX.Element { throw new Error('boom') }
      export function App() {
        return <div><ErrorBoundary fallback={(e) => <p>{(e as Error).message}</p>}><Bad /></ErrorBoundary></div>
      }`)
    const el = document.createElement('div')
    render(m.App as () => Node, el)
    expect(el.innerHTML).toBe('<div><p>boom</p></div>')
  })

  // What stands beside another child is read by the place the boundary is in, not by the boundary itself.
  test.each([
    ['an only child', `{on.value ? boom() : 'x'}`],
    ['an expression beside an element', `<p>a</p>{on.value ? boom() : 'x'}`],
    ['one in a list', `<p>a</p>{[1, () => (on.value ? boom() : 'x')]}`],
    ['<Show> beside an element', `<p>a</p><Show when={on.value}>{() => boom()}</Show>`],
    ['a computed value beside an element', `<p>a</p>{late}`],
    ['a component beside an element', `<p>a</p><Part />`],
  ])('takes the error of %s, at the start, later and again', async (name, children) => {
    const only = name === 'an only child'
    const m = await load(`
      import { computed, ErrorBoundary, Show, signal } from 'fyrqo'
      export const on = signal(true)
      const boom = (): string => { throw new Error('boom') }
      const late = computed(() => (on.value ? boom() : 'x'))
      function Part() { return <b>{on.value ? boom() : 'x'}</b> }
      export function App() {
        return <div><ErrorBoundary fallback={(e, reset) => <i onClick={reset}>{(e as Error).message}</i>}>${children}</ErrorBoundary><hr /></div>
      }`)
    const on = m.on as { value: boolean }
    const el = document.createElement('div')
    document.body.append(el)
    const stop = render(m.App as () => Node, el)
    const caught = '<div><i>boom</i><hr></div>'
    const seen = (): string => withoutComments(el)
    expect(seen()).toBe(caught)
    for (let round = 0; round < 2; round++) {
      on.value = false
      // An only child that has failed is read by the boundary itself, which looks again when its signal changes.
      if (only) expect(seen()).toBe('<div>x<hr></div>')
      else expect(seen()).toBe(caught)
      el.querySelector('i')?.click()
      expect(seen()).not.toContain('boom')
      expect(seen()).toEndWith('<hr></div>')
      on.value = true
      expect(seen()).toBe(caught)
    }
    stop()
    el.remove()
  })

  test('an error of the fallback goes to the boundary around it', async () => {
    const m = await load(`
      import { ErrorBoundary } from 'fyrqo'
      const boom = (text: string): string => { throw new Error(text) }
      export function App() {
        return <div><ErrorBoundary fallback={(e) => <i>{(e as Error).message}</i>}><ErrorBoundary fallback={<><u>b</u>{boom('outer')}</>}><p>a</p>{boom('inner')}</ErrorBoundary></ErrorBoundary></div>
      }`)
    const el = document.createElement('div')
    render(m.App as () => Node, el)
    expect(withoutComments(el)).toBe('<div><i>outer</i></div>')
  })

  test('reset renders the children again', () => {
    const broken = signal(true)
    let reset: (() => void) | undefined
    const el = document.createElement('div')
    render(
      () =>
        ErrorBoundary({
          fallback: (_e, r) => {
            reset = r
            return 'fallback'
          },
          get children() {
            if (broken.value) throw new Error('b')
            return 'ok'
          },
        }),
      el,
    )
    expect(el.textContent).toBe('fallback')
    broken.value = false
    reset?.()
    expect(el.textContent).toBe('ok')
  })

  test('catches errors thrown by reactive updates after mounting', () => {
    const n = signal(1)
    const el = document.createElement('div')
    render(
      () =>
        ErrorBoundary({
          fallback: (e) => `caught: ${(e as Error).message}`,
          get children() {
            const span = document.createElement('span')
            insert(span, () => {
              if (n.value > 1) throw new Error('too big')
              return String(n.value)
            })
            return span
          },
        }),
      el,
    )
    expect(el.textContent).toBe('1')
    n.value = 2
    expect(el.textContent).toBe('caught: too big')
  })

  test('a static fallback works too', () => {
    const el = document.createElement('div')
    render(
      () =>
        ErrorBoundary({
          fallback: 'nope',
          get children(): string {
            throw new Error('x')
          },
        }),
      el,
    )
    expect(el.textContent).toBe('nope')
  })

  test('errors with no boundary still surface', () => {
    const n = signal(1)
    const el = document.createElement('div')
    render(() => {
      const span = document.createElement('span')
      insert(span, () => {
        if (n.value > 1) throw new Error('loose')
        return 'a'
      })
      return span
    }, el)
    expect(() => {
      n.value = 2
    }).toThrow('loose')
  })
})

describe('render keeps server HTML when an island fails', () => {
  test('restores the original children and rethrows', () => {
    const el = document.createElement('div')
    el.innerHTML = '<p>server html</p>'
    expect(() =>
      render(() => {
        throw new Error('mount failed')
      }, el),
    ).toThrow('mount failed')
    expect(el.innerHTML).toBe('<p>server html</p>')
  })
})
