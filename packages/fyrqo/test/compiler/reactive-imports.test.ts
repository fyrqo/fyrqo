import { describe, expect, test } from 'bun:test'
import { dirname, join } from 'node:path'
import { moduleOutline, reactiveImports } from '../../src/compiler/reactive-imports.ts'
import { scanModule } from '../../src/compiler/rust/index.ts'
import { compile } from '../../src/compiler/transform.ts'

/** The lookup a build makes, over modules in memory. */
function lookup(modules: Record<string, string>) {
  const files = new Map(Object.entries(modules))
  return reactiveImports({
    resolve: (source, importer) =>
      ['', '.ts', '.tsx', '/index.ts']
        .map((end) => join(dirname(importer), source) + end)
        .find((file) => files.has(file)),
    read: (file) => moduleOutline(file, files.get(file) ?? ''),
  })
}

const STORE = `import { signal } from 'fyrqo'
import { defineStore, useStore } from 'fyrqo/store'
export const cartStore = defineStore('cart', () => ({ items: signal([]) }))
export const useCart = () => useStore(cartStore)
export const useCurrency = () => 'EUR'
`

/** Whether `useCart`, imported by a component from `./cart`, uses reactive state. */
const uses = (modules: Record<string, string>, name = 'useCart') =>
  lookup(Object.fromEntries(Object.entries(modules).map(([file, code]) => [`/app/${file}`, code])))(
    '/app/Cart.tsx',
    './cart',
    name,
  )

describe('an imported hook that reaches reactive state', () => {
  const chains: Record<string, Record<string, string>> = {
    'in its own body': { 'cart.ts': STORE },
    'through functions of any name, over modules': {
      'cart.ts':
        "import { open } from './open'\nexport function useCart() { return prepare() }\nconst prepare = () => open('cart')",
      'open.ts': "import * as state from './state'\nexport const open = (id) => state.create(id)",
      'state.ts':
        "import { signal as cell } from 'fyrqo'\nexport function create(id) { return cell(id) }",
    },
    're-exported by name': {
      'cart.ts': "export { load as useCart } from './store'",
      'store.ts': `${STORE}export { useCart as load }`,
    },
    're-exported with a star, past a module without it': {
      'cart.ts': "export * from './empty'\nexport * from './store'",
      'empty.ts': "export * from './cart'\nexport const other = 1",
      'store.ts': STORE,
    },
    'from a folder': { 'cart/index.ts': "export * from '../store'", 'store.ts': STORE },
    'imported, then exported': {
      'cart.ts': "import useShared from './shared'\nexport { useShared as useCart }",
      'shared.ts': "import { signal } from 'fyrqo'\nexport default () => signal(0)",
    },
    'as state of its module': {
      'cart.ts':
        "import { computed, signal } from 'fyrqo'\nconst items = signal([])\nconst total = computed(() => items.value.length)\nexport const useCart = () => ({ total })",
    },
    'made by another function': {
      'cart.ts': "import { hook } from './hook'\nexport const { useCart } = hook('cart')",
      'hook.ts':
        "import { resource } from 'fyrqo/store'\nexport const hook = (id) => ({ useCart: () => resource(id) })",
    },
    'in a class': {
      'cart.ts':
        "import * as fyrqo from 'fyrqo'\nclass Cart { items = fyrqo.signal([]) }\nexport const useCart = () => new Cart()",
    },
    'in the constructor of a class': {
      'cart.ts':
        "import { signal } from 'fyrqo'\nclass Cart { constructor(private items = signal([])) {} }\nexport const useCart = () => new Cart()",
    },
    'in a namespace another module exports': {
      'cart.ts': "import { stores } from './all'\nexport const useCart = () => stores.useCart()",
      'all.ts': "export * as stores from './store'",
      'store.ts': STORE,
    },
    'as one of fyrqo, renamed': { 'cart.ts': "export { useStore as useCart } from 'fyrqo/store'" },
    'as a preference': {
      'cart.ts':
        "import { preference } from 'fyrqo/store'\nconst density = preference('density', { values: ['a', 'b'], default: 'a' })\nexport const useCart = () => density",
    },
    'as the navigation': {
      'cart.ts':
        "import { navigation } from 'fyrqo/navigation'\nexport const useCart = () => navigation.state",
    },
    'as a signal it constructs': {
      'cart.ts': "import { Signal } from 'fyrqo'\nexport const useCart = () => new Signal(0)",
    },
    'in a loop of modules': {
      'cart.ts':
        "import { step } from './step'\nexport const useCart = () => step()\nexport const start = () => useCart()",
      'step.ts':
        "import { effect } from 'fyrqo'\nimport { start } from './cart'\nexport const step = () => (start.length ? start() : effect(() => {}))",
    },
    'in a component it calls': {
      'cart.ts':
        "import { signal } from 'fyrqo'\nconst Cart = () => signal(0)\nexport const useCart = () => Cart()",
    },
    'behind TypeScript syntax': {
      'cart.ts':
        "import { signal } from 'fyrqo'\nexport function useCart(id: string): unknown\nexport function useCart(id: unknown): unknown { return (signal<unknown>(id) as { value: unknown })! }",
    },
  }
  for (const [what, modules] of Object.entries(chains))
    test(what, () => expect(uses(modules)).toBe(true))

  test('as a default export: a function, an expression, a name', () => {
    for (const code of [
      "import { signal } from 'fyrqo'\nexport default function useCart() { return signal(0) }",
      "import { signal } from 'fyrqo'\nexport default () => signal(0)",
      `${STORE}export default useCart`,
      `${STORE}export { useCart as default }`,
    ])
      expect(uses({ 'cart.ts': code }, 'default')).toBe(true)
  })
})

