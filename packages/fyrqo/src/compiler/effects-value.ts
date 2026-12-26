/** What `./effects.ts` knows of a value: which things it is, what it holds, what runs when it is called. */
import type { AnyNode } from './ast.ts'
import type { CodeFile } from './code-files.ts'

export type Names = ReadonlySet<string>
export const NONE: Names = new Set()

/**
 * How sure a change must be to count: `certain`, the code shows it; `likely`, also what a package's function may do that
 * is called for what it does; `possible`, also what any function of a package may do with what it is given.
 */
export type Certainty = 'certain' | 'likely' | 'possible'

/** One run of a piece of code. */
export interface Run {
  how: Certainty
  changed: Set<string>
  /** Whether nobody takes what a function gives back, and what that is. */
  unused: boolean
  gives: Value | undefined
  /** The function has returned: what still uses its names belongs to an object that was made there. */
  over?: boolean
}

/** The names of a function's or a block's scope. */
export interface Scope {
  values: Map<string, Value>
  up: Scope | undefined
  run: Run
}

/** Code to come back to, with the names around it: a function or class, the properties of an object, or a file. */
export interface Code {
  id: number
  node?: AnyNode
  properties?: ReadonlyMap<string, Value>
  /** Alone: all the file exports. */
  file: CodeFile
  scope?: Scope | undefined
  /** `this` around an arrow function. */
  self?: Value
  /** The class a method is in. */
  home?: Code | undefined
}

/** What an expression may give. */
export interface Value {
  /** The things it is, or is a part of. */
  is: Names
  /** Those it came out of, when a call gave it back: `registry.get('a')`. */
  from: Names
  /** What it holds. */
  items: Value | undefined
  /** What runs when it is called. */
  runs: readonly Code[]
  /** Where its properties and methods are written. */
  shape: readonly Code[]
  /** A list, a map or a set of JavaScript itself, whose methods do what their names say. */
  list?: boolean
  /** It calls what it is given again, whenever something changes that this reads: Fyrqo's `effect`. */
  follows?: boolean
}

/** Something that no name leads to. */
export const NOTHING: Value = { is: NONE, from: NONE, items: undefined, runs: [], shape: [] }
/** A text, a number: nothing in it can change. */
export const PLAIN: Value = { ...NOTHING }

const both = <T>(a: Iterable<T>, b: Iterable<T>): Set<T> => new Set([...a, ...b])

/** The value as (a part of) one more thing. */
export const named = (value: Value, key: string): Value => ({
  ...value,
  is: both(value.is, [key]),
})

/** The value as one that a thing gives, not the thing itself. */
export const given = (value: Value, key: string): Value => ({
  ...value,
  from: both(value.from, [key]),
})

/** What a call may have given back of `value`. */
export const givenBack = (value: Value): Value => ({
  ...value,
  is: NONE,
  from: both(value.is, value.from),
})

/** One value or the other. */
export function join(a: Value, b: Value): Value {
  if (a === b || b === PLAIN) return a
  if (a === PLAIN) return b
  if (b === NOTHING) return a
  if (a === NOTHING) return b
  const one = a.items ?? b.items
  return {
    is: both(a.is, b.is),
    from: both(a.from, b.from),
    // Of one of the two nothing is known: then not that it holds only texts.
    items: a.items && b.items ? join(a.items, b.items) : one === PLAIN ? undefined : one,
    runs: [...both(a.runs, b.runs)],
    shape: [...both(a.shape, b.shape)],
    ...(a.list && b.list ? { list: true } : {}),
  }
}

/** A new list or object that holds these. */
export const holding = (values: readonly Value[]): Value => ({
  ...NOTHING,
  items: values.length > 0 ? values.reduce(join) : undefined,
})

/** A new list, map or set with these in it. */
export const listing = (values: readonly Value[]): Value => ({ ...holding(values), list: true })

/** A part of a value: something it holds, which is a part of the thing itself too. */
export function inside(value: Value): Value {
  const { is, from, items } = value
  if (value === PLAIN || items === PLAIN) return PLAIN
  const part = items ?? NOTHING
  return { ...part, is: both(part.is, is), from: both(part.from, from) }
}

/** Puts a value into an object: `owner.key = value`. */
export function hold(owner: Value, value: Value): void {
  if (owner === NOTHING || owner === PLAIN || owner === value) return
  owner.items = owner.items ? join(owner.items, value) : value === PLAIN ? undefined : value
}

/** Adds what a value is and holds, deep down. Objects may hold each other: a few levels are enough. */
export function addAll(value: Value, out: Set<string>, depth = 0): void {
  for (const thing of value.is) out.add(thing)
  if (value.items && depth < 4) addAll(value.items, out, depth + 1)
}

/** Adds what a value came out of, and what it holds did. */
export function addFrom(value: Value, out: Set<string>, depth = 0): void {
  for (const thing of value.from) out.add(thing)
  if (value.items && depth < 4) addFrom(value.items, out, depth + 1)
}
