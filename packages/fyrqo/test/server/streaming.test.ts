import { describe, expect, test } from 'bun:test'
import { STATE_KEY } from '#config/keys'
import {
  Await,
  createContext,
  currentScope,
  ErrorBoundary,
  For,
  provide,
  Suspense,
  signal,
  useContext,
} from '#core'
import type { LayoutModule, PageModule } from '#router'
import { createHandler, defer } from '../../src/server/index.ts'
import {
  c,
  esc,
  hole,
  island,
  type RenderContext,
  RenderTimeoutError,
  renderToStream,
  renderToString,
  renderToStringAsync,
  SSRNode,
} from '../../src/server/runtime.ts'

const rctx = (): RenderContext => ({ resolveIsland: () => undefined, islands: [], dev: false })
const html = (s: string): SSRNode => new SSRNode(s)
/** Joins rendered parts the way compiled templates do. */
const join = (...parts: unknown[]): SSRNode => html(parts.map((p) => esc(p)).join(''))
const later = <T>(value: T, ms: number): Promise<T> =>
  new Promise((resolve) => setTimeout(() => resolve(value), ms))

async function collect(chunks: AsyncGenerator<string>): Promise<string[]> {
  const out: string[] = []
  for await (const chunk of chunks) out.push(chunk)
  return out
}

