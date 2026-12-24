import { expect, test } from 'bun:test'
import { Await, createContext, ErrorBoundary, For, provide, Suspense, useContext } from '#core'
import type { LayoutModule, PageModule } from '#router'
import { createHandler } from '../../src/server/index.ts'
import {
  c,
  esc,
  hole,
  island,
  type RenderContext,
  raw,
  renderToStream,
  renderToStringAsync,
  SSRNode,
} from '../../src/server/runtime.ts'

// Markup that an async component returns, or makes before its first `await`, may still wait for something itself.

const rctx = (): RenderContext => ({
  resolveIsland: () => '/_fyrqo/i.js',
  islands: [],
  dev: false,
})
const html = (s: string): SSRNode => new SSRNode(s)
const tag = (name: string, ...parts: unknown[]): SSRNode =>
  html(`<${name}>${parts.map((p) => hole(p)).join('')}</${name}>`)
const later = <T>(value: T, ms = 2): Promise<T> => Bun.sleep(ms).then(() => value)
const complete = (page: () => unknown): Promise<string> => renderToStringAsync(page, rctx())

let calls = 0
const Post = async (p: { id: number }) => {
  calls++
  return tag('li', await later(p.id))
}

test('what waits after an `await` is shown: components, promises, lists, parts', async () => {
  calls = 0
  const Page = async () => {
    const title = await later('T')
    return tag(
      'main',
      title,
      c(Post, { id: 1 }),
      later('text <'),
      c(Await<string>, { value: later('v'), children: (v) => tag('b', v) as never }),
      c(For<number, never>, {
        each: [2, 3],
        children: (id: number) => c(Post, { id }) as never,
      } as never),
      [c(Post, { id: 4 }), later(5)],
    )
  }
  expect(await complete(() => c(Page, {}))).toBe(
    '<main>T<li>1</li>text &lt;<b>v</b><li>2</li><li>3</li><li>4</li>5</main>',
  )
  // Each of them is called once.
  expect(calls).toBe(4)
})

test('also without an `await` before it, and several levels deep', async () => {
  const Deep = async (p: { n: number }): Promise<SSRNode> =>
    p.n ? tag('p', p.n, c(Deep, { n: p.n - 1 })) : tag('i', c(Post, { id: 0 }))
  expect(await complete(() => c(Deep, { n: 3 }))).toBe('<p>3<p>2<p>1<i><li>0</li></i></p></p></p>')
})

test('a `<Suspense>` in it streams, and an `<ErrorBoundary>` in it catches what fails', async () => {
  const Fails = async () => {
    await later(0)
    throw new Error('gone')
  }
  const Page = async () => {
    await later(0)
    return tag(
      'main',
      c(Suspense, {
        fallback: html('<i>wait</i>') as never,
        get children() {
          return c(Post, { id: 1 }) as never
        },
      } as never),
      c(ErrorBoundary, {
        fallback: (e: unknown) => tag('b', (e as Error).message) as never,
        get children() {
          return c(Fails, {}) as never
        },
      } as never),
    )
  }
  const stream = await renderToStream(() => c(Page, {}), rctx())
  expect(stream.shell).toContain('<b>gone</b>')
  let all = stream.shell
  for await (const chunk of stream.chunks) all += chunk
  expect(all).toContain('<li>1</li>')
  expect(all).not.toContain('fyrqo-late')
})

test('contexts hold after an `await`, also in what waits there', async () => {
  const Theme = createContext('none')
  const Leaf = (p: { at: string }) => html(`${p.at}:${useContext(Theme)} `)
  const Inner = async () => {
    await later(0)
    return html(esc(c(Leaf, { at: 'inner' })))
  }
  const Outer = async () => {
    await later(0)
    return tag('p', c(Leaf, { at: 'outer' }), c(Inner, {}))
  }
  const page = () => [
    c(Leaf, { at: 'before' }),
    provide(Theme, 'dark', () => c(Outer, {})),
    c(Leaf, { at: 'after' }),
  ]
  expect(await complete(page)).toBe('before:none <p>outer:dark inner:dark </p>after:none ')
})

test("an island's children that wait are drawn before the island is tagged", async () => {
  const Card = island('/card.tsx', 'Card', (p: { children: unknown }) => tag('div', p.children))
  const kids = (children: () => unknown): Parameters<typeof Card>[0] =>
    ({
      get children() {
        return children()
      },
    }) as never
  const Page = async () => {
    await later(0)
    return html(
      esc(
        c(
          Card,
          kids(() => c(Post, { id: 1 })),
        ),
      ),
    )
  }
  const out = await complete(() => c(Page, {}))
  expect(out).toContain('<!--{--><li>1</li><!--}-->')
  // The same tag as for an island outside of any async component.
  expect(out).toBe(
    await complete(() =>
      c(
        Card,
        kids(() => c(Post, { id: 1 })),
      ),
    ),
  )
})

test('raw HTML and text elements get it too', async () => {
  const Page = async () => {
    await later(0)
    const node = tag('p', c(Post, { id: 1 }))
    return () => html(`${raw(node)}<title>${esc(later('t'), false)}</title>`)
  }
  expect(await complete(() => c(Page, {}))).toBe('<p><li>1</li></p><title>t</title>')
})

test('visitors at the same time each get their own', async () => {
  const Page = async (p: { id: number }) => {
    await later(0, p.id % 3)
    return tag('main', c(Post, { id: p.id }), later(p.id, p.id % 5))
  }
  const ids = Array.from({ length: 40 }, (_, i) => i)
  expect(await Promise.all(ids.map((id) => complete(() => c(Page, { id }))))).toEqual(
    ids.map((id) => `<main><li>${id}</li>${id}</main>`),
  )
})

test('an async page in an async layout: each is called once', async () => {
  const called: string[] = []
  const page: PageModule = {
    default: (async () => {
      called.push('page')
      return tag('h1', c(Post, { id: 1 }))
    }) as never,
  }
  const layout: LayoutModule = {
    default: (async (p: { children: unknown }) => {
      called.push('layout')
      await later(0)
      return tag('main', p.children)
    }) as never,
  }
  const handler = createHandler({
    routes: [{ id: '/', pattern: '/', page, layouts: [layout] }],
    manifest: { islands: {}, loader: '' },
  })
  const answer = await handler(
    new Request('http://localhost/', { headers: { accept: 'text/html' } }),
  )
  expect(await answer.text()).toContain('<main><h1><li>1</li></h1></main>')
  expect(called).toEqual(['page', 'layout'])
})