/** Modules that hold state next to plain texts, one inside the other. `cart.ts` has both. */
const STATE = {
  'all.ts': "export * as state from './state'",
  'state.ts': `import { computed, signal } from 'fyrqo'
export const items = signal([])
export const total = computed(() => items.value.length)
export const texts = { title: 'Cart' }`,
}
const over = (code: string) => ({
  ...STATE,
  'cart.ts': `import * as state from './state'\nimport * as all from './all'\n${code}`,
})

describe('a hook around a whole module', () => {
  const live: Record<string, string> = {
    'that returns it': 'export const useCart = () => state',
    'that spreads it': 'export const useCart = () => ({ ...state })',
    'that passes it on': 'const open = (x) => x\nexport const useCart = () => open(state)',
    'that reads any member': 'export const useCart = (name) => state[name]',
    'that takes a signal out':
      'export function useCart() { const { total } = state; return { total } }',
    'that takes the rest out':
      'export function useCart() { const { texts, ...rest } = state; return rest }',
    'that got a signal at load':
      'const { total, texts } = state\nexport const useCart = () => total',
    'in another one': 'export const useCart = () => all.state.total',
    'in another one, taken out':
      'export function useCart() { const { state: { total } } = all; return total }',
  }
  for (const [what, code] of Object.entries(live))
    test(`${what} uses its state`, () => expect(uses(over(code))).toBe(true))

  const plain: Record<string, string> = {
    'that reads a text': 'export const useCart = () => state.texts.title',
    'that reads a text behind TypeScript syntax':
      'export const useCart = () => (state as any)?.texts!.title',
    'that takes a text out':
      'export function useCart() { const { texts: t = {} } = state; return t }',
    'that got a text at load':
      'export const { total, texts } = state\nexport const useCart = () => texts',
    'that reads a text of another one': 'export const useCart = () => all.state.texts',
    'that takes a text out of another one':
      'export function useCart() { const { state: { texts } } = all; return texts }',
    'that only names its type': 'export const useCart = (): typeof state | null => null',
  }
  for (const [what, code] of Object.entries(plain))
    test(`${what} is a plain helper`, () => expect(uses(over(code))).toBe(false))

  test('goes by what that module exports', () => {
    const cart = "import * as shop from './shop'\nexport const useCart = () => shop"
    expect(uses({ 'cart.ts': cart, 'shop.ts': "export const name = 'Acme'" })).toBe(false)
    expect(uses({ 'cart.ts': cart, 'shop.ts': "export * from './state'", ...STATE })).toBe(true)
    // A component is an island of its own.
    const gallery =
      "import { signal } from 'fyrqo'\nexport const Gallery = () => <p>{signal(0).value}</p>"
    expect(uses({ 'cart.ts': cart, 'shop.tsx': gallery })).toBe(false)
  })
})

