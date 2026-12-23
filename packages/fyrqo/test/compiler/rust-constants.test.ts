import { expect, test } from 'bun:test'
import {
  emitModule,
  type ModuleScan,
  PortableError,
  scanModule,
} from '../../src/compiler/rust/index.ts'

const scan = (id: string, source: string): ModuleScan => scanModule(`/app/${id}`, id, source)
const emit = (source: string, others: ModuleScan[] = [], id = 'src/lib/plans.ts'): string =>
  emitModule(scan(id, source), {
    resolve: (_, spec) => others.find((m) => m.id.endsWith(spec.replace(/^\.+\//, ''))),
  })

/** What the module's top level runs, one step a line. */
const steps = (code: string): string[] =>
  (
    /pub fn load\(\) -> fyrqo::Result<\(\)> \{ MODULE\.load\(\|\| \{ (.*?) Ok\(\(\)\) \}\) \}/s.exec(
      code,
    )?.[1] ?? ''
  )
    .split('\n')
    .filter(Boolean)

const PLANS = `export const PLANS = [{ id: 'free', price: 0 }, { id: 'pro', price: -9 }]
export const place = (id: string) => PLANS.indexOf(PLANS.find((p) => p.id === id))
`

test('a constant that is written out is one value, made when it is first read', () => {
  const code = emit(PLANS)
  expect(code).toContain('pub static K_PLANS: fyrqo::js::Constant = fyrqo::js::Constant::new();')
  expect(code).toMatch(
    /pub fn k_PLANS\(\) -> fyrqo::Result<&'static fyrqo::Value> \{ Ok\(K_PLANS\.data\(\|\| fyrqo::Value::array\(/,
  )
  expect(steps(code)).toEqual([])
  // An array for sure: read without a check, and borrowed, not copied, by the loop.
  expect(code).not.toContain('.on(')
  expect(code).toMatch(/let __arr\d+ = super::m_src_lib_plans::k_PLANS\(\)\?;/)
})

test('a number needs no place to live', () => {
  const code = emit('const LIMIT = 3\nexport const over = (n: number) => n > LIMIT')
  expect(code).toContain(
    'pub fn k_LIMIT() -> fyrqo::Result<fyrqo::Value> { Ok(fyrqo::Value::Number(3.0)) }',
  )
  expect(code).not.toContain('K_LIMIT')
})

test('what has to be worked out is made once, in order, when the module is first used', () => {
  const code = emit(`const STARTED = Date.now()
const NAMES = ['b', 'a'].map((n) => n.toUpperCase())
let last = STARTED + 1
export const since = () => Date.now() - STARTED + last
export const first = () => NAMES[0]
`)
  const [started, names, last, ...more] = steps(code)
  expect(started).toStartWith('K_STARTED.set(')
  expect(names).toStartWith('K_NAMES.set(')
  expect(last).toStartWith('S_last.start(')
  expect(last).toContain('super::m_src_lib_plans::k_STARTED()?')
  expect(more).toEqual([])
  expect(code).toContain(
    'pub fn k_STARTED() -> fyrqo::Result<&\'static fyrqo::Value> { load()?; K_STARTED.read("STARTED") }',
  )
  expect(code).toContain(
    "pub fn s_last() -> fyrqo::Result<&'static fyrqo::js::State> { load()?; Ok(&S_last) }",
  )
  expect(code).toContain('super::m_src_lib_plans::s_last()?.get(')
})

test('a module loads those it imports first', () => {
  const rates = scan('src/lib/rates', 'export const RATES = [1, 2].map((n) => n * 2)')
  const names = scan('src/lib/names', "export const NAMES = ['a']")
  const source = `import type { Rate } from './types'
import { RATES } from './rates'
import { NAMES } from './names'
const TOTAL = RATES.reduce((a, b) => a + b, 0)
export const total = (): Rate => TOTAL + NAMES.length
`
  const [first, second, third, ...more] = steps(emit(source, [rates, names]))
  expect(first).toBe('super::m_src_lib_rates::load()?;')
  expect(second).toBe('super::m_src_lib_names::load()?;')
  expect(third).toStartWith('K_TOTAL.set(')
  expect(more).toEqual([])
  // Nothing to run, so nothing to ask.
  expect(emitModule(names, { resolve: () => undefined })).toContain(
    '#[inline(always)] pub fn load() -> fyrqo::Result<()> { Ok(()) }',
  )
})

test('what the app starts with loads its module', () => {
  const page = emit(
    `const AT = Date.now()
export const loader = () => ({ at: AT })
export const head = () => ({ title: 'x' })
function Row() { return <li>{AT}</li> }
export default function Page() { return <Row /> }
`,
    [],
    'src/routes/+page.tsx',
  )
  expect(page).toMatch(/fn f_loader\([^{]*\{ load\(\)\?;/)
  expect(page).toMatch(/fn f_head\([^{]*\{ load\(\)\?;/)
  expect(page).toMatch(/fn c_Page\([^{]*\{ load\(\)\?;/)
  // The page has run by the time it renders one of its own components.
  expect(page).not.toMatch(/fn c_Row\([^{]*\{ load\(\)\?;/)
  const endpoint = emit(
    "import { json } from 'fyrqo/server'\nconst AT = Date.now()\nexport const GET = () => json(AT)",
    [],
    'src/routes/api/+server.ts',
  )
  expect(endpoint).toMatch(/fn f_GET\([^{]*\{ load\(\)\?;/)
})

test("a plain value of a store's setup is made with the store", () => {
  const store = scan(
    'src/stores/cart.ts',
    `import { signal } from 'fyrqo'
import { defineStore } from 'fyrqo/store'
export const cartStore = defineStore('cart', () => {
  const opened = Date.now()
  const items = signal([opened])
  const age = () => { items.value = [Date.now() - opened] }
  return { opened, items, age }
})
`,
  )
  const code = emitModule(store, { resolve: () => undefined })
  // One slot after the other: a later one may read it. \`$reset\` and the page's copy know the signals only.
  expect(code).toMatch(/let __slot0: fyrqo::Value = .*let __slot1: fyrqo::Value = .*__slot0/)
  expect(code).toContain('fields: &[("items", 1usize)]')
  expect(code).toContain('__s.get(0)')
  const page = `import { useStore } from 'fyrqo/store'
import { cartStore } from '../stores/cart.ts'
export default function Page() {
  const cart = useStore(cartStore)
  return <p>{cart.opened}</p>
}
`
  expect(emit(page, [store], 'src/routes/+page.tsx')).toMatch(/v_cart\.get\(0\)/)
})

test('a constant in the language of the page is one value for each language', () => {
  const code = emit(`import { t as __fq_t } from 'fyrqo/i18n'
export const LABELS = [__fq_t(0, 'Home')]
`)
  expect(code).toContain('pub static K_LABELS: fyrqo::js::Localized = fyrqo::js::Localized::new();')
  expect(code).toContain('pub fn k_LABELS(r: &fyrqo::Render) -> fyrqo::Result<fyrqo::Value>')
})

test('code at the top level still has to be portable', () => {
  expect(() => emit('export const PRICES = new Map([[1, 2]])')).toThrow(PortableError)
})
