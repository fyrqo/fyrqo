// Type tests of `fyrqo/store` (RFC 0016, RFC 0020). Type-checked by `bun run typecheck`, never run.
import { expectTypeOf } from 'bun:test'
import { computed, type ReadonlySignal, type Signal, signal } from 'fyrqo'
import {
  type At,
  bootValue,
  type Change,
  type Changes,
  type DeepPartial,
  declaredPreferences,
  deep,
  defineStore,
  draft,
  type FetchContext,
  type HistoryControls,
  type HistoryHost,
  type HistoryOptions,
  history,
  indexedDBStorage,
  invalidate,
  type KeyFilter,
  type KeyOptions,
  type Linked,
  linked,
  type MergeOptions,
  type Mutation,
  type MutationOptions,
  memoryStorage,
  merge,
  move,
  mutation,
  type Path,
  type PersistOptions,
  type PreferenceDeclaration,
  type PreferenceOptions,
  type Previous,
  persisted,
  preference,
  provideStore,
  type ReadonlyStore,
  type ReconcileOptions,
  type RefetchOn,
  type Resource,
  type ResourceKey,
  type ResourceOptions,
  type ResourceStatus,
  type RetryOptions,
  reactive,
  readonly,
  reconcile,
  remove,
  resource,
  type StorageDriver,
  type StorageKind,
  type Store,
  type StoreData,
  type StoreDefinition,
  type StoreHistory,
  type StoreMeta,
  type StoreOptions,
  type StorePatch,
  searchParam,
  select,
  set,
  setIn,
  shallow,
  toRaw,
  type UseStoreOptions,
  upsert,
  useStore,
  type Writable,
  webStorage,
} from 'fyrqo/store'

// defineStore and useStore: the instance is the setup's fields plus the `$` members.
const cart = defineStore('cart', () => ({ items: signal<string[]>([]), open: signal(false) }), {
  persist: { pick: ['items'] },
})
type Cart = { items: Signal<string[]>; open: Signal<boolean> }
expectTypeOf(cart).toEqualTypeOf<StoreDefinition<Cart>>()
expectTypeOf(defineStore).parameter(0).toBeString()
expectTypeOf<StoreDefinition<Cart>['setup']>().toEqualTypeOf<() => Cart>()
expectTypeOf(useStore(cart)).toEqualTypeOf<Store<Cart>>()
expectTypeOf(useStore).parameter(1).toEqualTypeOf<UseStoreOptions | undefined>()
expectTypeOf<UseStoreOptions>().toEqualTypeOf<{ key?: string }>()
expectTypeOf<Store<Cart>>().toExtend<Cart & StoreMeta<Cart>>()
expectTypeOf<Store<Cart>>().toExtend<StoreMeta>()
expectTypeOf<StoreMeta<Cart>['$reset']>().toEqualTypeOf<(fields?: ('items' | 'open')[]) => void>()
expectTypeOf<StoreMeta['$changes']>().returns.toEqualTypeOf<Changes>()
expectTypeOf<Changes>().toEqualTypeOf<Record<string, Change>>()
expectTypeOf<Change>().toEqualTypeOf<{ from: unknown; to: unknown }>()
// @ts-expect-error `pick` names the store's fields
defineStore('x', () => ({ a: signal(1) }), { persist: { pick: ['b'] } })
// @ts-expect-error a field outside the store cannot be reset
useStore(cart).$reset(['total'])

