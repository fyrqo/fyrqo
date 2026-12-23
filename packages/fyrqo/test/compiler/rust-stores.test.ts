import { expect, test } from 'bun:test'
import {
  emitModule,
  type ModuleScan,
  PortableError,
  scanModule,
} from '../../src/compiler/rust/index.ts'

const STORE = `import { computed, signal } from 'fyrqo'
import { defineStore } from 'fyrqo/store'

const LIMIT = 3

export const cartStore = defineStore('cart', () => {
  const items = signal<string[]>([])
  const note = signal('')
  const count = computed(() => items.value.length)
  const max = LIMIT * 2
  function add(item: string) {
    if (count.value >= max) return false
    items.value = [...items.value, item]
    return true
  }
  const clear = () => {
    items.value = []
    note.value = ''
  }
  return {
    items,
    count,
    note,
    add,
    clear,
    max,
    get empty() {
      return count.value === 0
    },
  }
})
`

const storeScan = (source = STORE): ModuleScan =>
  scanModule('/app/src/stores/cart.ts', 'src/stores/cart.ts', source)

/** A page (or `file`) that imports the store module above. */
const emit = (source: string, store = STORE, file = '/app/src/routes/+page.tsx'): string => {
  const target = storeScan(store)
  const scan = scanModule(file, file.replace('/app/', ''), source)
  return emitModule(scan, { resolve: () => target })
}

const fails = (run: () => unknown, message: RegExp): void => {
  try {
    run()
  } catch (e) {
    expect(e).toBeInstanceOf(PortableError)
    expect((e as Error).message).toMatch(message)
    return
  }
  throw new Error('expected a PortableError')
}

test('a store module becomes a definition, its first values and functions over its slots', () => {
  const code = emitModule(storeScan(), { resolve: () => undefined })
  expect(code).toContain(
    'pub static ST_cartStore: fyrqo::store::Def = fyrqo::store::Def { id: "cart", scope: fyrqo::store::Scope::Request, handoff: fyrqo::store::Handoff::All, fields: &[("items", 0usize), ("note", 1usize)], setup: super::m_src_stores_cart::st_cartStore__setup, sync: false, version: 1_f64 };',
  )
  expect(code).toContain('pub fn st_cartStore__setup() -> fyrqo::Result<fyrqo::store::Slots>')
  expect(code).toContain('Ok(fyrqo::store::Slots::new(vec![__slot0, __slot1]))')
  // The computed reads, the action writes, the getter reads; the plain value is a function of nothing.
  expect(code).toContain(
    'pub fn st_cartStore__l_count(__s: &fyrqo::store::Slots) -> fyrqo::Result<fyrqo::Value>',
  )
  expect(code).toContain(
    'pub fn st_cartStore__l_add(__s: &mut fyrqo::store::Slots, p0: fyrqo::Value) -> fyrqo::Result<fyrqo::Value>',
  )
  expect(code).toContain('super::m_src_stores_cart::st_cartStore__l_count(__s)?')
  expect(code).toContain('__s.set(0, __n);')
  expect(code).toContain('pub fn st_cartStore__g_empty(__s: &fyrqo::store::Slots)')
  expect(code).toContain('pub fn st_cartStore__l_max() -> fyrqo::Result<fyrqo::Value>')
  // `defineStore` itself is not run.
  expect(code).not.toContain('k_cartStore')
})

test('an island reads the instance of the render, which hands it to the browser', () => {
  const code = emit(`import { useStore } from 'fyrqo/store'
import { cartStore } from '../stores/cart.ts'
export function Badge() {
  const cart = useStore(cartStore)
  return <span onClick={() => cart.clear()} data-empty={cart.empty}>{cart.count.value} {cart.items.value.join(', ')} {cart.max} {cart.$id}</span>
}
export default function P() { return <Badge /> }`)
  expect(code).toContain(
    'let v_cart = r.use_store(&super::m_src_stores_cart::ST_cartStore, &fyrqo::Value::Undefined)?;',
  )
  expect(code).toContain('v_cart.read(|__s| super::m_src_stores_cart::st_cartStore__l_count(__s))?')
  expect(code).toContain('v_cart.get(0)')
  expect(code).toContain('v_cart.read(|__s| super::m_src_stores_cart::st_cartStore__g_empty(__s))?')
  expect(code).toContain('super::m_src_stores_cart::st_cartStore__l_max()?')
  expect(code).toContain('fyrqo::Value::str(v_cart.id())')
  // The event handler is the browser's.
  expect(code).not.toContain('st_cartStore__l_clear')
})