describe('renderToStream', () => {
  test('a Suspense region sends its fallback, then streams when its data arrives', async () => {
    const data = later('loaded!', 20)
    const stream = await renderToStream(
      () =>
        join(
          html('<h1>Shell</h1>'),
          Suspense({
            fallback: html('<p>Loading…</p>') as never,
            get children() {
              return Await({ value: data, children: (v) => html(`<p>${v}</p>`) as never })
            },
          }),
        ),
      rctx(),
    )
    expect(stream.streaming).toBe(true)
    expect(stream.shell).toBe(
      '<h1>Shell</h1><fyrqo-suspense id="fq1"><p>Loading…</p></fyrqo-suspense>',
    )
    expect(await collect(stream.chunks())).toEqual([
      '<template data-fq="1"><p>loaded!</p></template><fyrqo-swap></fyrqo-swap>',
    ])
  })

  test('regions stream in the order they finish; nested regions stream on their own', async () => {
    const slow = later('slow', 40)
    const fast = later('fast', 5)
    const inner = later('inner', 25)
    const region = (value: Promise<string>, nested?: () => unknown) =>
      Await({
        value,
        fallback: html('…') as never,
        children: (v) => join(html(`[${v}]`), nested?.()) as never,
      })
    const stream = await renderToStream(
      () =>
        join(
          region(slow),
          region(fast, () => region(inner)),
        ),
      rctx(),
    )
    const chunks = await collect(stream.chunks())
    expect(
      chunks.map((c) =>
        c
          .match(/data-fq="(\d+)">(.*?)<\/template>/)
          ?.slice(1)
          .join(':'),
      ),
    ).toEqual(['2:[fast]<fyrqo-suspense id="fq3">…</fyrqo-suspense>', '3:[inner]', '1:[slow]'])
  })

  test('what a fallback waits for never stands in the place of the content', async () => {
    const Late = async (props: { text: string }) => html(await later(props.text, 1))
    const content = (v: string) => join(`[${v}]`, c(Late, { text: 'a' }), later('b', 1)) as never
    const waiting = () => join(c(Late, { text: 'please ' }), later('wait', 1)) as never
    const regions = [
      () =>
        c(Await<string>, {
          value: later('value', 20),
          get fallback() {
            return waiting()
          },
          children: content,
        }),
      () =>
        c(Suspense, {
          get fallback() {
            return waiting()
          },
          get children() {
            return Await({ value: later('value', 20), children: content })
          },
        }),
    ]
    for (const region of regions) {
      const page = () => join(region(), later('!', 1))
      const stream = await renderToStream(page, rctx())
      expect(stream.shell).toBe('<fyrqo-suspense id="fq1">please wait</fyrqo-suspense>!')
      expect(await collect(stream.chunks())).toEqual([
        '<template data-fq="1">[value]ab</template><fyrqo-swap></fyrqo-swap>',
      ])
      expect(await renderToStringAsync(page, rctx())).toBe('[value]ab!')
    }
  })

  test('data outside any Suspense region holds the shell until it arrives', async () => {
    const stream = await renderToStream(
      () => join(html('<b>'), later('ready', 10), html('</b>')),
      rctx(),
    )
    expect(stream.streaming).toBe(false)
    expect(stream.shell).toBe('<b>ready</b>')
  })

  test('async components are called once, however many passes the render takes', async () => {
    let calls = 0
    const Profile = async (props: { id: number }) => {
      calls++
      const name = await later(`user ${props.id}`, 5)
      return html(`<span>${name}</span>`)
    }
    const out = await renderToStringAsync(
      () => join(c(Profile, { id: 1 }), c(Profile, { id: 2 }), later('!', 15)),
      rctx(),
    )
    expect(out).toBe('<span>user 1</span><span>user 2</span>!')
    expect(calls).toBe(2)
  })

  describe('what comes after a part keeps its place when a later pass shows more of that part', () => {
    const Side = async (): Promise<unknown> => html(await later('side', 1))
    const Row = (p: { id: number }): unknown => html(`<li>${p.id}</li>`)
    const Slow = async (p: { id: number }): Promise<unknown> =>
      html(`<li>slow ${await later(p.id, 2)}</li>`)
    const Rows = (p: { ids: number[] }): unknown =>
      c(For<number, never>, { each: p.ids, children: (id) => c(Row, { id }) as never })
    /** When the data of a part arrives. The shell of a stream has to be there first, on a busy machine too. */
    let arrives: Promise<unknown> = Promise.resolve()
    const data = (): Promise<number[]> => arrives.then(() => [1, 2])
    const Late = async (): Promise<unknown> => c(Rows, { ids: await data() })
    const ids = (show: (ids: number[]) => unknown): unknown =>
      c(Await<number[]>, { value: data(), children: (v) => show(v) as never })

    const parts: Record<string, [part: () => unknown, shown: string]> = {
      'the rows of an <Await>': [() => ids((v) => c(Rows, { ids: v })), '<li>1</li><li>2</li>'],
      'its async components': [
        () => ids((v) => v.map((id) => c(Slow, { id }))),
        '<li>slow 1</li><li>slow 2</li>',
      ],
      'a promise in its list': [() => ids((v) => [v.length, later(' rows', 1)]), '2 rows'],
      'the rows of an async component': [() => c(Late, {}), '<li>1</li><li>2</li>'],
    }
    for (const [name, [part, shown]] of Object.entries(parts))
      test(name, async () => {
        const page = (): unknown => join(part(), c(Side, {}), later('!', 1))
        arrives = later(undefined, 5)
        expect(await renderToStringAsync(page, rctx())).toBe(`${shown}side!`)
        const gate = Promise.withResolvers<void>()
        arrives = gate.promise
        const region = {
          fallback: '…',
          get children() {
            return page() as never
          },
        }
        const stream = await renderToStream(
          () => join(c(Suspense, region), c(Side, {}), later('?', 1)),
          rctx(),
        )
        gate.resolve()
        expect(stream.shell).toBe('<fyrqo-suspense id="fq1">…</fyrqo-suspense>side?')
        expect((await collect(stream.chunks())).join('')).toContain(`>${shown}side!</template>`)
      })

    test('a condition that another component changes', async () => {
      const name = signal('')
      const Names = async (): Promise<unknown> => {
        name.value = await later('bea', 2)
        return 'names '
      }
      const page = (): unknown =>
        join(() => name.value && c(Row, { id: 3 }), c(Names, {}), c(Side, {}))
      expect(await renderToStringAsync(page, rctx())).toBe('<li>3</li>names side')
    })
  })

  test('an island rendered after an `await` in an async component still becomes interactive', async () => {
    const Like = island('/like.tsx', 'Like', (p: { n: number }) => html(`<button>${p.n}</button>`))
    const Post = async () => {
      const likes = await later(7, 5)
      return join(html('<p>post</p>'), c(Like, { n: likes }))
    }
    const ctx: RenderContext = { resolveIsland: () => '/_fyrqo/like.js', islands: [], dev: false }
    const out = await renderToStringAsync(() => c(Post, {}), ctx)
    expect(out).toBe(
      '<p>post</p><fyrqo-island data-c="/_fyrqo/like.js" data-e="Like" data-p="{&quot;n&quot;:7}"><button>7</button></fyrqo-island>',
    )
    expect(ctx.islands.map((i) => i.url)).toEqual(['/_fyrqo/like.js'])
  })

  test('dynamic children are marked for hydration inside islands only, streamed regions too', async () => {
    const Cell = (p: { v: unknown }) => html(`<td>${hole(p.v)}</td>`)
    const Live = island('/live.tsx', 'Live', (p: { v: string }) =>
      join(
        c(Cell, { v: p.v }),
        Suspense({
          fallback: html('<i>…</i>') as never,
          get children() {
            return Await({
              value: later('late', 10),
              children: (v) => c(Cell, { v }) as never,
            })
          },
        }),
      ),
    )
    const ctx: RenderContext = { resolveIsland: () => '/_fyrqo/live.js', islands: [], dev: false }
    const stream = await renderToStream(
      () => join(c(Cell, { v: 'out' }), c(Live, { v: 'in' })),
      ctx,
    )
    expect(stream.shell).toBe(
      '<td>out</td><fyrqo-island data-c="/_fyrqo/live.js" data-e="Live" data-p="{&quot;v&quot;:&quot;in&quot;}"><td><!--[-->in<!--]--></td><fyrqo-suspense id="fq1"><i>…</i></fyrqo-suspense></fyrqo-island>',
    )
    // A region that streams later is still inside the island.
    expect(await collect(stream.chunks())).toEqual([
      '<template data-fq="1"><td><!--[-->late<!--]--></td></template><fyrqo-swap></fyrqo-swap>',
    ])
  })

  test("a client-only page's fallback holds no hydration markers: it is rendered over", () => {
    const Page = island('/page.tsx', 'Page', () => html('never on the server'))
    const ctx: RenderContext = { resolveIsland: () => '/_fyrqo/page.js', islands: [], dev: false }
    const out = renderToString(
      () => c(Page, { 'client:only': () => html(`<p>${hole('Loading')}</p>`) } as never),
      ctx,
    )
    expect(out).toContain('data-u><p>Loading</p></fyrqo-island>')
  })

  test('renderToStringAsync waits for Suspense regions too: complete HTML for prerendering', async () => {
    const out = await renderToStringAsync(
      () =>
        Suspense({
          fallback: html('loading') as never,
          get children() {
            return Await({ value: later('done', 5), children: (v) => html(v) as never })
          },
        }),
      rctx(),
    )
    expect(out).toBe('done')
    // The synchronous renderer can't wait: the region renders its fallback-free pending state.
    expect(
      renderToString(
        () => Await({ value: later('x', 5), children: (v) => html(v) as never }),
        rctx(),
      ),
    ).toBe('')
  })

  test('rejections: Await `error`, else the nearest ErrorBoundary', async () => {
    const failing = Promise.reject(new Error('db down'))
    failing.catch(() => {})
    const out = await renderToStringAsync(
      () =>
        join(
          Await({
            value: failing,
            error: (e) => html(`[${(e as Error).message}]`) as never,
            children: () => html('never') as never,
          }),
          ErrorBoundary({
            fallback: (e) => html(`{${(e as Error).message}}`) as never,
            get children() {
              return Await({ value: failing, children: () => html('never') as never })
            },
          }),
        ),
      rctx(),
    )
    expect(out).toBe('[db down]{db down}')
  })

  test('an ErrorBoundary shows its fallback for whatever fails in it', async () => {
    const down = async (): Promise<never> => {
      await later(0, 1)
      throw new Error('down')
    }
    const around = (children: () => unknown, fallback: (e: Error) => unknown): unknown =>
      c(ErrorBoundary, {
        fallback: (e) => fallback(e as Error) as never,
        get children() {
          return children() as never
        },
      })
    const says = (e: Error): unknown => html(`[${e.message}]`)
    const beside = html('<b>beside</b>')
    const throws = (): never => {
      throw new Error('down')
    }
    const views: Record<string, () => unknown> = {
      'an async component': () => c(down, {}),
      'one beside something else': () => [beside, c(down, {})],
      'a promise': () => down(),
      'a row': () => c(For<number, never>, { each: [1, 2], children: () => c(down, {}) as never }),
      'what is worked out last': () => [beside, throws],
    }
    for (const [name, view] of Object.entries(views)) {
      const page = (): unknown => join(around(view, says), '!')
      expect([name, await renderToStringAsync(page, rctx())]).toEqual([name, '[down]!'])
    }
    // What it shows may wait too. That is not what the children waited for in the same place.
    const Side = async (): Promise<unknown> => html(await later('side', 1))
    const Sorry = async (): Promise<unknown> => html(await later('sorry ', 3))
    const Waits = (): unknown => Await({ value: down(), children: () => 'never' })
    const page = (): unknown =>
      join(
        around(
          () => [c(Waits, {}), c(Side, {})],
          () => c(Sorry, {}),
        ),
        c(Side, {}),
      )
    expect(await renderToStringAsync(page, rctx())).toBe('sorry side')
  })

  describe('a region that fails when the page is sent already', () => {
    type View = () => unknown
    const fails = (why = 'down'): Promise<string> =>
      new Promise((_, reject) => setTimeout(() => reject(new Error(why)), 5))
    const waits = (value: unknown, show = (v: unknown): unknown => html(`${v}`)): unknown =>
      Await({ value, children: (v) => show(v) as never })
    const region = (children: View): unknown =>
      Suspense({
        fallback: html('…') as never,
        get children() {
          return children() as never
        },
      })
    const around = (children: View, fallback: (e: Error) => unknown): unknown =>
      ErrorBoundary({
        fallback: (e) => fallback(e as Error) as never,
        get children() {
          return children() as never
        },
      })
    const says = (e: Error): unknown => html(`[${e.message}]`)
    const throws = (): never => {
      throw new Error('worse')
    }
    /** What replaces the regions of `view`, in the order they finish, and what `onError` heard. */
    async function sent(view: View, timeout = 1000): Promise<[parts: string[], heard: string[]]> {
      const heard: string[] = []
      const onError = (e: unknown): void => void heard.push((e as Error).message)
      const stream = await renderToStream(() => join(view()), rctx(), { timeout, onError })
      expect(stream.shell).toContain('…')
      const chunks = await collect(stream.chunks())
      const html = chunks.map((c) => c.slice(c.indexOf('>') + 1, c.indexOf('</template>')))
      return [html, heard]
    }

    test('shows what the boundary around it shows, and nobody else hears of the error', async () => {
      const views: [View, string[]][] = [
        [() => around(() => region(() => waits(fails())), says), ['[down]']],
        // It fails while it renders what came.
        [() => around(() => region(() => waits(later(1, 5), throws)), says), ['[worse]']],
        // Two regions, each with its own error.
        [
          () =>
            around(
              () => [region(() => waits(fails('one'))), region(() => waits(fails('two')))],
              says,
            ),
          ['[one]', '[two]'],
        ],
        // The nearest one, also from a region inside a region.
        [() => around(() => region(() => around(() => waits(fails()), says)), throws), ['[down]']],
        // A region that comes after something else.
        [() => around(() => ['also ', () => region(() => waits(fails()))], says), ['[down]']],
        [
          () =>
            around(
              () => region(() => waits(later(1, 5), () => region(() => waits(fails())))),
              says,
            ),
          ['<fyrqo-suspense id="fq2">…</fyrqo-suspense>', '[down]'],
        ],
        // One that fails itself leaves it to the next one.
        [() => around(() => around(() => region(() => waits(fails())), throws), says), ['[worse]']],
        // What it shows may wait too, and its components are its own.
        [
          () => {
            const Failing = async (): Promise<unknown> => html(await fails())
            const Shown = async (): Promise<unknown> => html(await later('sorry', 5))
            return around(
              () => region(() => c(Failing, {})),
              () => c(Shown, {}),
            )
          },
          ['sorry'],
        ],
      ]
      for (const [view, parts] of views) {
        expect(await sent(view)).toEqual([parts, []])
      }
    })

    test('data that takes too long is such an error; without a boundary the fallback stays', async () => {
      const late = (): unknown => region(() => waits(new Promise(() => {})))
      // In the words of the error page, on the Rust server too (`crates/fyrqo/tests/app.rs`).
      const [shown, unheard] = await sent(() => around(late, says), 20)
      expect([shown, unheard]).toEqual([['[The page took too long to load]'], []])
      const [none, heard] = await sent(late, 20)
      expect([none, heard.length]).toEqual([[], 1])
      expect(await sent(() => region(() => waits(fails())))).toEqual([[], ['down']])
    })

    test('a region has the contexts around it also when it streams', async () => {
      const Theme = createContext('light')
      const themed = (): unknown => html(useContext(Theme))
      const [parts] = await sent(() =>
        provide(Theme, 'dark', () =>
          region(() =>
            waits(later(1, 5), () =>
              join(
                themed(),
                region(() => waits(later(1, 5), themed)),
              ),
            ),
          ),
        ),
      )
      expect(parts[0]).toStartWith('dark')
      expect(parts[1]).toBe('dark')
    })
  })

  test('timeouts: the shell fails; a late region keeps its fallback', async () => {
    const never = new Promise(() => {})
    await expect(renderToStream(() => join(never), rctx(), { timeout: 20 })).rejects.toBeInstanceOf(
      RenderTimeoutError,
    )
    const errors: unknown[] = []
    const original = console.error
    console.error = (...args: unknown[]) => errors.push(args)
    const stream = await renderToStream(
      () =>
        Await({
          value: never,
          fallback: html('waiting') as never,
          children: () => html('x') as never,
        }),
      rctx(),
      { timeout: 20 },
    )
    const chunks = await collect(stream.chunks())
    console.error = original
    expect(stream.shell).toContain('waiting')
    expect(chunks).toEqual([])
    // (What an earlier test left running can log in the meantime.)
    expect(errors.filter((line) => String(line).includes('streamed region')).length).toBe(1)
  })
})