describe('a hook around a variable that gets its value later', () => {
  const live: Record<string, string> = {
    'at load': 'let cart\ncart = open()\nexport const useCart = () => cart',
    'in a block at load':
      "let cart\nif (typeof window === 'object') { cart = open() }\nexport const useCart = () => cart",
    'in a function':
      'let cart\nexport function start() { cart = open() }\nexport const useCart = () => cart',
    'on first use':
      'let cart\nexport const start = () => (cart ??= { a: open() })\nexport const useCart = () => cart',
    'in a chain': 'let cart, last\nlast = cart = open()\nexport const useCart = () => cart',
    'out of an object':
      'let cart\n;({ cart } = { cart: open() })\nexport const useCart = () => cart',
    'as a member': 'const carts = {}\ncarts.main.a = open()\nexport const useCart = () => carts',
    'as any member, behind a type':
      'const carts = {}\nexport const add = (id) => { (carts as any)[id] = open() }\nexport const useCart = () => carts',
  }
  const from = "import { signal as open } from 'fyrqo'\n"
  for (const [what, code] of Object.entries(live))
    test(`${what} uses its state`, () => expect(uses({ 'cart.ts': from + code })).toBe(true))

  const plain: Record<string, string> = {
    'in a function that also changes state':
      "let cart = 'a'\nconst busy = open(false)\nexport const change = (to) => { cart = to; busy.value = true }\nexport const useCart = () => cart",
    'next to one that holds state':
      "let cart, other\nother = open()\ncart = 'a'\nexport const useCart = () => cart",
    'and shares its name with a parameter':
      'const cart = {}\nexport function fill(cart) { cart.a = open() }\nexport const useCart = () => cart',
    'and shares its name with a local':
      'const cart = {}\nexport function fill() { const cart = {}; cart.a = open(); return cart }\nexport const useCart = () => cart',
  }
  for (const [what, code] of Object.entries(plain))
    test(`${what} is a plain helper`, () => expect(uses({ 'cart.ts': from + code })).toBe(false))
})

test('a module that passes on all of fyrqo has the exports of its other modules too', () => {
  const all = {
    'cart.ts': "export * from './base'\nexport * from './store'",
    'base.ts': "export * from 'fyrqo/i18n'\nexport * from 'fyrqo/store'\nexport * from 'fyrqo'",
    'store.ts': STORE,
  }
  expect(uses(all)).toBe(true)
  expect(uses(all, 'useCurrency')).toBe(false)
  expect(uses(all, 'useStore')).toBe(true)
  expect(uses(all, 'useContext')).toBe(false)
})

describe('a helper with the name of a hook', () => {
  const helpers: Record<string, string> = {
    'next to a real one': STORE.replace('useCart', 'useBasket').replace('useCurrency', 'useCart'),
    'with a parameter, a local and a property named like state':
      "import { effect, signal } from 'fyrqo'\nexport const run = () => effect(() => signal(0))\nexport function useCart(signal, o) {\n  for (const effect of o.effect) if (effect) return { signal: signal.aborted, effect: o.signal }\n  const { computed: effect } = o\n  return effect(signal)\n}",
    'with only properties named like state':
      "import { effect, signal } from 'fyrqo'\nexport const run = () => effect(() => signal(0))\nexport const useCart = (o) => ({ signal: o.signal, effect() { signal: for (;;) break signal } })",
    'that only its types connect to state':
      "import { type Signal, signal } from 'fyrqo'\nimport type { signal as make } from 'fyrqo'\nexport const count = signal(0)\nexport function useCart(of?: Signal<number>): ReturnType<typeof signal> | typeof count | undefined { return of as ReturnType<typeof make> }",
    'that tells signals from values':
      "import { Signal } from 'fyrqo'\nexport const useCart = (v) => (v instanceof Signal ? v.peek() : v)",
    'that lists components':
      "import { signal } from 'fyrqo'\nfunction Gallery() { const at = signal(0); return at }\nconst blocks = { gallery: Gallery }\nexport const useCart = (name) => blocks[name]",
    'that reads a context': "import { useContext } from 'fyrqo'\nexport const useCart = useContext",
    'that calls the platform and itself':
      "import { readFileSync } from 'node:fs'\nimport { format } from 'missing'\nexport const useCart = (n) => (n ? useCart(n - 1) : format(readFileSync('a')))",
  }
  for (const [what, code] of Object.entries(helpers))
    test(what, () => expect(uses({ 'cart.ts': code })).toBe(false))

  test('that renders an island', () => {
    const code =
      "import { signal } from 'fyrqo'\nfunction Gallery() { return <p>{signal(0).value}</p> }\nexport const useCart = () => <Gallery />"
    expect(uses({ 'cart.tsx': code })).toBe(false)
  })
})