test('loaders and endpoints get the request instance from ctx; actions run with it locked', () => {
  const code = emit(`import { useStore } from 'fyrqo/store'
import { cartStore } from '../stores/cart.ts'
export function loader(ctx) {
  const cart = useStore(cartStore, { key: ctx.params.id })
  const added = cart.add(ctx.url.searchParams.get('item') ?? 'none')
  cart.note.value = 'seen'
  cart.note.value += '!'
  cart.$patch({ note: cart.note.peek() })
  cart.$reset(['items'])
  return { added, all: cart.$snapshot() }
}
export default function P() { return <p /> }`)
  expect(code).toContain('let v_cart = ctx.use_store(&super::m_src_stores_cart::ST_cartStore, &')
  expect(code).toContain(
    'v_cart.write(move |__s| super::m_src_stores_cart::st_cartStore__l_add(__s, __a0))?',
  )
  expect(code).toContain('v_cart.write(move |__s| { let __n = __v; __s.set(1, __n); Ok(')
  expect(code).toContain('let __n = fyrqo::js::add(&__s.get(1), &__v);')
  expect(code).toContain('v_cart.patch(&')
  expect(code).toContain('v_cart.reset(&')
  expect(code).toContain('v_cart.snapshot()')
})

test('scope and handoff become the definition', () => {
  const app = (options: string) =>
    emitModule(
      storeScan(`import { signal } from 'fyrqo'
import { defineStore } from 'fyrqo/store'
export const flags = defineStore('flags', () => ({ on: signal(true), token: signal('t') }), ${options})`),
      { resolve: () => undefined },
    )
  expect(app("{ scope: 'app' }")).toContain(
    'scope: fyrqo::store::Scope::App, handoff: fyrqo::store::Handoff::Unset',
  )
  expect(app("{ scope: 'app', handoff: ['on'] }")).toContain(
    'handoff: fyrqo::store::Handoff::Fields(&["on"])',
  )
  expect(app("{ scope: 'session', handoff: false }")).toContain(
    'scope: fyrqo::store::Scope::Session, handoff: fyrqo::store::Handoff::Never',
  )
  expect(app("{ scope: 'browser', persist: true, reconcile: false }")).toContain(
    'scope: fyrqo::store::Scope::Browser, handoff: fyrqo::store::Handoff::All',
  )
  // Written in place in the returned object.
  expect(app('{}')).toContain('fields: &[("on", 0usize), ("token", 1usize)]')
})

const store = (setup: string, options = '') =>
  emitModule(
    storeScan(`import { computed, effect, signal } from 'fyrqo'
import { defineStore, history, resource } from 'fyrqo/store'
export const s = defineStore('s', () => {
${setup}
}${options ? `, ${options}` : ''})`),
    { resolve: () => undefined },
  )

test('batch and untrack run their function in place inside a store, and give its value', () => {
  const code = emitModule(
    storeScan(`import { batch, computed, signal, untrack } from 'fyrqo'
import { defineStore } from 'fyrqo/store'
export const s = defineStore('s', () => {
  const a = signal(1)
  const b = signal(2)
  const sum = computed(() => untrack(() => a.value) + b.value)
  function both() {
    batch(() => {
      a.value = 3
      b.value = 4
    })
  }
  return { a, b, sum, both }
})`),
    { resolve: () => undefined },
  )
  expect(code).toContain('fyrqo::js::add(&__s.get(0), &__s.get(1))')
  expect(code).toContain('__s.set(0, __n);')
  expect(code).toContain('__s.set(1, __n);')
  expect(code).not.toContain('fyrqo::js::add(&fyrqo::Value::Undefined')
})

