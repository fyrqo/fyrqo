import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROUTE_HEADER, TIMING_HEADER } from '../../src/config/defaults.ts'
import { phasesOf, Timing, withTotal } from '../../src/config/timing.ts'
import type { LayoutModule } from '../../src/router/index.ts'
import { createHandler } from '../../src/server/handler.ts'
import { error } from '../../src/server/index.ts'

/** The cases both runtimes answer with the same phase names (`crates/fyrqo/tests/timing.rs` reads them too). */
const fixture: {
  cases: { path: string; accept: string; route: string | null; status: number; names: string[] }[]
} = JSON.parse(
  readFileSync(
    join(import.meta.dir, '../../../../crates/fyrqo/tests/fixtures/server-timing.json'),
    'utf8',
  ),
)

/** The app of the fixture, as `crates/fyrqo/tests/timing.rs` builds it. */
function app(dev: boolean) {
  const layout: LayoutModule = { default: ({ children }) => children, loader: () => 'site' }
  return createHandler({
    manifest: { islands: {}, loader: '' },
    options: { dev },
    routes: [
      {
        id: '/blog/[slug]',
        pattern: '/blog/[slug]',
        layouts: [layout],
        page: {
          default: () => 'post' as never,
          guard: () => true,
          before: [() => undefined],
          loader: () => 'post',
        },
      },
      { id: '/about', pattern: '/about', layouts: [], page: { default: () => 'about' as never } },
      {
        id: '/private',
        pattern: '/private',
        layouts: [],
        page: { default: () => 'no' as never, guard: () => false },
      },
      {
        id: '/members',
        pattern: '/members',
        layouts: [],
        // Not `async`: it throws before it returns a promise.
        page: {
          default: () => 'no' as never,
          loader: (): never => {
            throw error(403, 'Members only')
          },
        },
      },
      {
        id: '/api/items',
        pattern: '/api/items',
        layouts: [],
        endpoint: { GET: () => Response.json([1, 2]) },
      },
    ],
  })
}

const names = (value: string | null): string[] =>
  (value ?? '')
    .split(',')
    .map((e) => e.split(';')[0]?.trim() ?? '')
    .filter(Boolean)
const asked = { observe: { route: true, timing: true } }

describe('Server-Timing phases (RFC 0029), the same on both runtimes', () => {
  const served = app(false)
  const dev = app(true)
  for (const c of fixture.cases) {
    const request = () =>
      new Request(`http://site.test${c.path}`, { headers: { accept: c.accept } })

    test(`${c.path}: the phases and the route, for a server that asks`, async () => {
      const r = await served(request(), asked)
      expect(r.status).toBe(c.status)
      expect(names(r.headers.get(TIMING_HEADER))).toEqual(c.names)
      expect(r.headers.get(ROUTE_HEADER)).toBe(c.route)
      expect(r.headers.get('server-timing')).toBeNull()
      if (c.names.includes('load'))
        expect(r.headers.get(TIMING_HEADER)).toContain(`load;desc="${c.route}";dur=`)
    })

    test(`${c.path}: in dev, Server-Timing itself, with the total; nothing for a server`, async () => {
      const r = await dev(request())
      expect(names(r.headers.get('server-timing'))).toEqual([...c.names, 'total'])
      expect(r.headers.get(TIMING_HEADER)).toBeNull()
      expect(r.headers.get(ROUTE_HEADER)).toBeNull()
    })
  }

  test('nothing is measured or told unless asked', async () => {
    const r = await served(
      new Request('http://site.test/blog/hello', { headers: { accept: 'text/html' } }),
    )
    expect(r.headers.get(TIMING_HEADER)).toBeNull()
    expect(r.headers.get(ROUTE_HEADER)).toBeNull()
    expect(r.headers.get('server-timing')).toBeNull()
    // The route alone, when that is all the server wants.
    const routed = await served(new Request('http://site.test/about'), {
      observe: { route: true, timing: false },
    })
    expect(routed.headers.get(ROUTE_HEADER)).toBe('/about')
    expect(routed.headers.get(TIMING_HEADER)).toBeNull()
  })

  test('entries, totals and their parsing, as crates/fyrqo/src/timing.rs writes them', () => {
    let clock = 0
    const t = new Timing(() => clock)
    clock = 1
    t.add('render', 0)
    clock = 2.04
    t.add('render', 1)
    clock = 1
    t.add('load', 0)
    clock = 0.25
    t.add('load', 0)
    expect(t.entries('/blog/[slug]')).toBe('load;desc="/blog/[slug]";dur=1.3, render;dur=2')
    expect(withTotal('', 3)).toBe('total;dur=3')
    const sent = withTotal(t.entries('/a,"b";c'), 9.96)
    expect(phasesOf(`app;dur=1, ${sent}`)).toEqual({ load: 1.3, render: 2 })
  })
})
