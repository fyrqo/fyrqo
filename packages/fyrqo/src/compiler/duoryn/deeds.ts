/**
 * What endpoints do outside of the program, in the order that they do it. JavaScript has to take over where the program
 * can't go on as JavaScript does (`HALF`), and runs all of an endpoint then: that is fine until something was done which
 * must be done once.
 */

import { type Deed, deedOf, isOnce, isOutside } from './outside.ts'

/** A place in the function with this path. */
export interface Place {
  readonly path: string
  readonly at: number
}

/** What is known of a function: its form, or whether a `.duo` one does something. */
export type Doing = { readonly form: unknown } | { readonly effects: boolean } | undefined

export interface Order {
  /** The first call of another server that comes too late. */
  readonly again: Place | undefined
  /** Where JSON is read too late to have a type. */
  readonly late: readonly Place[]
}

/** The operations that call a function of the form. */
export const CALLS: ReadonlySet<unknown> = new Set([
  'call',
  'component',
  'image',
  'island',
  'stored',
])

const REPEATS: ReadonlySet<unknown> = new Set(['loop', 'while', 'each'])

/** Each operation of `form` that does something, and none of the functions that it calls. */
export function deedsIn(form: unknown, out = new Set<Deed>()): ReadonlySet<Deed> {
  if (typeof form !== 'object' || form === null) return out
  const deed = deedOf(form)
  if (deed) out.add(deed)
  for (const part of Object.values(form)) deedsIn(part, out)
  return out
}

/** Whether `form` throws `redirect(…)`. */
export const throwsRedirect = (form: unknown): boolean =>
  typeof form === 'object' &&
  form !== null &&
  (Reflect.get(form, 'is') === 'redirect' || Object.values(form).some(throwsRedirect))

/** The paths of the functions that `form` calls. */
export function callsIn(form: unknown, out = new Set<string>()): ReadonlySet<string> {
  if (typeof form !== 'object' || form === null) return out
  const to: unknown = CALLS.has(Reflect.get(form, 'op')) && Reflect.get(form, 'to')
  if (typeof to === 'string') out.add(to)
  for (const part of Object.values(form)) callsIn(part, out)
  return out
}

/** The functions that `form` calls inside of a `<Suspense>` or an `<ErrorBoundary>`. */
export function regionsIn(form: unknown): string[] {
  if (typeof form !== 'object' || form === null) return []
  if (Reflect.get(form, 'op') === 'region') return [...callsIn(form)]
  return Object.values(form).flatMap(regionsIn)
}

/** The paths of the constants that `form` reads. */
export function constantsIn(form: unknown, out = new Set<string>()): ReadonlySet<string> {
  if (typeof form !== 'object' || form === null) return out
  const path: unknown = Reflect.get(form, 'is') === 'constant' && Reflect.get(form, 'path')
  if (typeof path === 'string') out.add(path)
  for (const part of Object.values(form)) constantsIn(part, out)
  return out
}

/** What the function at `start` does, one after the other. Both sides of a condition count, and a loop has two turns. */
export function orderOf(start: string, doing: (path: string) => Doing): Order {
  let done = false
  let again: Place | undefined
  const late: Place[] = []
  const follow = (path: string, around: readonly string[]): void => {
    const what = around.includes(path) ? undefined : doing(path)
    if (!what) return
    if ('form' in what) walk(what.form, path, [...around, path])
    else done ||= what.effects
  }
  const walk = (of: unknown, path: string, around: readonly string[]): void => {
    if (typeof of !== 'object' || of === null) return
    const op: unknown = Reflect.get(of, 'op')
    for (let turn = REPEATS.has(op) ? 2 : 1; turn > 0; turn--)
      for (const part of Object.values(of)) walk(part, path, around)
    const to: unknown = Reflect.get(of, 'to')
    if (CALLS.has(op) && typeof to === 'string') follow(to, around)
    const deed = deedOf(of)
    if (!deed || !isOutside(deed)) return
    const place = { path, at: Number(Reflect.get(of, 'at')) }
    // A call on an object of `bindings` says itself what went wrong, where nobody can do it again.
    if (done && (deed === 'reads' || deed === 'gets' || deed === 'changes')) late.push(place)
    else if (done) again ??= place
    if (isOnce(deed)) done = true
  }
  follow(start, [])
  return { again, late }
}

/** Where `form` reads a reader preference. */
export function preferenceIn(form: unknown): number | undefined {
  if (typeof form !== 'object' || form === null) return undefined
  if (Reflect.get(form, 'op') === 'preference') return Number(Reflect.get(form, 'at'))
  for (const child of form instanceof Map ? form.values() : Object.values(form)) {
    const at = preferenceIn(child)
    if (at !== undefined) return at
  }
  return undefined
}