test('what the Rust runtime has no store equivalent of yet stops the build with its name', () => {
  fails(
    () => store('async function load() {}\nreturn { load }'),
    /`load` is async: async actions \(and `\$queue`\) are not portable yet.*portable: false/,
  )
  fails(
    () => store('const n = signal(0)\nreturn { n }', '{ history: history() }'),
    /`history` \(undo and redo\) is not portable yet/,
  )
  fails(
    () => store("const r = resource(() => 'x')\nreturn { r }"),
    /`resource\(\)` in a store is not portable yet.*portable: false/,
  )
  fails(
    () => store('const n = signal(0)\neffect(() => n.value)\nreturn { n }'),
    /Effects and other statements are not portable yet/,
  )
  fails(() => store('let n = signal(0)\nreturn { n }'), /`let` in a store's setup is not portable/)
  fails(
    () => store('const n = signal(0)\nreturn { n }', "{ scope: 'app', persist: { storage: kv } }"),
    /saved by a `persist.storage` driver is not portable yet/,
  )
  fails(
    () => store('const n = signal(0)\nreturn { n }', "{ scope: 'session', schema: s }"),
    /`schema` on a `session` store is not portable yet/,
  )
  fails(
    () =>
      store(
        'const n = signal(0)\nconst c = computed(() => { n.value = 1; return 1 })\nreturn { n, c }',
      ),
    /A computed or a getter only reads: write in an action/,
  )
  fails(
    () =>
      store(
        'const n = signal(0)\nconst f = () => { n.value = 1 }\nconst c = computed(() => f())\nreturn { n, f, c }',
      ),
    /an action is called from an action/,
  )
  fails(
    () => store('const n = signal(0)\nreturn { ...{ n } }'),
    /Spreads, computed keys and setters/,
  )
})

test('a store is used through its members, in places that have the request', () => {
  const page = (body: string) =>
    emit(`import { useStore } from 'fyrqo/store'
import { cartStore } from '../stores/cart.ts'
${body}
export default function P() { return <p /> }`)
  fails(
    () =>
      page(
        'export async function loader(ctx) { const cart = useStore(cartStore); await cart.$queue(async () => {}) }',
      ),
    /`\$queue` of a store is not portable yet \(store 'cart'\).*portable: false/,
  )
  fails(
    () => page('export function loader() { return { n: useStore(cartStore).count.value } }'),
    /Keep the store in a `const`/,
  )
  fails(
    () =>
      page('export function loader(ctx) { const { items } = useStore(cartStore); return items }'),
    /Keep the store whole/,
  )
  fails(
    () => page('function helper() { const cart = useStore(cartStore); return cart.note.value }'),
    /portable in components, loaders, actions, endpoints and hooks/,
  )
  fails(
    () => page('export function loader(ctx) { const cart = useStore(cartStore); return { cart } }'),
    /`cart` is a store: read its members/,
  )
  fails(
    () =>
      page(
        'export function loader(ctx) { const cart = useStore(cartStore); return { n: cart.items } }',
      ),
    /`items` of store 'cart' is a signal: read `.value`/,
  )
  fails(
    () =>
      page(
        'export function loader(ctx) { const cart = useStore(cartStore); cart.count.value = 1 }',
      ),
    /`count` of store 'cart' is not a signal/,
  )
})

test('a function of a store throws an answer: returned there, it stops the build', () => {
  const clear = (body: string): string =>
    emitModule(
      storeScan(
        `import { error } from 'fyrqo/server'\n${STORE.replace("note.value = ''", () => body)}`,
      ),
      { resolve: () => undefined },
    )
  expect(clear('throw error(403)')).toContain('return Err(fyrqo::error(')
  fails(() => clear('return error(403)'), /`error\(\)` must be thrown: `throw error\(…\)`/)
  fails(() => clear('const denied = error(403)\nreturn denied'), /must be thrown:/)
})