// StoreData and StorePatch: a store's state by field. Functions and constants are none of it.
const shop = defineStore('shop', () => {
  const items = signal<string[]>([])
  const coupon = signal<string | undefined>(undefined)
  return {
    items,
    coupon,
    seen: readonly(signal(true)),
    count: computed(() => items.value.length),
    address: reactive({ city: 'Oslo' }),
    most: 10,
    add: (item: string) => items.update((list) => [...list, item]),
  }
})
type Shop = ReturnType<(typeof shop)['setup']>
type Plain<T> = { [K in keyof T]: T[K] }
expectTypeOf<Plain<StoreData<Shop>>>().toEqualTypeOf<{
  items: string[]
  coupon: string | undefined
  address: { city: string }
  // One type stands for a computed, which no snapshot has, and for a signal behind `readonly()`.
  seen?: boolean
  count?: number
}>()
expectTypeOf<StorePatch<Shop>>().toEqualTypeOf<{
  items?: string[]
  coupon?: string | undefined
  address?: { city: string }
}>()
const shopping = useStore(shop)
expectTypeOf(shopping.$snapshot()).toEqualTypeOf<StoreData<Shop>>()
expectTypeOf(shopping.$patch).toEqualTypeOf<(data: StorePatch<Shop>) => void>()
shopping.$subscribe((state) => expectTypeOf(state).toEqualTypeOf<StoreData<Shop>>(), {
  fields: ['items', 'seen'],
})
shopping.$patch({ items: [], coupon: undefined, address: { city: 'Bergen' } })
// @ts-expect-error a misspelt field
shopping.$patch({ itmes: [] })
// @ts-expect-error a value of another type
shopping.$patch({ items: 'none' })
// @ts-expect-error a computed is not set
shopping.$patch({ count: 5 })
// @ts-expect-error a function is no field
shopping.$reset(['add'])
// @ts-expect-error nor is it saved
defineStore('x', () => ({ a: signal(1), f: () => 1 }), { persist: { pick: ['f'] } })
// @ts-expect-error or sent to the browser
defineStore('x', () => ({ a: signal(1), f: () => 1 }), { handoff: ['f'] })
// Fields that a setup only sometimes returns, and any other store.
const maybe = defineStore('maybe', (): { a: Signal<number>; b?: Signal<string> } => ({
  a: signal(1),
}))
expectTypeOf<Plain<StoreData<ReturnType<(typeof maybe)['setup']>>>>().toEqualTypeOf<{
  a: number
  b?: string
}>()
const names = (store: StoreMeta): string[] => Object.keys(store.$snapshot())
expectTypeOf(names(shopping)).toEqualTypeOf<string[]>()

// A read-only store: no $patch, $reset or $revert.
const prefs = defineStore('prefs', () => ({ theme: readonly(signal('light')) }), {
  writable: false,
})
expectTypeOf(prefs).toEqualTypeOf<StoreDefinition<{ theme: ReadonlySignal<string> }, false>>()
expectTypeOf(useStore(prefs)).toEqualTypeOf<ReadonlyStore<{ theme: ReadonlySignal<string> }>>()
expectTypeOf<ReadonlyStore<Cart>>().not.toHaveProperty('$patch')
expectTypeOf(readonly).toEqualTypeOf<<T>(signal: ReadonlySignal<T>) => ReadonlySignal<T>>()
expectTypeOf(provideStore(cart, () => 1)).toEqualTypeOf<number>()
expectTypeOf(bootValue).toEqualTypeOf<(name: string) => unknown>()

// Options.
expectTypeOf<StoreOptions<Cart>['persist']>().toEqualTypeOf<
  PersistOptions<Cart> | true | undefined
>()
expectTypeOf<StoreOptions<Cart>['scope']>().toEqualTypeOf<
  'request' | 'session' | 'app' | 'browser' | undefined
>()
expectTypeOf<StoreOptions<Cart>['handoff']>().toEqualTypeOf<
  boolean | ('items' | 'open')[] | undefined
>()
expectTypeOf<StoreOptions<Cart>['reconcile']>().toEqualTypeOf<
  boolean | ReconcileOptions | undefined
>()
expectTypeOf<StoreOptions<Cart>['history']>().toEqualTypeOf<
  StoreHistory<'items' | 'open'> | undefined
>()
expectTypeOf<PersistOptions<Cart>['storage']>().toEqualTypeOf<
  StorageKind | StorageDriver | undefined
>()
expectTypeOf<PersistOptions<Cart>['omit']>().toEqualTypeOf<('items' | 'open')[] | undefined>()

// select: a computed of a store.
expectTypeOf(select(useStore(cart), (c) => c.items.value.length)).toEqualTypeOf<
  ReadonlySignal<number>
>()

// history: undo and redo.
expectTypeOf(history()).toEqualTypeOf<StoreHistory>()
expectTypeOf(history({ fields: ['items'] })).toEqualTypeOf<StoreHistory<'items'>>()
defineStore('x', () => ({ a: signal(1) }), { history: history({ limit: 5, fields: ['a'] }) })
// @ts-expect-error `fields` names the store's fields
defineStore('x', () => ({ a: signal(1) }), { history: history({ fields: ['b'] }) })
// Options made elsewhere, whose names are any strings.
const steps: HistoryOptions = { limit: 5 }
defineStore('x', () => ({ a: signal(1) }), { history: history(steps) })
expectTypeOf(history).parameter(0).toEqualTypeOf<HistoryOptions | undefined>()
expectTypeOf<HistoryOptions<'a'>>().toEqualTypeOf<{
  limit?: number
  fields?: 'a'[]
  groupMs?: number
}>()
expectTypeOf<StoreHistory['attach']>().toEqualTypeOf<(host: HistoryHost) => HistoryControls>()
expectTypeOf<HistoryControls['canUndo']>().toEqualTypeOf<ReadonlySignal<boolean>>()
expectTypeOf<HistoryHost['patch']>().toEqualTypeOf<(data: Record<string, unknown>) => void>()
expectTypeOf<HistoryHost['known']>().toEqualTypeOf<Record<string, unknown>>()