test('a hook that cannot be followed is told apart from a plain one', () => {
  expect(uses({})).toBeUndefined()
  expect(uses({ 'cart.ts': 'export const useCart = (' })).toBeUndefined()
  expect(uses({ 'cart.ts': 'exports.useCart = () => 1' })).toBeUndefined()
  expect(uses({ 'cart.ts': "export * from './cart'" })).toBeUndefined()
  // More strings joined than a walk can go deep.
  const text = `const text = ${"'a' + ".repeat(20_000)}'a'`
  expect(uses({ 'cart.ts': `${text}\nexport const useCart = () => text` })).toBeUndefined()
  // One it needs is lost: nobody knows. State found on another way decides.
  const lost = "import { useApi } from 'api'\nexport const useCart = () => useApi()"
  expect(uses({ 'cart.ts': lost })).toBeUndefined()
  expect(uses({ 'cart.ts': `${lost} ?? state\n${STORE.replace('useCart', 'state')}` })).toBe(true)
})

/** The islands of a module, checked to be the same for the browser, the server and the Rust build. */
function islands(file: string, code: string, modules: Record<string, string>): string[] {
  const reactive = lookup(modules)
  const { islands } = compile(code, file, { mode: 'ssr', reactive })
  expect(compile(code, file, { mode: 'dom', reactive }).islands).toEqual(islands)
  expect(scanModule(file, file.slice(1), code, undefined, reactive).islands).toEqual(islands)
  return islands
}

