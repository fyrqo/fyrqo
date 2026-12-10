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