// Storage drivers.
expectTypeOf(memoryStorage).toEqualTypeOf<() => StorageDriver>()
expectTypeOf(webStorage).toEqualTypeOf<(kind: 'local' | 'session') => StorageDriver>()
expectTypeOf(indexedDBStorage).toEqualTypeOf<(dbName?: string) => StorageDriver>()
expectTypeOf<StorageKind>().toEqualTypeOf<'local' | 'session' | 'indexeddb' | 'memory'>()
expectTypeOf<StorageDriver['get']>().returns.toEqualTypeOf<unknown>()
// @ts-expect-error web storage is local or session
webStorage('indexeddb')

// Comparisons for `equals`.
expectTypeOf(shallow<number[]>).toEqualTypeOf<(a: number[], b: number[]) => boolean>()
expectTypeOf(deep<string>).toEqualTypeOf<(a: string, b: string) => boolean>()
signal({ a: 1 }, { equals: shallow })

// persisted and searchParam: signals kept in storage or the URL.
expectTypeOf(persisted('k', 0)).toEqualTypeOf<Signal<number>>()
expectTypeOf(searchParam('q')).toEqualTypeOf<Signal<string>>()
// @ts-expect-error a persisted signal has its own key
persisted('k', 0, { key: 'other' })

// linked: a writable value that resets when its source changes.
const page = linked(
  () => 'query',
  (q, prev: Previous<string, number> | undefined) => (prev?.source === q ? prev.value : 1),
)
expectTypeOf(
  linked(
    () => 'query',
    () => 1,
  ),
).toEqualTypeOf<Linked<number>>()
expectTypeOf(page.update).toEqualTypeOf<(fn: (value: number) => number) => void>()
expectTypeOf<Linked<number>>().toExtend<Writable<number> & ReadonlySignal<number>>()
expectTypeOf<Previous<string, number>>().toEqualTypeOf<{
  readonly source: string
  readonly value: number
}>()

// preference: one of the declared values, typed by them.
expectTypeOf(preference('theme', { values: ['light', 'dark'], default: 'light' })).toEqualTypeOf<
  Signal<'light' | 'dark'>
>()
// @ts-expect-error the default is one of the values
preference('theme', { values: ['light', 'dark'], default: 'blue' })
expectTypeOf<PreferenceOptions<'a'>['values']>().toEqualTypeOf<readonly 'a'[]>()
expectTypeOf(declaredPreferences).toEqualTypeOf<() => PreferenceDeclaration[]>()
expectTypeOf<PreferenceDeclaration>().toExtend<{ name: string; values: readonly string[] }>()

// reactive, set, toRaw: deep reactive objects.
expectTypeOf(reactive({ a: { b: 1 } })).toEqualTypeOf<{ a: { b: number } }>()
expectTypeOf(toRaw({ a: 1 })).toEqualTypeOf<{ a: number }>()
expectTypeOf(set).toEqualTypeOf<(target: object, value: unknown) => void>()
// @ts-expect-error only objects are made reactive
reactive(1)

// reconcile and draft.
expectTypeOf(reconcile(undefined, { a: 1 })).toEqualTypeOf<{ a: number }>()
expectTypeOf<ReconcileOptions>().toEqualTypeOf<{ key?: string }>()
expectTypeOf(draft((d: { n: number }) => ({ n: d.n + 1 }))).toEqualTypeOf<
  (value: { n: number }) => { n: number }
>()

