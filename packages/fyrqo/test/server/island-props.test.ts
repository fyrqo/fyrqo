import { expect, spyOn, test } from 'bun:test'
import type { PageModule } from '#router'
import { ISLAND_PROPS_WARN_BYTES } from '../../src/config/defaults.ts'
import { createHandler } from '../../src/server/index.ts'
import { largeProps } from '../../src/server/island-props.ts'
import { esc, hole, island, renderToString, SSRNode, ssrAttr } from '../../src/server/runtime.ts'

// The same cases and words as the Rust runtime's test in `crates/fyrqo/src/render.rs`.
test('large island props get a warning: they are in the HTML of every page that renders the island', () => {
  expect(largeProps('Chart', 'x'.repeat(ISLAND_PROPS_WARN_BYTES))).toBeUndefined()
  expect(largeProps('Chart', 'x'.repeat(40 * 1024))).toBe(
    '[fyrqo] island <Chart>: its props are 40 KB of JSON in the HTML of every page that renders it (the warning starts at 16 KB, `app.islands.propsWarn`). Pass the island only what it shows, or let it fetch the rest from an endpoint.',
  )
  // Bytes, not characters: `é` is two.
  expect(largeProps('Chart', 'é'.repeat(ISLAND_PROPS_WARN_BYTES / 2))).toBeUndefined()
  expect(largeProps('Chart', 'é'.repeat(ISLAND_PROPS_WARN_BYTES / 2 + 1))).toBeDefined()
})

test('what JSON changes in a prop gets a warning with its path, in development', () => {
  const List = island('i', 'List', () => new SSRNode('<b></b>'))
  const warned = spyOn(console, 'warn').mockImplementation(() => {})
  const said = (props: object, dev = true): unknown[] => {
    warned.mockClear()
    renderToString(() => List(props), { resolveIsland: () => '/i.js', islands: [], dev })
    return warned.mock.calls.flat()
  }
  try {
    const due = new Date(0)
    for (const [props, start] of [
      [{ due }, 'due is a Date: it arrives as a string on the client.'],
      [
        { data: { rows: [{ id: 1 }, { due }] } },
        'data.rows[1].due is a Date: it arrives as a string',
      ],
      [{ tags: new Set() }, 'tags is a Set: it arrives as {} on the client.'],
      [{ data: { by: new Map() } }, 'data.by is a Map: it arrives as {} on the client.'],
      [
        { data: { late: Promise.resolve() } },
        'data.late is a promise: it arrives as {} on the client.',
      ],
      [{ next: new URL('https://a.test/') }, 'next is a URL: it arrives as text on the client.'],
      [{ column: { format: () => '' } }, 'column.format is a function, which JSON leaves out'],
    ] as const) {
      expect(said(props)).toEqual([expect.stringContaining(`[fyrqo] island <List>: ${start}`)])
      expect(said(props, false)).toEqual([])
    }
    expect(
      said({ due: due.toISOString(), url: new URL('https://a.test/'), rows: [1, null] }),
    ).toEqual([])
  } finally {
    warned.mockRestore()
  }
})

test('an island that is a part of a table gets a warning in development: the browser moves it out', () => {
  const warned = spyOn(console, 'warn').mockImplementation(() => {})
  const said = (html: string, dev = true): unknown[] => {
    warned.mockClear()
    const Row = island('i', 'Row', () => new SSRNode(html))
    renderToString(() => Row({}), { resolveIsland: () => '/i.js', islands: [], dev })
    return warned.mock.calls.flat()
  }
  try {
    for (const [html, start, end] of [
      ['<tr><td>1</td></tr>', 'draws <tr>', 'Make the whole table the island.'],
      ['<!--[--><thead class="a"></thead><!--]-->', 'draws <thead>', 'the whole table'],
      ['<option>1</option>', 'draws <option>', 'the whole select'],
    ] as const) {
      expect(said(html)).toEqual([expect.stringContaining(`[fyrqo] island <Row> ${start}`)])
      expect(said(html)).toEqual([expect.stringContaining(end)])
      expect(said(html, false)).toEqual([])
    }
    for (const html of ['<table><tr></tr></table>', '<track>', '<th-price></th-price>', 'text'])
      expect(said(html)).toEqual([])
  } finally {
    warned.mockRestore()
  }
})

test('the size is `app.islands.propsWarn`: another number of bytes, or 0 for never', () => {
  expect(largeProps('Chart', 'x'.repeat(40 * 1024), 64 * 1024)).toBeUndefined()
  expect(largeProps('Chart', 'x'.repeat(3000), 2048)).toContain(
    'its props are 3 KB of JSON in the HTML of every page that renders it (the warning starts at 2 KB,',
  )
  expect(largeProps('Chart', 'x'.repeat(1024 * 1024), 0)).toBeUndefined()
})

