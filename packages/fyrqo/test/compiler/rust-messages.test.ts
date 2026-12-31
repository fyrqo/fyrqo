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
      return scanModule(
        `/app/${id}`,
        id,
        'export enum Level { Low = "low".length, High }\nexport const low = 0',
      )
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
    [
      '`m` is a `Map`',
      'const m = new Map(); return json(m)',
      'const m = new Map(); return json([...m])',
    ],
    [
      '`s` is a `Set`',
      'const s = new Set(xs); return json(s)',
      'const s = new Set(xs); return json([...s])',
    ],
    ['`Object.assign()`', 'return json(Object.assign(o, { c: 3 }))', 'return json({ ...o, c: 3 })'],
    [
      'The `instanceof` operator',
      'try { return json(o) } catch (e) { return json(e instanceof Response ? 0 : 1) }',
      'try { return json(o) } catch (e) { return json(e instanceof Error ? e.message : 0) }',
    ],
    [
      '`delete`',
      'const p = o; delete p.a; return json(o)',
      'const { a, ...rest } = o; return json(rest)',
    ],
    [
      'A `for…of` loop needs a variable of its own',
      'let last = 0; for (last of xs) {} return json(last)',
      'let last = 0; for (const x of xs) last = x; return json(last)',
    ],
    [
      'A `for…of` loop needs a variable of its own',
      'var last = 0; for (var last of xs) {} return json(last)',
      'for (var x of xs) if (x > 1) return json(x); return json(0)',
    ],
    [
      'needs a function that is written there or has a name of its own',
      'return json(xs.filter(o.isBig))',
      'return json(xs.filter(isBig))',
      'const isBig = (x: number) => x > 1',
    ],
    [
      'A rest parameter',
      'return json(xs.map((...all) => all.length))',
      'return json(count(...xs, 1))',
      '',
      'const count = (...xs: number[]) => xs.length',
    ],
    [
      'Spread arguments',
      'return json(add(...xs))',
      'return json(add(xs[0], xs[1]))',
      'const add = (a: number, b: number) => a + b',
    ],
    [
      '`api` holds functions',
      'return json(Object.values(api))',
      'return json(api.all())',
      'const api = { all: () => [1] }',
      'const api = { all: () => [1] }',
    ],
    ['Declare the function by its own name', 'return json({ a() { return 1 } })', 'return json(o)'],
    [
      'give the function a name',
      'return json(((a) => a)(1))',
      'const f = (a) => a; return json(f(1))',
    ],
    [
      'What a constant of the module would wait for',
      'return json(RATES)',
      'return json(await rates())',
      'const RATES = await Promise.resolve([1])',
      'const rates = async () => [1]',
    ],
    [
      'An enum is portable when',
      'return json(Size.Low)',
      'return json(Size.Low)',
      'enum Size { Low = "low".length, High }',
      'enum Size { Low = 3, High }',
    ],
    [
      'An enum is portable when',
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
      'use `.getUTCFullYear()`',
      'return json(new Date().getFullYear())',
      'return json(new Date().getUTCFullYear())',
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
    "import { Level } from '../level'\nimport * as level from '../level'\nenum Size { Low = 'low'.length }"
  expect(emit(app('return json(1)', `${top}\nexport { Size }`))).toContain('pub mod ')
})

test('a custom element is named in the options, not imported', () => {
  const error = refused('class Price extends HTMLElement {}\nexport const a = 1')
  expect(error.message).toContain('`elements` (fyrqo.config.ts)')
})