describe('islands by hook', () => {
  const cart = `${STORE}export default useCart\nexport const openCart = useCart`
  const modules = { '/app/cart.ts': cart }
  const COMPONENTS = `import useBasket, { useCart, useCart as cart, useCurrency } from './cart'
import * as stores from './cart'
import { useApi } from 'api'
export function Direct() { return <p>{useCart().items.value.length}</p> }
export const Renamed = () => <p>{cart().items.value.length}</p>
export const Default = () => <p>{useBasket().items.value.length}</p>
export const Member = () => <p>{stores.useCart().items.value.length}</p>
export const Price = () => <p>{useCurrency()} {stores.useCurrency()}</p>
export const Lost = () => <p>{useApi()}</p>
export const Both = () => <p>{useApi()} {useCart().items.value.length}</p>
export const Other = () => <p>{stores.openCart()} {useCart.peek()}</p>
export const Button = () => <button onClick={() => useCurrency()}>{useCart().items.value.length}</button>
`

  test('a component is one for a hook that uses state, however it is imported', () => {
    const found = islands('/app/Cart.tsx', COMPONENTS, modules)
    // `Other` calls no hook by its name: `openCart()` and `useCart.peek()` can be anything.
    expect(found).toEqual(['Direct', 'Renamed', 'Default', 'Member', 'Both', 'Button'])
  })

  test('none is, when nothing follows the hooks', () => {
    const { islands } = compile(COMPONENTS, '/app/Cart.tsx', { mode: 'ssr' })
    expect(islands).toEqual(['Button'])
  })

  test('a route file is not, unless its own source asks for it', () => {
    for (const name of ['+page', '+layout', '+error', '+404', '+loading'])
      expect(islands(`/app/${name}.tsx`, COMPONENTS, modules)).toEqual(['Button'])
    const own = COMPONENTS.replace('Direct() {', "Direct() { 'use island';")
    expect(islands('/app/+page.tsx', own, modules)).toEqual(['Direct', 'Button'])
    const signal = `import { signal } from 'fyrqo'\n${COMPONENTS.replace('{useApi()}', '{signal(0).value}')}`
    expect(islands('/app/+page.tsx', signal, modules)).toEqual(['Lost', 'Button'])
  })

  test('says which hook decided, and which could not', () => {
    const of = (file: string, code: string) =>
      compile(code, file, { mode: 'ssr', reactive: lookup(modules) }).hooks
    expect(of('/app/Cart.tsx', COMPONENTS)).toEqual([
      { component: 'Direct', hook: 'useCart', reactive: true, island: true },
      { component: 'Renamed', hook: 'cart', reactive: true, island: true },
      { component: 'Default', hook: 'useBasket', reactive: true, island: true },
      { component: 'Member', hook: 'stores.useCart', reactive: true, island: true },
      { component: 'Lost', hook: 'useApi', reactive: false, island: false },
      { component: 'Both', hook: 'useCart', reactive: true, island: true },
    ])
    const page =
      "import { useCart } from './cart'\nexport default () => <p>{useCart().items.value}</p>"
    expect(of('/app/+page.tsx', page)).toEqual([
      { component: 'default', hook: 'useCart', reactive: true, island: false },
    ])
    // Inside a page that is an island, every component is in the browser.
    const inside = `import { useCart } from './cart'\nconst Row = () => <p>{useCart().items.value}</p>\nexport default function Page() { 'use island'; return <Row /> }`
    expect(of('/app/+page.tsx', inside)).toBeUndefined()
    const named = `${inside.replace('export default ', '')}\nexport { Page as default }`
    expect(of('/app/+page.tsx', named)).toBeUndefined()
    expect(of('/app/+page.tsx', named.replace("'use island'; ", ''))).toHaveLength(1)
    expect(
      of('/app/+page.tsx', `export const ssr = false\n${inside.replace("'use island'; ", '')}`),
    ).toBeUndefined()
  })

  test('says when a route file passes on a component of another file', () => {
    const passes = (code: string, file = '/app/+page.tsx') =>
      compile(code, file, { mode: 'ssr' }).passesOn ?? false
    for (const code of [
      "export { default } from './Cart'",
      "export { Cart as default } from './Cart'",
      "import { Cart } from './Cart'\nexport default Cart",
      "import Cart from './Cart'\nexport { Cart as default }",
      "import { Cart } from './Cart'\nconst Page = Cart\nexport default Page",
      "import * as carts from './Cart'\nexport default carts.Cart",
      "import * as carts from './Cart'\nconst { Cart } = carts\nexport { Cart as default }",
    ]) {
      expect(passes(code)).toBe(true)
      expect(passes(code, '/app/+layout.tsx')).toBe(true)
      expect(passes(code, '/app/Page.tsx')).toBe(false)
    }
    for (const code of [
      "import { Cart } from './Cart'\nexport default () => <Cart />",
      "import { Cart } from './Cart'\nexport default function Page() { return <Cart /> }",
      'const Page = () => <p />\nexport { Page as default }',
      "export { Cart } from './Cart'",
    ])
      expect(passes(code)).toBe(false)
  })

  test('a wrapped component is refused for a hook that uses state, not for a helper', () => {
    const wrapped = (hook: string) =>
      `import { ${hook} } from './cart'\nexport const Cart = memo(() => <p>{${hook}()}</p>)`
    const run = (file: string, hook: string) => () =>
      compile(wrapped(hook), file, { mode: 'ssr', reactive: lookup(modules) })
    expect(run('/app/Cart.tsx', 'useCart')).toThrow('named top-level')
    expect(run('/app/Cart.tsx', 'useCurrency')).not.toThrow()
    expect(run('/app/+page.tsx', 'useCart')).not.toThrow()
  })
})