test('the warning is for development: a production render says nothing', () => {
  const Chart = island('i', 'Chart', () => new SSRNode('<b></b>'))
  const rows = Array.from({ length: 2000 }, (_, i) => ({ id: i, label: `row number ${i}` }))
  const render = (dev: boolean, propsWarn?: number): string[] => {
    const original = console.warn
    const warned: string[] = []
    console.warn = (...a: unknown[]) => warned.push(a.map(String).join(' '))
    try {
      const html = renderToString(() => Chart({ rows }), {
        resolveIsland: () => '/i.js',
        islands: [],
        dev,
        ...(propsWarn !== undefined ? { propsWarn } : {}),
      })
      expect(html).toContain('<fyrqo-island data-c="/i.js" data-e="Chart"')
    } finally {
      console.warn = original
    }
    return warned
  }
  expect(render(true)).toEqual([
    expect.stringContaining('island <Chart>: its props are 72 KB of JSON'),
  ])
  expect(render(false)).toEqual([])
  // The render reads the size from its context, where the handler puts `app.islands.propsWarn`.
  expect(render(true, 128 * 1024)).toEqual([])
  expect(render(true, 0)).toEqual([])
})

test('the handler passes `app.islands.propsWarn` to the render', async () => {
  const Chart = island('src/chart.tsx', 'Chart', () => new SSRNode('<b></b>'))
  // A server render returns an SSRNode where the page's type says Element: the cast the other handler tests use.
  const page: PageModule = { default: () => Chart({ rows: 'x'.repeat(3000) }) as never }
  const warnings = async (islands?: { propsWarn: number }): Promise<string[]> => {
    const original = console.warn
    const warned: string[] = []
    console.warn = (...a: unknown[]) => warned.push(a.map(String).join(' '))
    try {
      const handle = createHandler({
        routes: [{ id: '/', pattern: '/', page, layouts: [] }],
        manifest: {
          islands: { 'src/chart.tsx': '/_fyrqo/chart.js' },
          loader: '',
          css: { inline: '' },
        },
        options: { dev: true, ...(islands ? { islands } : {}) },
      })
      const html = await (await handle(new Request('http://localhost/'))).text()
      expect(html).toContain('data-e="Chart"')
    } finally {
      console.warn = original
    }
    return warned.filter((w) => w.includes('island <Chart>'))
  }
  // 3 KB of props: under the default, over a limit of 2 KB, and never with 0.
  expect(await warnings()).toEqual([])
  expect(await warnings({ propsWarn: 2048 })).toEqual([
    expect.stringContaining('its props are 3 KB of JSON'),
  ])
  expect(await warnings({ propsWarn: 0 })).toEqual([])
})

// As in the Rust runtime's test of the children's marks, with the same tag.
test('the children have marks and a tag of their own; without marks, or as a text too, one of all the HTML', () => {
  const render = (
    view: (props: { children: unknown }) => string,
    children: unknown = new SSRNode('<p>x</p>'),
  ): string => {
    const Box = island(
      '/box.tsx',
      'Box',
      (props: { children: unknown }) => new SSRNode(view(props)),
    )
    const ctx = { resolveIsland: () => '/_fyrqo/box.js', islands: [], dev: false }
    return renderToString(() => Box({ children }), ctx)
  }
  expect(render(() => '<b>closed</b>')).toBe(
    '<fyrqo-island data-c="/_fyrqo/box.js" data-e="Box" data-p="{&quot;children&quot;:[&quot;W/\\&quot;d-113g45i\\&quot;&quot;]}"><b>closed</b></fyrqo-island>',
  )
  const box = (tag: string, children: string): string =>
    `<fyrqo-island data-c="/_fyrqo/box.js" data-e="Box" data-p="{&quot;children&quot;:&quot;{}&quot;}" data-k="${tag}"><b><!--[--><!--{-->${children}<!--}--><!--]--></b></fyrqo-island>`
  const open = (props: { children: unknown }) => `<b>${hole(props.children)}</b>`
  expect(render(open)).toBe(box('8-keeiu0', '<p>x</p>'))
  // A component among them that shows nothing here, and something on the next page.
  expect(render(open, new SSRNode(''))).toBe(box('0-ztntfp', ''))
  // Some of it is still to come: no tag tells whether they are the same.
  const late = '<fyrqo-suspense id="fq1">…</fyrqo-suspense>'
  expect(render(open, new SSRNode(late))).toBe(box('', late))
  // A label with their text: the browser cannot write that, so the island starts again when it changes.
  const labelled = render(
    (props) => `<b${ssrAttr('title', props.children)}>${esc(props.children)}</b>`,
    'Save',
  )
  expect(labelled).toContain('data-p="{&quot;children&quot;:[&quot;W/')
  expect(labelled).toContain('"><b title="Save"><!--{-->Save<!--}--></b></fyrqo-island>')
})
