import { expect, test } from 'bun:test'
import { ISLAND_PROPS_WARN_BYTES } from '../../src/config/defaults.ts'
import { island, largeProps, renderToString, SSRNode } from '../../src/server/runtime.ts'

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