/* ------------------------------------------------------------------ the HTTP response */

const manifest = { islands: {}, loader: 'console.log("loader")' }
const get = (path: string, headers: Record<string, string> = {}): Request =>
  new Request(`http://localhost${path}`, { headers: { accept: 'text/html', ...headers } })
const layout: LayoutModule = {
  default: (p) => join(html('<main>'), p.children, html('</main>')) as never,
}

/** A page whose loader defers its slow part. */
const page: PageModule = {
  loader: () => ({ title: 'Report', rows: defer(later(['a', 'b'], 20)) }),
  default: (p) => {
    const data = p.data as { title: string; rows: Promise<string[]> }
    // Uses per-request state (like a store would) inside the streamed part.
    return join(
      html(`<h1>${data.title}</h1>`),
      Suspense({
        fallback: html('<p>Loading rows…</p>') as never,
        get children() {
          return Await({
            value: data.rows,
            children: (rows) => {
              const scope = currentScope()
              const state = (scope?.data.get(STATE_KEY) as Map<string, () => unknown>) ?? new Map()
              state.set('report', () => ({ count: rows.length }))
              scope?.data.set(STATE_KEY, state)
              return html(`<ul>${rows.map((r) => `<li>${r}</li>`).join('')}</ul>`) as never
            },
          })
        },
      }),
    ) as never
  },
}