// Typed updates: paths, partial merges, list edits.
const user = signal({ name: 'Ada', address: { city: 'London' }, tags: ['a'] })
type User = typeof user.value
expectTypeOf<['address', 'city']>().toExtend<Path<User>>()
expectTypeOf<At<User, ['address', 'city']>>().toEqualTypeOf<string>()
setIn(user, ['address', 'city'], 'Paris')
// @ts-expect-error the value has the type at the path
setIn(user, ['address', 'city'], 1)
// @ts-expect-error no such path
setIn(user, ['address', 'zip'], '1')
expectTypeOf(setIn(user, ['name'], 'Grace')).toBeVoid()
expectTypeOf<DeepPartial<{ a: { b: number } }>>().toEqualTypeOf<{
  a?: { b?: number | undefined } | undefined
}>()
merge(user, { address: { city: 'Rome' } })
expectTypeOf(merge).parameter(2).toEqualTypeOf<MergeOptions | undefined>()
expectTypeOf<MergeOptions>().toEqualTypeOf<{
  arrays?: 'replace' | 'concat' | 'byKey'
  key?: string
}>()
const todos = signal([{ id: 1, done: false }])
upsert(todos, { id: 2, done: true })
// @ts-expect-error the item has the list's type
upsert(todos, { id: 3 })
expectTypeOf(upsert).parameter(2).toEqualTypeOf<KeyOptions | undefined>()
expectTypeOf<KeyOptions>().toEqualTypeOf<{ key?: string }>()
expectTypeOf(remove<number>)
  .parameter(1)
  .toEqualTypeOf<((item: number, index: number) => boolean) | string | number>()
expectTypeOf(move<number>).toEqualTypeOf<
  (target: Writable<number[]>, from: number, to: number) => void
>()
expectTypeOf<Writable<number>>().toEqualTypeOf<{ value: number; peek(): number }>()
expectTypeOf<Path<{ a: { b: number } }>>().toEqualTypeOf<['a'] | ['a', 'b']>()

// resource: fetched data as signals, with or without a source.
const posts = resource(async ({ signal: abort }) => {
  expectTypeOf(abort).toEqualTypeOf<AbortSignal>()
  return [{ id: 1 }]
})
expectTypeOf(posts).toEqualTypeOf<Resource<{ id: number }[]>>()
expectTypeOf(posts.data).toEqualTypeOf<ReadonlySignal<{ id: number }[] | undefined>>()
expectTypeOf(posts.status).toEqualTypeOf<ReadonlySignal<ResourceStatus>>()
expectTypeOf<Resource<number>['refetch']>().toEqualTypeOf<() => Promise<void>>()
declare const selected: number | null
expectTypeOf(
  resource(
    () => selected,
    async (id, ctx) => {
      expectTypeOf(id).toEqualTypeOf<number>()
      expectTypeOf(ctx).toEqualTypeOf<FetchContext>()
      return String(id)
    },
  ),
).toEqualTypeOf<Resource<string>>()
expectTypeOf<ResourceStatus>().toEqualTypeOf<
  'idle' | 'loading' | 'refreshing' | 'success' | 'error'
>()
expectTypeOf<ResourceKey>().toEqualTypeOf<string | readonly unknown[]>()
expectTypeOf<KeyFilter>().toEqualTypeOf<ResourceKey | ((key: readonly unknown[]) => boolean)>()
expectTypeOf<ResourceOptions<number>['retry']>().toEqualTypeOf<number | RetryOptions | undefined>()
expectTypeOf<ResourceOptions<number>['refetchOn']>().toEqualTypeOf<RefetchOn | undefined>()
expectTypeOf<RefetchOn>().toEqualTypeOf<{
  focus?: boolean
  reconnect?: boolean
  interval?: number
}>()
expectTypeOf<RetryOptions>().toEqualTypeOf<{
  count?: number
  delay?: (attempt: number) => number
}>()
expectTypeOf(invalidate).toEqualTypeOf<(filter: KeyFilter) => Promise<void>>()
// @ts-expect-error the initial value has the data's type
resource(async () => 1, { initial: 'one' })

// mutation: a write with optimistic updates and invalidation.
const save = mutation(async (input: { id: number }) => ({ saved: input.id }))
expectTypeOf(mutation(async (n: number) => String(n))).toEqualTypeOf<Mutation<number, string>>()
expectTypeOf<Mutation<number, string>['pending']>().toEqualTypeOf<ReadonlySignal<boolean>>()
expectTypeOf(save.run).toEqualTypeOf<
  (input: { id: number }) => Promise<{ saved: number } | undefined>
>()
expectTypeOf<MutationOptions<number, string>['invalidate']>().toEqualTypeOf<
  readonly KeyFilter[] | ((result: string, input: number) => readonly KeyFilter[]) | undefined
>()
// @ts-expect-error the input has the write's type
save.run({ id: '1' })
