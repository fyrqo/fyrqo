/**
 * The methods of JavaScript's strings, arrays, numbers and other values in portable code: what the Rust build makes
 * of each. A method that is not in `METHODS` stops the build. One that is does in Rust what it does in JavaScript,
 * also to the value it is called on: `test/compiler/rust-methods.test.ts` holds this list against the prototypes, and
 * `scripts/rust-parity-values.ts` runs each entry on both sides.
 */

/** The kinds of value methods belong to (`fyrqo::js::kind`). */
export type Kind = 'text' | 'list' | 'number' | 'boolean' | 'object'

export interface Method {
  /** The kinds that have it. On another value the call throws, as in JavaScript. */
  readonly on: readonly Kind[]
  /** How many arguments the Rust build passes on. A call with more stops the build: none is dropped in silence. */
  readonly max: number
  /** What it gives, when that is always one kind. `same`: what it is called on. */
  readonly gives?: Kind | 'same'
  /**
   * The Rust call, on `value`, or with `ref` where the value is an argument. Without one the method takes a callback,
   * and `Emitter.callbackMethod` writes its loop.
   */
  readonly emit?: (value: string, args: readonly string[], ref: string) => string
  /** It changes the array itself. Portable on an array that nothing else holds: `[...xs].reverse()`. */
  readonly changes?: true
  /** It gives an iterator, which is no value here: portable where it is iterated. */
  readonly iterator?: true
}

const U = 'fyrqo::Value::Undefined'
const TEXT = ['text'] as const
const LIST = ['list'] as const
const BOTH = ['text', 'list'] as const
const ANY = ['text', 'list', 'number', 'boolean', 'object'] as const

const bool = (code: string): string => `fyrqo::Value::Bool(${code})`
/** A method on a string without arguments that gives one. */
const text = (rust: string): Method => ({
  on: TEXT,
  max: 0,
  gives: 'text',
  emit: (v) => `${v}.${rust}()`,
})
/** Whether a string holds another, from a position or up to one. */
const holds = (rust: string): Method => ({
  on: TEXT,
  max: 2,
  gives: 'boolean',
  emit: (v, [part = U, at]) =>
    bool(at ? `${v}.${rust}_at(&${part}, &${at})` : `${v}.${rust}(&${part})`),
})
const pads = (rust: string): Method => ({
  on: TEXT,
  max: 2,
  gives: 'text',
  emit: (v, [length = U, fill = U]) => `${v}.${rust}(&${length}, &${fill})?`,
})
const callback = (gives?: Kind, max = 1): Method => ({ on: LIST, max, ...(gives ? { gives } : {}) })
const iterator = (rust: string): Method => ({
  on: LIST,
  max: 0,
  iterator: true,
  emit: (_value, _args, ref) => `fyrqo::js::${rust}(${ref})`,
})

export const METHODS: Readonly<Record<string, Method>> = {
  // `a.concat(b, c)` is `a.concat(b).concat(c)`; with no argument, a copy.
  concat: {
    on: BOTH,
    max: Number.POSITIVE_INFINITY,
    gives: 'same',
    emit: (v, args) =>
      args.length
        ? args.reduce((all, one) => `${all}.concat(&${one})`, v)
        : `${v}.slice(&${U}, &${U})`,
  },
  endsWith: holds('ends_with'),
  entries: iterator('entries'),
  every: callback('boolean'),
  filter: callback('list'),
  find: callback(),
  findIndex: callback('number'),
  flatMap: callback('list'),
  includes: {
    on: BOTH,
    max: 2,
    gives: 'boolean',
    emit: (v, [what = U, from]) =>
      bool(from ? `${v}.includes_from(&${what}, &${from})` : `${v}.includes(&${what})`),
  },
  indexOf: {
    on: BOTH,
    max: 2,
    gives: 'number',
    emit: (v, [what = U, from]) =>
      from ? `${v}.index_of_from(&${what}, &${from})` : `${v}.index_of(&${what})`,
  },
  join: {
    on: LIST,
    max: 1,
    gives: 'text',
    emit: (v, [between = U]) => `${v}.join(&${between})`,
  },
  keys: iterator('keys'),
  map: callback('list'),
  padEnd: pads('try_pad_end'),
  padStart: pads('try_pad_start'),
  reduce: callback(undefined, 2),
  repeat: {
    on: TEXT,
    max: 1,
    gives: 'text',
    emit: (v, [times = U]) => `${v}.try_repeat(&${times})?`,
  },
  replaceAll: {
    on: TEXT,
    max: 2,
    gives: 'text',
    emit: (v, [what = U, by = U]) => `${v}.replace_all(&${what}, &${by})`,
  },
  reverse: { on: LIST, max: 0, gives: 'list', changes: true, emit: (v) => `${v}.reverse()` },
  slice: {
    on: BOTH,
    max: 2,
    gives: 'same',
    emit: (v, [start = U, end = U]) => `${v}.slice(&${start}, &${end})`,
  },
  some: callback('boolean'),
  // Throws, where JavaScript gives halves of a character, for an empty separator only known when it runs.
  split: {
    on: TEXT,
    max: 2,
    gives: 'list',
    emit: (_value, [by = U, limit = U], ref) => `fyrqo::js::split(${ref}, &${by}, &${limit})?`,
  },
  startsWith: holds('starts_with'),
  toFixed: {
    on: ['number'],
    max: 1,
    gives: 'text',
    emit: (v, [digits = U]) => `${v}.try_to_fixed(&${digits})?`,
  },
  toLowerCase: text('to_lower_case'),
  toString: {
    on: ANY,
    max: 0,
    gives: 'text',
    emit: (_value, _args, ref) => `fyrqo::js::string(${ref})`,
  } satisfies Method,
  toUpperCase: text('to_upper_case'),
  trim: text('trim'),
  values: iterator('values'),
}

