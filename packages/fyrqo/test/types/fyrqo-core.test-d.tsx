// Type tests of `fyrqo`: reactivity, context and control flow (RFC 0020). Type-checked by `bun run typecheck`, never
// run; `scripts/public-types.test.ts` checks that every export has one.
import { expectTypeOf } from 'bun:test'
import {
  Await,
  type AwaitProps,
  batch,
  type Component,
  type Context,
  computed,
  createContext,
  createRoot,
  currentScope,
  type Equals,
  ErrorBoundary,
  type ErrorBoundaryProps,
  effect,
  For,
  type ForProps,
  getOwner,
  type IslandState,
  isSignal,
  isThenable,
  type JSX,
  type KeyedForProps,
  mapArray,
  mergeProps,
  onCleanup,
  onMount,
  type ParentProps,
  provide,
  type ReadonlySignal,
  runInScope,
  runWithOwner,
  type Scope,
  type Settled,
  Show,
  type ShowProps,
  Signal,
  type SignalOptions,
  SSR_HOOKS,
  Suspense,
  type SuspenseProps,
  setScopeLookup,
  settled,
  signal,
  untrack,
  useContext,
} from 'fyrqo'

// signal: the value's type is inferred, and only that type can be written.
const count = signal(0)
expectTypeOf(signal(0)).toEqualTypeOf<Signal<number>>()
expectTypeOf(signal<string | null>(null)).toEqualTypeOf<Signal<string | null>>()
expectTypeOf(count.value).toEqualTypeOf<number>()
expectTypeOf(signal).parameter(1).toEqualTypeOf<SignalOptions<unknown> | undefined>()
// @ts-expect-error a number signal holds numbers only
count.value = 'one'
// @ts-expect-error the comparison takes two values of the signal's type
signal(0, { equals: (a: string, b: string) => a === b })

// Signal: a class with a writable `value`, constructed with an optional comparison.
expectTypeOf(Signal<number>).toBeConstructibleWith(1, (a, b) => a === b)
expectTypeOf(Signal<number>).toBeConstructibleWith(1, false)
// @ts-expect-error a number signal starts with a number
expectTypeOf(Signal<number>).toBeConstructibleWith('1')
expectTypeOf<Signal<number>>().toHaveProperty('value').toEqualTypeOf<number>()
expectTypeOf<Signal<number>>().toExtend<ReadonlySignal<number>>()

// SignalOptions and Equals: `false` (always tell) or a comparison of two values.
expectTypeOf<SignalOptions<number>>().toEqualTypeOf<{ equals?: Equals<number> }>()
expectTypeOf<Equals<number>>().toEqualTypeOf<false | ((a: number, b: number) => boolean)>()
// @ts-expect-error `true` is not a comparison
expectTypeOf<Equals<number>>().toExtend<true>()

// ReadonlySignal and computed: derived, read-only, with `peek`.
const doubled = computed(() => count.value * 2)
expectTypeOf(computed((prev: number | undefined) => (prev ?? 0) + 1)).toEqualTypeOf<
  ReadonlySignal<number>
>()
expectTypeOf<ReadonlySignal<string>>().toEqualTypeOf<{ readonly value: string; peek(): string }>()
// @ts-expect-error a computed value cannot be written
doubled.value = 3

// effect returns its disposer; batch and untrack return what their function returns.
expectTypeOf(effect).toEqualTypeOf<(fn: () => void) => () => void>()
expectTypeOf(batch(() => 'done')).toEqualTypeOf<string>()
expectTypeOf(untrack(() => count.value)).toEqualTypeOf<number>()
// @ts-expect-error untrack runs a function, not a value
untrack(count.value)

// onCleanup and onMount: a cleanup function; onMount's may return its own cleanup and nothing else.
expectTypeOf(onCleanup).parameter(0).toBeFunction()
expectTypeOf(onCleanup).returns.toBeVoid()
expectTypeOf(onMount).parameter(0).toEqualTypeOf<() => undefined | (() => void)>()
// @ts-expect-error onMount's function returns nothing or a cleanup, not a value
onMount(() => 1)

