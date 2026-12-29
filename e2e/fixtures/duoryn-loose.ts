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
]
/** What shows the fields: the JavaScript has them all, in their order. */
export const LOOSE_OTHERS = ['/shows', '/names', '/table', '/fails?n=50', '/fails?n=99']