/** The entry for `name`, not for what every object has by that name. */
export const methodOf = (name: string): Method | undefined =>
  Object.hasOwn(METHODS, name) ? METHODS[name] : undefined

const itself = (instead: string): string =>
  `it changes the array itself, which the Rust build does not do. Make a new array: ${instead}.`

/** What to write instead of a method that is not portable. */
const INSTEAD: Readonly<Record<string, string>> = {
  at: 'read an item by its index: `xs[0]`, `xs[xs.length - 1]`.',
  charAt: 'read a character by its index: `text[0]`.',
  copyWithin: itself('`[...xs.slice(0, i), ...]`'),
  fill: itself('`xs.map(() => value)`'),
  findLast: 'search the reversed copy: `[...xs].reverse().find(…)`.',
  flat: 'use `xs.flatMap((x) => x)`.',
  forEach: 'use `for (const x of xs) { … }`.',
  getAll:
    'the Rust server keeps the first value of each name, so give every field a name of its own.',
  has: 'ask for the value: `form.get(name) !== null`, `xs.includes(x)`.',
  hasOwnProperty: 'ask for the key: `Object.keys(o).includes(key)`.',
  pop: itself('`xs.slice(0, -1)`, and read the last item as `xs[xs.length - 1]`'),
  push: itself('`xs = [...xs, item]`'),
  reduceRight: 'reduce the reversed copy: `[...xs].reverse().reduce(…)`.',
  replace: 'use `replaceAll`, or `split` and `slice` for the first match only.',
  shift: itself('`xs.slice(1)`, and read the first item as `xs[0]`'),
  sort: 'sort in the query that reads the data, or in a `rust:` function.',
  splice: itself('`[...xs.slice(0, i), ...xs.slice(i + 1)]`'),
  substring: 'use `slice`.',
  substr: 'use `slice`.',
  toLocaleDateString: 'use `date()` of `fyrqo/fmt`.',
  toLocaleString: 'use `number()` or `date()` of `fyrqo/fmt`.',
  toReversed: 'use `[...xs].reverse()`.',
  toSorted: 'sort in the query that reads the data, or in a `rust:` function.',
  toSpliced: 'use `[...xs.slice(0, i), ...xs.slice(i + 1)]`.',
  trimEnd: 'use `trim`.',
  trimStart: 'use `trim`.',
  unshift: itself('`xs = [item, ...xs]`'),
  with: 'use `xs.map((x, at) => (at === i ? item : x))`.',
}

/** Why the method `name` stops the build. */
export const notPortableMethod = (name: string): string =>
  Object.hasOwn(INSTEAD, name)
    ? `\`.${name}()\` is not portable: ${INSTEAD[name]}`
    : `\`.${name}()\` is not portable.`

/** Members JavaScript gives every value, and Rust none. */
const INHERITED = new Set([
  '__proto__',
  'constructor',
  'hasOwnProperty',
  'isPrototypeOf',
  'propertyIsEnumerable',
  'toLocaleString',
  'toString',
  'valueOf',
])

/** Why `value.name` can't be read, when JavaScript has a function there and Rust nothing. */
export const inherited = (name: string): string | undefined =>
  INHERITED.has(name)
    ? `\`${name}\` is there on every value in JavaScript, and not in portable code, which reads the fields a value has of its own.`
    : undefined