// createRoot hands the disposer to its function and returns what it returns.
expectTypeOf(createRoot((dispose) => dispose)).toEqualTypeOf<() => void>()
expectTypeOf(createRoot(() => 42)).toEqualTypeOf<number>()

// getOwner and runWithOwner: re-enter an owner later (or none).
const owner = getOwner()
expectTypeOf(getOwner).parameters.toEqualTypeOf<[]>()
expectTypeOf(runWithOwner(owner, () => 'x')).toEqualTypeOf<string>()
expectTypeOf(runWithOwner(null, () => 1)).toEqualTypeOf<number>()

// isSignal narrows an unknown value.
expectTypeOf(isSignal).guards.toEqualTypeOf<ReadonlySignal<unknown>>()

// mergeProps: the intersection of its sources.
expectTypeOf(mergeProps({ a: 1 }, { b: 'x' })).toEqualTypeOf<{ a: number } & { b: string }>()
// @ts-expect-error only objects merge
mergeProps({ a: 1 }, 2)

// Scope, runInScope, currentScope, setScopeLookup: a per-request map of state.
expectTypeOf<Scope>().toEqualTypeOf<{ readonly data: Map<unknown, unknown> }>()
expectTypeOf(currentScope()).toEqualTypeOf<Scope | null>()
expectTypeOf(runInScope({ data: new Map() }, () => true)).toEqualTypeOf<boolean>()
expectTypeOf(setScopeLookup).parameter(0).toEqualTypeOf<() => Scope | undefined>()
// @ts-expect-error a scope has its data map
runInScope({}, () => 1)

// Context, createContext, useContext, provide: the value keeps the context's type.
const theme = createContext<'light' | 'dark'>('light', 'theme')
expectTypeOf(createContext(0)).toEqualTypeOf<Context<number>>()
expectTypeOf(createContext).parameter(1).toEqualTypeOf<string | undefined>()
expectTypeOf<Context<number>>().toEqualTypeOf<{
  readonly id: symbol
  readonly defaultValue: number
}>()
expectTypeOf(useContext(theme)).toEqualTypeOf<'light' | 'dark'>()
expectTypeOf(provide(theme, 'dark', () => 1)).toEqualTypeOf<number>()
// @ts-expect-error the provided value has the context's type
provide(theme, 'blue', () => 1)

// mapArray maps an accessor of a list to an accessor of the mapped list.
expectTypeOf(
  mapArray(
    () => [1, 2],
    (n) => String(n),
  ),
).toEqualTypeOf<() => string[]>()
expectTypeOf(mapArray<number, string>)
  .parameter(1)
  .toEqualTypeOf<(item: number, index: number) => string>()

// For: plain rows get the item and its index; keyed rows get accessors.
expectTypeOf<ForProps<number, string>>()
  .toHaveProperty('children')
  .toEqualTypeOf<(item: number, index: number) => string>()
expectTypeOf<KeyedForProps<number, string>>()
  .toHaveProperty('children')
  .toEqualTypeOf<(item: () => number, index: () => number) => string>()
expectTypeOf<KeyedForProps<number, string>>()
  .toHaveProperty('key')
  .toEqualTypeOf<(item: number) => unknown>()
expectTypeOf(For).returns.toEqualTypeOf<JSX.Element>()
export const plainRows = <For each={[1, 2]}>{(n) => n + 1}</For>
export const keyedRows = (
  <For each={['a']} key={(s) => s}>
    {(item) => item().toUpperCase()}
  </For>
)

// Show: the truthy value reaches a function child without null.
expectTypeOf<ShowProps<string>>()
  .toHaveProperty('when')
  .toEqualTypeOf<string | null | undefined | false>()
expectTypeOf(Show<string>)
  .parameter(0)
  .toEqualTypeOf<ShowProps<string>>()
declare const maybeName: string | null
export const shown = (
  <Show when={maybeName}>{(v) => expectTypeOf(v).toEqualTypeOf<string>() && v}</Show>
)

// ErrorBoundary: a fallback element, or a function of the error and a reset.
expectTypeOf<ErrorBoundaryProps>()
  .toHaveProperty('fallback')
  .toEqualTypeOf<JSX.Element | ((error: unknown, reset: () => void) => JSX.Element)>()
