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
  const modules = { '/app/cart.ts': `${STORE}export default useCart` }
  const COMPONENTS = `import useBasket, { useCart, useCart as cart, useCurrency } from './cart'
import * as stores from './cart'
import { useApi } from 'api'
export function Direct() { return <p>{useCart().items.value.length}</p> }
export const Renamed = () => <p>{cart().items.value.length}</p>
export const Default = () => <p>{useBasket().items.value.length}</p>
export const Member = () => <p>{stores.useCart().items.value.length}</p>
export const Price = () => <p>{useCurrency()} {stores.useCurrency()}</p>
export const Lost = () => <p>{useApi()}</p>
export const Button = () => <button onClick={() => useCurrency()}>{useCart().items.value.length}</button>
`

  test('a component is one for a hook that uses state, however it is imported', () => {
    const found = islands('/app/Cart.tsx', COMPONENTS, modules)
    expect(found).toEqual(['Direct', 'Renamed', 'Default', 'Member', 'Button'])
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
    ])
    const page =
      "import { useCart } from './cart'\nexport default () => <p>{useCart().items.value}</p>"
    expect(of('/app/+page.tsx', page)).toEqual([
      { component: 'the default export', hook: 'useCart', reactive: true, island: false },
    ])
    // Inside a page that is an island, every component is in the browser.
    const inside = `import { useCart } from './cart'\nconst Row = () => <p>{useCart().items.value}</p>\nexport default function Page() { 'use island'; return <Row /> }`
    expect(of('/app/+page.tsx', inside)).toBeUndefined()
    expect(
      of('/app/+page.tsx', `export const ssr = false\n${inside.replace("'use island'; ", '')}`),
    ).toBeUndefined()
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
