// Type tests of `fyrqo/before-paint` (RFC 0014, RFC 0020). Type-checked by `bun run typecheck`, never run.
import { expectTypeOf } from 'bun:test'
import {
  beforePaint,
  cookie,
  json,
  local,
  media,
  type ReflectTarget,
  ready,
  reflect,
  root,
  type SavedStore,
  session,
  set,
  store,
} from 'fyrqo/before-paint'

// beforePaint wraps a script body so a throw never blocks the paint.
expectTypeOf(beforePaint).toEqualTypeOf<(fn: () => void) => () => void>()
// @ts-expect-error a before-paint script takes no arguments
beforePaint((x: number) => x)

// Reading the browser's state, never throwing: strings or null.
expectTypeOf(root).toEqualTypeOf<() => HTMLElement>()
expectTypeOf(local).toEqualTypeOf<(key: string) => string | null>()
expectTypeOf(session).toEqualTypeOf<(key: string) => string | null>()
expectTypeOf(cookie).toEqualTypeOf<(name: string) => string | null>()
expectTypeOf(media).toEqualTypeOf<(query: string) => boolean>()
expectTypeOf(json).toEqualTypeOf<(key: string, storage?: 'local' | 'session') => unknown>()
// @ts-expect-error asynchronous storage can't be read before the paint
json('k', 'indexedDB')

// A store's saved copy.
expectTypeOf(store('prefs')).toEqualTypeOf<Record<string, unknown> | null>()
expectTypeOf(store).parameter(1).toEqualTypeOf<SavedStore | undefined>()
expectTypeOf<SavedStore>().toEqualTypeOf<{
  storage?: 'local' | 'session'
  key?: string
  version?: number
  maxAge?: number
}>()

// ready, reflect and set: run once parsed, mirror a value onto an element, hand a value to a store.
expectTypeOf(ready).toEqualTypeOf<(fn: () => void) => void>()
expectTypeOf(reflect).toEqualTypeOf<(el: HTMLElement, to: ReflectTarget, value: unknown) => void>()
expectTypeOf<ReflectTarget>().toEqualTypeOf<
  string | { attribute: string; omit?: readonly unknown[] } | { property: string }
>()
// @ts-expect-error a target is an attribute or a property
export const badTarget: ReflectTarget = { style: 'x' }
expectTypeOf(set).toEqualTypeOf<(name: string, value: unknown) => void>()