expectTypeOf(ErrorBoundary).parameter(0).toEqualTypeOf<ErrorBoundaryProps>()
// @ts-expect-error an error boundary needs a fallback
export const noFallback = <ErrorBoundary>x</ErrorBoundary>

// Suspense: a fallback while anything inside waits.
expectTypeOf<SuspenseProps>().toEqualTypeOf<{ fallback?: JSX.Element; children: JSX.Element }>()
expectTypeOf(Suspense).returns.toEqualTypeOf<JSX.Element>()

// Await: children get the resolved value of a promise.
expectTypeOf<AwaitProps<number>>()
  .toHaveProperty('value')
  .toEqualTypeOf<number | PromiseLike<number>>()
expectTypeOf(Await<number>)
  .parameter(0)
  .toEqualTypeOf<AwaitProps<number>>()
export const awaited = (
  <Await value={Promise.resolve(1)}>{(n) => expectTypeOf(n).toEqualTypeOf<number>() && n}</Await>
)

// settled and Settled: a promise's outcome, read synchronously.
expectTypeOf(settled(Promise.resolve('x'))).toEqualTypeOf<Settled<string>>()
expectTypeOf<Settled<number>>().toEqualTypeOf<
  | { status: 'pending' }
  | { status: 'fulfilled'; value: number }
  | { status: 'rejected'; error: unknown }
>()
// @ts-expect-error settled takes a promise
settled(1)

// isThenable narrows to a promise-like.
expectTypeOf(isThenable).guards.toEqualTypeOf<PromiseLike<unknown>>()

// SSR_HOOKS: optional hooks the server renderer installs.
expectTypeOf(SSR_HOOKS).toHaveProperty('image').toEqualTypeOf<{ auto: boolean } | undefined>()
expectTypeOf(SSR_HOOKS.suspend).toEqualTypeOf<(<T>(value: T) => T) | undefined>()
expectTypeOf(SSR_HOOKS.rendering).toEqualTypeOf<(() => boolean) | undefined>()

// Component and ParentProps: a function of props to an element; ParentProps adds optional children.
expectTypeOf<Component<{ name: string }>>().toEqualTypeOf<
  (props: { name: string }) => JSX.Element
>()
expectTypeOf<ParentProps<{ id: number }>>().toEqualTypeOf<
  { id: number } & { children?: JSX.Element }
>()
// Without a type argument, `ParentProps` is the children alone, and `Component` takes no props at all.
expectTypeOf<ParentProps>().toEqualTypeOf<{ children?: JSX.Element }>()
const Frame = (p: ParentProps) => <section>{p.children}</section>
export const framed = <Frame>text</Frame>
export const frameOfTwo = (
  <Frame>
    <p>one</p>
    <p>two</p>
  </Frame>
)
export const emptyFrame = <Frame />
// @ts-expect-error `ParentProps` has no `title`
export const badFrame = <Frame title="x">text</Frame>
const Rule: Component = () => <hr />
export const rule = <Rule />
// @ts-expect-error a component without props takes none
export const badRule = <Rule title="x" />
const Greeting: Component<{ name: string }> = (p) => p.name
export const greeting = <Greeting name="Ada" />
// @ts-expect-error a component's props are checked
export const badGreeting = <Greeting name={1} />

// JSX.Element: what a component renders.
expectTypeOf<JSX.Element>().toExtend<Node | string | number | boolean | null | undefined | object>()
expectTypeOf<'text'>().toExtend<JSX.Element>()
// A signal is shown as its value.
export const counted = <p title={signal('a')}>{signal(1)}</p>
// @ts-expect-error an object is nothing to show, in a signal neither
export const dated = <p>{signal(new Date())}</p>
// @ts-expect-error a symbol is not an element
expectTypeOf<symbol>().toExtend<JSX.Element>()

expectTypeOf<IslandState>().toEqualTypeOf<'waiting' | 'loading' | 'ready' | 'error'>()
document.addEventListener('fyrqo:island-state', (event) => {
  expectTypeOf(event).toEqualTypeOf<CustomEvent<{ state: IslandState }>>()
})
document.body.addEventListener('fyrqo:island-state', (event) => {
  expectTypeOf(event.detail.state).toEqualTypeOf<IslandState>()
})
