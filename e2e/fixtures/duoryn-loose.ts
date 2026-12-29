/** Objects that are written in another order than their type, or stand where fewer fields are wanted. */

const page = (code: string): string => `import { type EndpointHandler, json } from 'fyrqo/server'
import { area, box, first, type Box, type Named } from '../../shapes'
export const GET: EndpointHandler = ({ url }) => {
  const n = Number(url.searchParams.get('n') ?? 3)
  ${code}
}
`
export const LOOSE_FILES = {
  'src/shapes.ts': `export interface Box { width: number; height: number; label?: string }
export interface Named extends Box { id: string; tags: string[] }
const checked = (n: number, what: string): number => {
  if (n > 90) throw new Error(what + ' is too large')
  return n
}
export const box = (n: number): Box => ({ height: checked(n, 'height'), width: checked(n * 2, 'width') })
export const area = ({ width, height }: Box): number => width * height
export const first = (all: readonly Box[]): Box | undefined => all.find(({ width }) => width > 2)
`,
  'src/routes/order/+server.ts': page(
    `const small: Box = { label: 'b' + n, height: n, width: 1 }
  const both = [small, box(n)]
  return json({ area: area(small), all: both.map(area), sum: both.reduce((sum, one) => sum + one.width, 0), first: first(both)?.width ?? null, label: small.label ?? '' })`,
  ),
  'src/routes/fewer/+server.ts': page(
    `const all: Named[] = [{ width: n, height: 2, id: 'a', tags: ['x'] }, { id: 'b', width: 1, height: n, label: 'l', tags: [] }]
  const boxes: Box[] = all
  let best: Box = box(1)
  for (const one of all) if (area(one) > area(best)) best = one
  const own = n > 2 ? all[0]! : box(n)
  return json({ count: boxes.length, best: best.width, label: best.label ?? 'none', own: own.height, tags: all.map(({ tags }) => tags.length) })`,
  ),
  'src/routes/spread/+server.ts': page(
    `const most = ({ width, cap }: { width: number; cap: number }) => Math.min(width, cap)
  const none = (of: { cap: number; label?: string }) => of.cap + (of.label ?? '')
  const named: Named = { ...box(n), id: 'a', tags: [] }
  return json({ most: most({ ...named, cap: 5 }), other: most({ cap: n, ...box(4) }), none: none({ ...{ width: n }, cap: 1 }), label: none({ ...named, cap: 2 }) })`,
  ),
  'src/groups.ts': `const part = (label: string, pct: number) => ({ label, pct, parts: ['p' + pct] })
const sum = (title: string, all: readonly { pct: number }[]) => ({ parts: all.map(({ pct }) => 'of ' + pct), pct: all.reduce((a, b) => a + b.pct, 0), label: title })
const others = [part('c', 3), part('d', 4)] as const
/** The same fields in two orders, and a list that is shorter for some. */
export const GROUPS = [sum('a', others), sum('b', [part('x', 9)]), ...others.map((one) => ({ ...one, parts: [] as const }))] as const
export const pick = (n: number) => (n > 2 ? part('one', n) : sum('two', [part('y', n)]))
`,
  'src/routes/groups/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
import { GROUPS } from '../../groups'
export const GET: EndpointHandler = () => {
  const rows = GROUPS.map(({ label, pct, parts }) => ({ label, pct, parts: parts.map((part) => part + '!') }))
  return json({ rows, sum: GROUPS.reduce((sum, item) => sum + item.pct, 0), first: GROUPS[0].label, last: GROUPS.at(-1)?.label ?? null })
}
`,
  'src/routes/picked/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
import { pick } from '../../groups'
export const GET: EndpointHandler = ({ url }) => {
  const one = pick(Number(url.searchParams.get('n') ?? 3))
  return json({ one: one.label, of: one.parts.join() })
}
`,
  'src/routes/groups/all/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
import { GROUPS } from '../../../groups'
export const GET: EndpointHandler = () => json(GROUPS)
`,
  'src/given.ts': `const part = (label: string, pct: number) => ({ label, pct })
const same = (all: readonly { pct: number }[]) => all
/** What it gives still has a field that its type says nothing of. */
export const given = (n: number) => same([part('y', n)])
export const inside = (n: number) => ({ all: given(n) })
/** Its type has the fields the other way round. */
export const turned = (of: { label: string; pct: number }): { pct: number; label: string } => of
/** Only a number of it goes on. */
export const count = (n: number) => ({ parts: same([part('y', n)]).length })
`,
  'src/routes/given/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
import { count, given, inside, turned } from '../../given'
export const GET: EndpointHandler = ({ url }) => {
  const n = Number(url.searchParams.get('n') ?? 3)
  switch (url.searchParams.get('of')) {
    case 'inside':
      return json(inside(n))
    case 'turned':
      return json(turned({ label: 'a', pct: n }))
    case 'count':
      return json(count(n))
  }
  return json(given(n))
}
`,
  'src/routes/groups/one/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
import { pick } from '../../../groups'
export const GET: EndpointHandler = ({ url }) => json(pick(Number(url.searchParams.get('n') ?? 3)))
`,
  'src/routes/fails/+server.ts': page('return json({ area: area(box(n)) })'),
  'src/routes/shows/+server.ts': page('return json(box(n))'),
  'src/routes/names/+server.ts': page('return json({ names: Object.keys(box(n)), all: [box(n)] })'),
  'src/routes/table/+server.ts': page(
    `const sizes: { b: number; a: number } = { a: n, b: 2 }
  const table: Record<string, number> = sizes
  return json(table)`,
  ),
}
export const LOOSE_PATHS = [
  '/order',
  '/order?n=1',
  '/fewer',
  '/fewer?n=1',
  '/fewer?n=40',
  '/spread',
  '/spread?n=1',
  '/fails',
  '/picked',
  '/picked?n=1',
]
/** What shows the fields: the JavaScript has them all, in their order. */
export const LOOSE_OTHERS = [
  // A constant that the program gets from the JavaScript once.
  '/groups',
  '/given',
  '/given?of=inside',
  '/given?of=turned',
  '/given?of=count',
  '/shows',
  '/names',
  '/table',
  '/groups/all',
  '/groups/one',
  '/groups/one?n=1',
  '/fails?n=50',
  '/fails?n=99',
]
