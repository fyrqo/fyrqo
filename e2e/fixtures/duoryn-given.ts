/**
 * Endpoints and a page that give records, enums, lists and values that may be missing to functions of the app's `.duo`
 * files, for `e2e/duoryn-given.test.ts`.
 */

export const GIVEN_FILES: Record<string, string> = {
  'src/lib/cart.duo': `enum State { Open, Paid, Sent }

/// A line of an order. One without a \`count\` is one piece.
record Line { product: Text, count: Int = 1, price: Float, note: Option<Text> = None }

record Buyer { name: Text, mail: Option<Text> }

record Order { id: Text, lines: List<Line>, state: State, buyer: Option<Buyer>, tags: List<Text> as "labels" }

record Total { net: Float, pieces: Int, state: State, first: Option<Line>, order: Order }

private fn pieces(lines: List<Line>) -> Int { return lines.map(line => line.count).sum() }

/// Adds up an order, and marks it as paid.
fn totalOf(order: Order, rate: Option<Float>) -> Result<Total> {
    if order.lines.len == 0 { return Err("An order without lines") }
    let net = order.lines.map(line => line.price * toFloat(line.count)).sum()
    var paid = order
    paid.state = State.Paid
    return Ok(Total { net: net * rate.getOr(1.0), pieces: pieces(order.lines), state: order.state, first: order.lines.find(line => line.note.isSome()), order: paid })
}

fn next(state: State) -> State { return match state { State.Open { State.Paid } State.Paid { State.Sent } State.Sent { State.Open } } }

fn lineOf(product: Text, price: Float) -> Option<Line> { return if price < 0.0 { None } else { Some(Line { product: product, price: price }) } }

fn many(count: Int) -> List<List<Line>> {
    var lines = emptyList<Line>()
    for i in 0..count { lines.push(Line { product: intText(i), price: 0.5, count: i }) }
    return [lines]
}

fn checked(count: Int, price: Float) { assert(count >= 0 && price >= 0.0, "no less than nothing") }

fn largest() -> Int { return 9007199254740993 }

fn floor(values: List<Float>) -> Float {
    var most = 0.0
    for value in values { if value > most { most = value } }
    return most
}
`,
  'src/lib/orders.ts': `import { totalOf } from 'duo:lib/cart'
import { error } from 'fyrqo/server'
export interface Wanted { product: string; count?: number; price: number; note?: string | null }
export async function bill(id: string, lines: Wanted[], mail: string | null, rate: number | null) {
  if (lines.length > 3) throw error(400, 'Too many')
  return totalOf({ id, lines, state: 'Open', buyer: mail === '-' ? null : { name: 'Ada', mail }, labels: ['a', 'é'] }, rate)
}\n`,
  'src/routes/api/bill/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
import { bill, type Wanted } from '../../../lib/orders.ts'
export const GET: EndpointHandler = async ({ url }) => {
  const count = url.searchParams.get('count')
  const lines = url.searchParams.getAll('p').map((product): Wanted => count === null ? { product, price: 2.5, note: product === 'tea' ? 'hot' : null } : { product, count: Number(count), price: 2.5 })
  const rate = url.searchParams.get('rate')
  return json(await bill('o-1', lines, url.searchParams.get('mail'), rate === null ? null : Number(rate)))
}\n`,
  'src/routes/api/caught/+server.ts': `import { totalOf } from 'duo:lib/cart'
import { type EndpointHandler, json } from 'fyrqo/server'
export const GET: EndpointHandler = async () => {
  try {
    return json(await totalOf({ id: '', lines: [], state: 'Sent', buyer: null, labels: [] }, null))
  } catch (e) {
    return json({ why: e instanceof Error ? e.message : '' })
  }
}\n`,
  'src/routes/api/next/[state]/+server.ts': `import { next } from 'duo:lib/cart'
import { type EndpointHandler, error, json } from 'fyrqo/server'
export const GET: EndpointHandler = async ({ params: { state = '' } }) => {
  if (state !== 'Open' && state !== 'Paid' && state !== 'Sent') throw error(404)
  const then = await next(state)
  return json({ then, sent: then === 'Sent' })
}\n`,
  'src/routes/api/line/+server.ts': `import { lineOf } from 'duo:lib/cart'
import { type EndpointHandler, json } from 'fyrqo/server'
export const GET: EndpointHandler = async ({ url }) => {
  const line = await lineOf('tea', Number(url.searchParams.get('price')))
  if (!line) return json({ line, note: 'none' })
  return json({ line, note: line.note ?? 'none', all: { ...line, more: 1 } })
}\n`,
  'src/routes/api/many/+server.ts': `import { floor, largest, many } from 'duo:lib/cart'
import { type EndpointHandler, json } from 'fyrqo/server'
export const GET: EndpointHandler = async ({ url }) => {
  const count = Number(url.searchParams.get('n'))
  if (count === 0) return json(await largest())
  const [lines = []] = await many(count)
  return json({ lines, last: lines.at(-1)?.product, most: await floor(lines.map((line) => line.price * line.count)) })
}\n`,
  'src/routes/api/checked/+server.ts': `import { checked } from 'duo:lib/cart'
import { type EndpointHandler, json } from 'fyrqo/server'
export const GET: EndpointHandler = async ({ url }) => {
  await checked(Number(url.searchParams.get('n')), Number(url.searchParams.get('price')))
  return json('fine')
}\n`,
  'src/lib/kinds.duo': `record Size { wide: Int, high: Int }

fn area(size: Size) -> Int { return size.wide * size.high }
`,
  // Types that the program has no form for: the JavaScript calls these.
  'src/lib/others.duo': `use kinds

enum Shape { Dot, Box(size: Int) }

record Preset { left: Option<Int> = Some(3), right: Int = 4 }

fn areaOf(size: kinds.Size) -> Int { return kinds.area(size) }

fn sizeOf(shape: Shape) -> Int { return match shape { Shape.Dot { 0 } Shape.Box(size) { size } } }

fn lengths(words: Map<Text, Int>) -> Int { return words.values().sum() }

fn leftOf(preset: Preset) -> Int { return preset.left.getOr(0) + preset.right }
`,
  'src/routes/stays/area/+server.ts': `import { areaOf } from 'duo:lib/others'
import { type EndpointHandler, json } from 'fyrqo/server'
export const GET: EndpointHandler = async () => json(await areaOf({ wide: 2, high: 3 }))\n`,
  'src/routes/stays/shape/+server.ts': `import { sizeOf } from 'duo:lib/others'
import { type EndpointHandler, json } from 'fyrqo/server'
export const GET: EndpointHandler = async () => json(await sizeOf({ type: 'Box', size: 4 }))\n`,
  'src/routes/stays/words/+server.ts': `import { lengths } from 'duo:lib/others'
import { type EndpointHandler, json } from 'fyrqo/server'
export const GET: EndpointHandler = async () => json(await lengths({ a: 1, b: 2 }))\n`,
  'src/routes/stays/preset/+server.ts': `import { leftOf } from 'duo:lib/others'
import { type EndpointHandler, json } from 'fyrqo/server'
export const GET: EndpointHandler = async () => json(await leftOf({}))\n`,
  'src/routes/later/+page.tsx': `import type { PageProps } from 'fyrqo'
import type { RequestContext } from 'fyrqo/server'
import { bill } from '../../lib/orders.ts'
export const loader = async ({ url }: RequestContext<'/later'>) => {
  const mail = url.searchParams.get('mail')
  if (mail === null) return bill('o-3', [{ product: 'tea', price: 2 }], null, 2)
  return bill('o-4', [{ product: 'cup', price: 1 }], mail, null)
}
export default ({ data }: PageProps<'/later'>) => <p>{data.order.id} {data.net} {data.order.labels.join()}</p>\n`,
  'src/routes/bill/+page.tsx': `import type { PageProps } from 'fyrqo'
import type { RequestContext } from 'fyrqo/server'
import { bill } from '../../lib/orders.ts'
export const loader = async ({ url }: RequestContext<'/bill'>) =>
  bill('o-2', [{ product: 'tea', count: 2, price: 1.25 }, { product: '<b>', price: 3, note: 'n&m' }], url.searchParams.get('mail'), null)
export default function Bill({ data }: PageProps<'/bill'>) {
  return (
    <section>
      <h1>{data.net} for {data.pieces}</h1>
      <p class={data.state}>{data.first?.note ?? 'no note'}</p>
      <ul>{data.order.lines.map((line) => <li>{line.count} × {line.product}</li>)}</ul>
      <p>{data.order.buyer?.mail ?? 'nobody'} {data.order.state}</p>
    </section>
  )
}\n`,
}

export const GIVEN_PATHS = [
  '/api/bill?p=tea&p=cup',
  '/api/bill?p=cup&count=3&rate=1.5&mail=a%40b.c',
  '/api/bill?p=cup&mail=-',
  '/api/bill?p=cup&count=0',
  '/api/bill?p=a&p=b&p=c&p=d',
  '/api/caught',
  '/api/next/Open',
  '/api/next/Paid',
  '/api/next/Sent',
  '/api/next/open',
  '/api/line?price=2',
  '/api/line?price=-2',
  '/api/line?price=-0',
  '/api/many?n=1',
  '/api/many?n=40',
  '/api/checked?n=1&price=0.5',
  '/bill',
  '/bill?mail=%3Ca%3E',
  '/later',
  '/later?mail=x',
]

/** What the JavaScript answers. */
export const GIVEN_STAYS = ['/stays/area', '/stays/preset', '/stays/shape', '/stays/words']

/** Wrong for the function: a number that is not whole or none at all, no lines, and one too large on its way back. */
export const GIVEN_ERRORS = [
  '/api/bill',
  '/api/bill?p=cup&count=1.5',
  '/api/bill?p=cup&count=x',
  '/api/bill?p=cup&rate=x',
  '/api/many?n=0',
  '/api/many?n=1e300',
  '/api/checked?n=1&price=Infinity',
]
