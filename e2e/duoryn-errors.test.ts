/**
 * End-to-end: an app's own classes of errors in a server in Duoryn. Each route has the same answer as from the app on Bun
 * alone. Skipped without the compiler (`FYRQO_DUORYN`) and where Duoryn has no program for the system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type Both, bothServers, got, hasDuoryn } from './fixtures/duoryn-both.ts'

const CLASSES = `/** An error with an answer. */
export class AppError extends Error {
  constructor(readonly status: number, message: string, readonly details: string[] = []) {
    super(message)
    this.name = 'AppError'
  }
}
export class NotFound extends AppError {
  override name = 'NotFound'
  constructor(what: string, id: number) { super(404, \`No \${what} \${id}\`, ['id', String(id)]) }
}
export class Taken extends AppError {
  readonly code = 'taken'
  constructor(readonly name2: string) { super(409, name2 + ' is taken\\nby "somebody" | else') }
}
export class Plain extends Error {}
export class Below extends Plain {}
export class Coded extends Error { code = 'E1'; retry = true }
export class Place extends Error {
  readonly at: { x: number; y: number }
  constructor(x: number, y: number, message?: string) { super(message); this.at = { x, y } }
}
export class Maybe extends Error {
  constructor(message: string, readonly extra?: number, readonly row?: { id: number; tags: string[] }, readonly none: string | null = null) { super(message) }
}
export function find(id: number): string {
  if (id === 7) throw new NotFound('order', id)
  if (id === 8) throw new Taken('Ada \u{1f34e}')
  if (id === 9) throw new Plain('plain')
  if (id === 10) throw new Below('below')
  if (id === 11) throw new Coded('coded')
  if (id === 12) throw new Place(1.5, -2, 'here')
  if (id === 13) throw new Error('an error')
  if (id === 14) throw new Plain()
  if (id === 15) throw new Place(0, 1)
  return 'order ' + id
}
`

/** The body of an endpoint by its path. `n` is a number of the query. */
const ROUTES: Readonly<Record<string, string>> = {
  answer: `try { return json(find(n)) } catch (e) { if (e instanceof AppError) return json({ error: e.message, details: e.details }, { status: e.status }); throw e }`,
  first: `try { return json(find(n)) } catch (e) {
  if (e instanceof NotFound) return json('not found: ' + e.message, { status: 404 })
  if (e instanceof Taken) return json([e.code, e.name2, e.status, e.message])
  if (e instanceof Below) return json('below')
  if (e instanceof Plain) return json('plain ' + e.message)
  if (e instanceof Coded) return json([e.code, e.retry, e.message])
  if (e instanceof Place) return json([e.at.x + e.at.y, e.at, e.message])
  return json(e instanceof Error ? e.message : 'none')
}`,
  tests: `try { return json(find(n)) } catch (e) { return json([e instanceof AppError, e instanceof NotFound, e instanceof Taken, e instanceof Plain, e instanceof Below, e instanceof Coded, e instanceof Error, !(e instanceof Place)]) }`,
  names: `try { return json(find(n)) } catch (e) { return json(e instanceof Error ? e.name + ': ' + e.message : '') }`,
  again: `try { try { return json(find(n)) } catch (e) { if (!(e instanceof NotFound)) throw e; throw new AppError(410, 'gone: ' + e.message) } } catch (e) { if (e instanceof AppError) return json([e.name, e.status, e.message, e.details.length]); return json('other') }`,
  builtin: `try {
  if (n === 7) throw new RangeError('out of ' + n)
  if (n === 8) throw new TypeError('no type')
  if (n === 9) throw new SyntaxError()
  return json(find(n))
} catch (e) {
  if (e instanceof RangeError) return json(['range', e.name, e.message, e instanceof Error, e instanceof TypeError])
  if (e instanceof TypeError) return json(['type', e.name, e.message])
  return json(e instanceof Error ? [e.name, e.message, e instanceof SyntaxError] : 'none')
}`,
  outOfRange: `if (n === 7) throw new RangeError('out of ' + n); return json(n)`,
  http: `try { if (n === 7) throw error(418, 'tea'); if (n === 8) notThere(); if (n === 9) throw new HttpError(409, 'own'); return json(find(n)) } catch (e) { if (e instanceof HttpError) return json([e.status, e.message, e.name]); return json(e instanceof AppError ? 'app' : 'other') }`,
  later: `try { if (n > 6) await failsLater(n); return json(1) } catch (e) { if (e instanceof Plain) return json('later'); if (e instanceof AppError) { const { status, message } = e; return json([status, message]) } return json('other') }`,
  maybe: `try {
  if (n === 7) throw new Maybe('a', 1)
  if (n === 8) throw new Maybe('b', undefined, { id: 1, tags: ['x', '"'] }, 'text')
  if (n === 9) throw new Maybe('c', n > 9 ? n : undefined, undefined, '')
  return json(find(n))
} catch (e) { return json(e instanceof Maybe ? [String(e.extra), e.extra ?? 'no extra', e.row?.tags.join() ?? 'no row', e.none, e.message] : []) }`,
  empty: `return json({ a: n > 8 ? [] : [n], b: n > 8 ? [n] : [], c: [n > 7 ? [] : [[n]], []], d: n > 7 ? { a: 1 } : { b: [n], c: null }, e: n > 7 ? [1, 'x'] : [], f: n > 7 ? [n] : 'none', g: n > 7 ? n : { n } })`,
  sides: `interface Named { id: number; name?: string }
const named: Named = n > 9 ? { id: n } : { id: n, name: 'x' }
const rows: Named[] = [named, { id: 2 }]
return json({
  a: n > 7 ? { list: [1] } : null, b: n > 7 ? undefined : { x: [n], y: undefined }, c: n > 7 ? named : [named],
  d: n > 12 ? rows : n > 9 ? { rows } : n > 7 ? 'text' : false, e: [n > 7 ? rows : {}, n > 7 ? [] : { a: [] }],
  f: { ...(n > 7 ? { a: 1 } : { b: ['x'] }) }, g: (n > 7 ? rows : []).length, h: (n > 7 ? [1, 2] : []).map((x) => x * n),
  i: n > 7 ? new Date(n) : [n], j: n > 7 ? { a: 1, b: 2 } : { b: 2, a: 1 }, k: [n > 7 ? [1] : [1, 'x'], [n > 8 ? null : [n]]],
})`,
  top: `return json(n > 9 ? [n, 'x'] : n > 7 ? { n } : null)`,
  chosen: `try { return json(find(n)) } catch (e) { const status = e instanceof AppError ? e.status : 500; const known = e instanceof NotFound || (e instanceof Coded && e.retry); return json({ status, known }, { status: known ? status : 200 }) }`,
  handed: `try { return json(find(n)) } catch (e) { return answered(e) }`,
  told: `try { return json(find(n)) } catch (e) { return json([statusOf(e), textOf(e instanceof Error ? e : new Error('?')), e instanceof AppError ? short(e) : '-']) }`,
  kept: `const none = new NotFound('thing', n)
const plain = new Plain('kept ' + n)
if (n === 7) throw none
try { if (n === 8) throw plain; if (n === 9) throw made(n); return json([none.message, none.status, plain.message]) } catch (e) { if (e instanceof NotFound) return json(e.details); return json(textOf(e as Error)) }`,
  shown:
    `try { if (n === 9) throw new Error(''); if (n === 10) throw new HttpError(410, 'gone'); return json(find(n)) } catch (e) { return json([String(e), '<' + e + '>', ` +
    '`${e}`' +
    `]) }`,
  finally: `let steps = ''
try { try { find(n); steps += 'a' } finally { steps += 'b' } } catch (e) { steps += e instanceof Taken ? e.name2 : 'c' }
return json(steps)`,
  uncaught: `return json(find(n))`,
  logged: `try { return json(find(n)) } catch (e) { console.error('failed:', e instanceof Error ? e.message : ''); return json(1) }`,
}

const endpoint = (body: string): string => `import type { EndpointHandler } from 'fyrqo/router'
import { error, HttpError, json, notFound } from 'fyrqo/server'
import { AppError, Below, Coded, find, Maybe, NotFound, Place, Plain, Taken } from '../../errors'
function answered(e: unknown): Response {
  if (e instanceof NotFound) return json({ missing: e.details }, { status: 404 })
  if (e instanceof AppError) return new Response(e.message, { status: e.status })
  if (e instanceof Plain) return json({ plain: e.message })
  throw e
}
const statusOf = (e: unknown): number => (e instanceof AppError ? e.status : e instanceof Coded ? 1 : 500)
const textOf = (e: Error): string => e.name + '/' + e.message
const short = ({ status, details }: AppError): string => status + details.join()
const made = (n: number): AppError => new AppError(n, 'made')
const failsLater = async (n: number): Promise<void> => { const m = await Promise.resolve(n); find(m) }
const notThere = (): never => { throw notFound('nothing') }
export const GET: EndpointHandler = async (ctx) => {
  const n = Number(ctx.url.searchParams.get('n') ?? 0)
  ${body.replaceAll('\n', '\n  ')}
}
void [AppError, Below, Coded, Maybe, NotFound, Place, Plain, Taken, HttpError, error, notThere, failsLater, answered, statusOf, textOf, short, made]
`
const PAGE = `import type { RequestContext } from 'fyrqo/server'
import { AppError, find } from '../../errors'
export function loader(ctx: RequestContext): { text: string; status: number } {
  try {
    return { text: find(Number(ctx.url.searchParams.get('n'))), status: 200 }
  } catch (e) {
    if (e instanceof AppError) return { text: e.message, status: e.status }
    throw e
  }
}
export default function Page({ data }: { data: { text: string; status: number } }) {
  return <p title={String(data.status)}>{data.text}</p>
}
`
const TURNS = `import type { RequestContext } from 'fyrqo/server'
import { find, Plain } from '../../errors'
const wait = async (n: number): Promise<string> => { const m = await Promise.resolve(n); return find(m) }
export const loader = async ({ url, params: _ }: RequestContext) => {
  const n = Number(url.searchParams.get('n'))
  for (const more of [0, 1, 2]) {
    try {
      const text = await wait(n + more)
      return { text, more }
    } catch (e) {
      if (!(e instanceof Plain)) continue
      return { text: 'plain ' + e.message, more }
    }
  }
  return { text: 'none', more: -1 }
}
export default function Page({ data }: { data: { text: string; more: number } }) {
  return <p title={String(data.more)}>{data.text}</p>
}
`
const FILES = {
  'src/errors.ts': CLASSES,
  'src/routes/page/+page.tsx': PAGE,
  'src/routes/turns/+page.tsx': TURNS,
  ...Object.fromEntries(
    Object.entries(ROUTES).map(([name, body]) => [`src/routes/${name}/+server.ts`, endpoint(body)]),
  ),
}

describe.skipIf(!hasDuoryn)('own classes of errors in Duoryn', () => {
  let app: ReturnType<typeof bothServers>
  let both: Both
  const expected = new Map<string, number>()
  beforeAll(async () => {
    app = bothServers('duoryn-errors', FILES)
    both = await app.serve('errors', '')
  }, 600_000)
  afterAll(() => app?.end())

  test('all of it is compiled', () => {
    expect(both.log.split('JavaScript answers')[1]?.split('packaging')[0] ?? '').toBe('')
  })
  for (const name of [...Object.keys(ROUTES), 'page', 'turns'])
    test(`${name}: the same answers`, async () => {
      for (let n = 6; n < 16; n++) {
        const right = await got(both.alone, `/${name}?n=${n}`)
        expected.set(`${name} ${n}`, right.status)
        expect(await got(both.duo, `/${name}?n=${n}`), String(n)).toEqual(right)
      }
    })
  test('the program answers without the JavaScript', async () => {
    await both.withoutJavaScript(async () => {
      for (const name of [...Object.keys(ROUTES), 'page', 'turns'])
        for (let n = 6; n < 16; n++) {
          // The page of an error is always drawn by the JavaScript.
          if (/^(page|turns)$/.test(name) && expected.get(`${name} ${n}`) === 500) continue
          const init = { signal: AbortSignal.timeout(3000) }
          const { status } = await fetch(`${both.duo}/${name}?n=${n}`, init)
          expect(status, `${name} ${n}`).toBe(expected.get(`${name} ${n}`) ?? 0)
        }
    })
  })
})
