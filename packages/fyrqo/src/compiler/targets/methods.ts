/**
 * The methods of JavaScript's strings, arrays, numbers and other values in portable code: what each takes and gives. A
 * method that is not in `METHODS` stops the build. `test/compiler/rust-methods.test.ts` holds this list against the
 * prototypes, and each target has the code of every method (`rust/methods.ts`).
 */
import type { Kind, Known } from './form.ts'

export interface Method {
  /** The kinds that have it. On another value the call throws, as in JavaScript. */
  readonly on: readonly Kind[]
  /** How many arguments are passed on. A call with more stops the build: none is dropped in silence. */
  readonly max: number
  /** What it gives, when that is always one kind. `same`: what it is called on. */
  readonly gives?: Kind | 'same'
  /** It changes the array itself. Portable on an array that nothing else holds: `[...xs].reverse()`. */
  readonly changes?: true
  /** It gives an iterator, which is no value here: portable where it is iterated. */
  readonly iterator?: true
}

const TEXT = ['text'] as const
const LIST = ['list'] as const
const BOTH = ['text', 'list'] as const
const ANY = ['text', 'list', 'number', 'boolean', 'object'] as const

const text = (max: number): Method => ({ on: TEXT, max, gives: 'text' })
/** Whether a string holds another, from a position or up to one. */
const HOLDS: Method = { on: TEXT, max: 2, gives: 'boolean' }
const callback = (gives?: Kind, max = 1): Method => ({ on: LIST, max, ...(gives ? { gives } : {}) })
const ITERATOR: Method = { on: LIST, max: 0, iterator: true }

export const METHODS = {
  at: { on: BOTH, max: 1 },
  charAt: text(1),
  charCodeAt: { on: TEXT, max: 1, gives: 'number' },
  codePointAt: { on: TEXT, max: 1 },
  // `a.concat(b, c)` is `a.concat(b).concat(c)`; with no argument, a copy.
  concat: { on: BOTH, max: Number.POSITIVE_INFINITY, gives: 'same' },
  endsWith: HOLDS,
  entries: ITERATOR,
  every: callback('boolean'),
  filter: callback('list'),
  find: callback(),
  findIndex: callback('number'),
  flat: { on: LIST, max: 0, gives: 'list' },
  flatMap: callback('list'),
  includes: { on: BOTH, max: 2, gives: 'boolean' },
  indexOf: { on: BOTH, max: 2, gives: 'number' },
  join: { on: LIST, max: 1, gives: 'text' },
  keys: ITERATOR,
  lastIndexOf: { on: BOTH, max: 1, gives: 'number' },
  map: callback('list'),
  padEnd: text(2),
  padStart: text(2),
  reduce: callback(undefined, 2),
  repeat: text(1),
  replace: text(2),
  replaceAll: text(2),
  reverse: { on: LIST, max: 0, gives: 'list', changes: true },
  slice: { on: BOTH, max: 2, gives: 'same' },
  some: callback('boolean'),
  split: { on: TEXT, max: 2, gives: 'list' },
  startsWith: HOLDS,
  substring: text(2),
  toFixed: { on: ['number'], max: 1, gives: 'text' },
  toLowerCase: text(0),
  toReversed: { on: LIST, max: 0, gives: 'list' },
  toString: { on: ANY, max: 1, gives: 'text' },
  toUpperCase: text(0),
  trim: text(0),
  trimEnd: text(0),
  trimStart: text(0),
  values: ITERATOR,
  with: { on: LIST, max: 2, gives: 'list' },
} as const satisfies Readonly<Record<string, Method>>

export type MethodName = keyof typeof METHODS

/** Whether `name` is a method in this list, and not only something that every object has. */
export const isMethod = (name: string): name is MethodName => Object.hasOwn(METHODS, name)

/** The entry for `name`. */
export const methodOf = (name: string): Method | undefined =>
  isMethod(name) ? METHODS[name] : undefined

/** Whether a value of which `known` is known has `method`. A field of an object may hide it, so that is checked. */
export const fits = (method: Method, known: Known | undefined): boolean =>
  known !== 'object' && method.on.some((kind) => kind === known)