describe('streaming responses', () => {
  const handler = createHandler({
    routes: [{ id: '/report', pattern: '/report', page, layouts: [layout] }],
    manifest,
  })

  test('the shell comes first, then the region with its state, then the end of the document', async () => {
    const res = await handler(get('/report'))
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(res.headers.get('x-accel-buffering')).toBe('no')
    const reader = (res.body as ReadableStream<Uint8Array>).getReader()
    const decoder = new TextDecoder()
    const first = decoder.decode((await reader.read()).value)
    expect(first).toContain('<main><h1>Report</h1><fyrqo-suspense id="fq1"><p>Loading rows…</p>')
    expect(first).toContain('customElements.define("fyrqo-swap"')
    expect(first).toContain('fyrqo-suspense{display:contents}')
    expect(first).not.toContain('</html>')
    let rest = ''
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      rest += decoder.decode(value)
    }
    expect(rest).toContain(
      '<template data-fq="1"><ul><li>a</li><li>b</li></ul></template><fyrqo-swap></fyrqo-swap>',
    )
    expect(rest).toContain(
      '<script type="application/json" data-fyrqo-state>[{"report":1},{"count":2},2]</script>',
    )
    expect(rest.endsWith('</body></html>')).toBe(true)
    // No island on the page: no code for islands (RFC 0020).
    expect(first + rest).not.toContain('console.log("loader")')
  })

  test('the island loader is sent once, after the first HTML that holds an island', async () => {
    const LOADER = '<script type="module" async>console.log("loader")</script>'
    const Like = island('/like.tsx', 'Like', (p: { n: number }) => html(`<button>${p.n}</button>`))
    // Through `c`, as compiled pages call components: it gives each call its place in the tree.
    const region = (n: Promise<number>) =>
      c(Suspense, {
        fallback: html('<p>…</p>') as never,
        get children() {
          return c(Await<number>, {
            value: n,
            children: (v) => c(Like, { n: v }) as never,
          }) as never
        },
      })
    const streamed = createHandler({
      routes: [
        // An island in the shell, and another in a region.
        {
          id: '/shell',
          pattern: '/shell',
          page: { default: () => join(c(Like, { n: 1 }), region(later(2, 10))) as never },
          layouts: [],
        },
        // Islands in two regions only.
        {
          id: '/late',
          pattern: '/late',
          page: {
            default: () =>
              join(html('<h1>Late</h1>'), region(later(1, 10)), region(later(2, 30))) as never,
          },
          layouts: [],
        },
      ],
      manifest: { islands: { '/like.tsx': '/_fyrqo/like.js' }, loader: 'console.log("loader")' },
    })
    const parts = async (path: string): Promise<string[]> => {
      const reader = ((await streamed(get(path))).body as ReadableStream<Uint8Array>).getReader()
      const decoder = new TextDecoder()
      const out: string[] = []
      for (;;) {
        const { done, value } = await reader.read()
        if (done) return out
        out.push(decoder.decode(value))
      }
    }

    const shell = await parts('/shell')
    expect(shell[0]?.endsWith(LOADER)).toBe(true)
    expect(shell.join('').split(LOADER).length).toBe(2)

    const late = await parts('/late')
    expect(late[0]).not.toContain(LOADER)
    // Right after the first region, which brought the first island.
    expect(late[1]).toContain('data-p="{&quot;n&quot;:1}"')
    expect(late[1]?.endsWith(`<fyrqo-swap></fyrqo-swap>${LOADER}`)).toBe(true)
    expect(late.join('').split(LOADER).length).toBe(2)
  })

  test('prerender requests get complete HTML, no streaming', async () => {
    const text = await (await handler(get('/report'), { prerender: true })).text()
    expect(text).toContain('<main><h1>Report</h1><ul><li>a</li><li>b</li></ul></main>')
    expect(text).not.toContain('fyrqo-suspense')
    expect(text).not.toContain('fyrqo-swap')
  })

  test('+loading: a page that waits for data streams after its loading page', async () => {
    const slow: PageModule = {
      default: () =>
        join(html('<article>'), later('slow content', 10), html('</article>')) as never,
    }
    const fast: PageModule = { default: () => html('<article>fast</article>') as never }
    const loading = { default: () => html('<div class="skeleton"></div>') as never }
    const h = createHandler({
      routes: [
        { id: '/slow', pattern: '/slow', page: slow, layouts: [layout], loading },
        { id: '/fast', pattern: '/fast', page: fast, layouts: [layout], loading },
      ],
      manifest,
    })
    const text = await (await h(get('/slow'))).text()
    expect(text).toContain(
      '<main><fyrqo-suspense id="fq1"><div class="skeleton"></div></fyrqo-suspense></main>',
    )
    expect(text).toContain('<template data-fq="1"><article>slow content</article></template>')
    // A page with nothing to wait for is sent whole, without the loading page.
    const fastText = await (await h(get('/fast'))).text()
    expect(fastText).toContain('<main><article>fast</article></main>')
    expect(fastText).not.toContain('skeleton')
  })

  test('data that never arrives outside a region: 504 error page', async () => {
    const stuck: PageModule = { default: () => join(new Promise(() => {})) as never }
    const h = createHandler({
      routes: [{ id: '/stuck', pattern: '/stuck', page: stuck, layouts: [] }],
      manifest,
      options: { renderTimeout: 20 },
    })
    const original = console.error
    console.error = () => {}
    const res = await h(get('/stuck'))
    console.error = original
    expect(res.status).toBe(504)
  })
})
