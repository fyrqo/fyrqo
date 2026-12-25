/** What the Rust build says of ordinary code it can't translate: the place, and something to write instead that works. */
import { expect, test } from 'bun:test'
import { emitModule, PortableError, scanModule } from '../../src/compiler/rust/index.ts'

const ID = 'src/routes/api/x/+server.ts'

/** A handler with `body`, below the declarations `top`. */
const app = (body: string, top = ''): string => `import { json } from 'fyrqo/server'
import { number } from 'fyrqo/fmt'
${top}
export const GET = async ({ url }) => { const xs = [1, 2], o = { a: 1, b: 2 }, n = 3; ${body} }`

const emit = (source: string): string =>
  emitModule(scanModule(`/app/${ID}`, ID, source), {
    resolve: (_, from) => {
      const id = `src/${from.replace(/^[./]+/, '')}.ts`
      return scanModule(`/app/${id}`, id, 'export enum Level { Low, High }\nexport const low = 0')
    },
  })

function refused(source: string): PortableError {
  try {
    emit(source)
  } catch (e) {
    if (e instanceof PortableError) return e
    throw e
  }
  throw new Error(`It was compiled: ${source}`)
}

/** A sentence of the message, the code it is about, what to write instead, and declarations either one needs. */
const CASES: [message: string, code: string, instead: string, top?: string, topInstead?: string][] =
  [
    [
      '`Array.from()` is not portable',
      'return json(Array.from({ length: n }, (_, i) => i))',
      "return json([...'.'.repeat(n)].map((_, i) => i))",
    ],
    [
      '`Array()` is not portable: ',
      'return json(Array(n))',
      "return json([...'.'.repeat(n)].map(() => 0))",
    ],
    [
      '`new Intl.NumberFormat()` is not portable',
      "return json(new Intl.NumberFormat('en').format(n))",
      'return json(number(n))',
    ],
    ['`.toLocaleString()`', 'return json(n.toLocaleString())', 'return json(number(n))'],
    ['`new Map()`', 'const m = new Map(); return json(m)', "const m = {}; return json(m['a'])"],
    ['`new Set()`', 'const s = new Set(xs); return json(s)', 'return json(xs.includes(1))'],
    ['`Object.assign()`', 'return json(Object.assign({}, o))', 'return json({ ...o, c: 3 })'],
    [
      '`Object.freeze()`',
      'return json(FIXED)',
      'return json(FIXED)',
      'const FIXED = Object.freeze([1])',
      'const FIXED = [1] as const',
    ],
    [
      '`Object.fromEntries()`',
      'return json(Object.fromEntries(Object.entries(o)))',
      'return json(Object.entries(o).reduce((o, [key, value]) => ({ ...o, [key]: value }), {}))',
    ],
    [
      '`Object.hasOwn()`',
      "return json(Object.hasOwn(o, 'a'))",
      "return json(Object.keys(o).includes('a'))",
    ],
    ['The `in` operator', "return json('a' in o)", 'return json(o.a !== undefined)'],
    [
      'The `instanceof` operator',
      'try { return json(o) } catch (e) { return json(e instanceof Error ? e.message : 0) }',
      'try { return json(o) } catch (e) { return json((e as Error).message) }',
    ],
    ['`structuredClone()` is not portable: ', 'return json(structuredClone(o))', 'return json(o)'],
    ['`delete`', 'delete o.a; return json(o)', 'const { a, ...rest } = o; return json(rest)'],
    [
      '`for (;;)`',
      'let sum = 0; for (let i = 0; i < n; i++) sum += i; return json(sum)',
      "let sum = 0; for (const i of [...'.'.repeat(n)].map((_, i) => i)) sum += i; return json(sum)",
    ],
    [
      '`for … in`',
      'for (const key in o) return json(key)',
      'for (const key of Object.keys(o)) return json(key)',
    ],
    [
      '`while`',
      'let i = 0; while (i < n) i++; return json(i)',
      'return json(up(0, n))',
      'const up = (i: number, n: number): number => (i < n ? up(i + 1, n) : i)',
    ],
    [
      '`continue`',
      'let sum = 0; for (const x of xs) { if (x === 1) continue; sum += x } return json(sum)',
      'let sum = 0; for (const x of xs.filter((x) => x !== 1)) sum += x; return json(sum)',
    ],
    [
      '`break`',
      'let found; for (const x of xs) { found = x; break } return json(found)',
      'return json(xs.find((x) => x > 0))',
    ],
    [
      'needs an inline arrow function: `xs.filter((x) => …)`',
      'return json(xs.filter(isBig))',
      'return json(xs.filter((x) => isBig(x)))',
      'const isBig = (x: number) => x > 1',
    ],
    [
      'A rest parameter',
      'return json(0)',
      'return json(count(xs))',
      'const count = (...xs: number[]) => xs.length',
      'const count = (xs: number[]) => xs.length',
    ],
    [
      'Spread arguments',
      'return json(add(...xs))',
      'return json(add(xs[0], xs[1]))',
      'const add = (a: number, b: number) => a + b',
    ],
    [
      'Declare another one by its own name',
      'return json(api.all())',
      'return json(all())',
      'const api = { all: () => [1] }',
      'const all = () => [1]',
    ],
    ['Declare the function by its own name', 'return json({ a() { return 1 } })', 'return json(o)'],
    ['give the function a name', 'return json((() => 1)())', 'const f = () => 1; return json(1)'],
    [
      'What a constant of the module would wait for',
      'return json(RATES)',
      'return json(await rates())',
      'const RATES = await Promise.resolve([1])',
      'const rates = async () => [1]',
    ],
    [
      'Enums are not portable',
      'return json(Size.Low)',
      'return json(Size.Low)',
      'enum Size { Low, High }',
      'const Size = { Low: 0, High: 1 } as const',
    ],
    [
      'Enums are not portable',
      'return json(Level.Low)',
      'return json(low)',
      "import { Level } from '../level'",
      "import { low } from '../level'",
    ],
    [
      "`import { … } from '../level'`",
      'return json(level.low)',
      'return json(low)',
      "import * as level from '../level'",
      "import { low } from '../level'",
    ],
    [
      "`import { … } from 'fyrqo/fmt'`",
      'return json(fmt.number(n))',
      'return json(number(n))',
      "import * as fmt from 'fyrqo/fmt'",
      '',
    ],
    [
      '`createClient` of "fyrqo/client" is not portable: call the address itself',
      "return json(await createClient({ baseUrl: 'https://a.test' }).users.get())",
      "const res = await fetch('https://a.test/users'); return json(await res.json())",
      "import { createClient } from 'fyrqo/client'",
      '',
    ],
    [
      '`.slice(0, 4)` is the year in UTC',
      'return json(new Date().getFullYear())',
      'return json(new Date().toISOString().slice(0, 4))',
    ],
    [
      'declare each name',
      'return json(limit)',
      'return json(limit)',
      'const { limit } = { limit: 1 }',
      'const CONFIG = { limit: 1 }\nconst limit = CONFIG.limit',
    ],
  ]

test('what the Rust build lacks is named in the words of the app, with what to write instead', () => {
  for (const [message, code, instead, top = '', topInstead = top] of CASES) {
    const error = refused(app(code, top))
    expect(error.message).toContain(message)
    expect(error.line).toBeGreaterThan(2)
    expect(emit(app(instead, topInstead))).toContain('pub mod ')
  }
})

test('an enum and a whole module may be there for the types and the browser', () => {
  const top =
    "import { Level } from '../level'\nimport * as level from '../level'\nenum Size { Low }"
  expect(emit(app('return json(1)', `${top}\nexport { Size }`))).toContain('pub mod ')
})

test('a custom element is named in the options, not imported', () => {
  const error = refused('class Price extends HTMLElement {}\nexport const a = 1')
  expect(error.message).toContain('`elements` (fyrqo.config.ts)')
})
