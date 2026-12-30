/**
 * What the Rust build makes of each method of `targets/methods.ts`. It does in Rust what it does in JavaScript, also to
 * the value it is called on: `scripts/rust-parity-values.ts` runs each entry on both sides.
 */
import type { Way } from '../targets/form.ts'
import { type Method as Described, METHODS as LIST, type MethodName } from '../targets/methods.ts'

export type { Kind } from '../targets/form.ts'
export { methodOf } from '../targets/methods.ts'

/** The Rust call, on `value`, or with `ref` where the value is an argument. */
type Print = (value: string, args: readonly string[], ref: string) => string

const U = 'fyrqo::Value::Undefined'

const bool = (code: string): string => `fyrqo::Value::Bool(${code})`
const plain =
  (rust: string): Print =>
  (v) =>
    `${v}.${rust}()`
const holds =
  (rust: string): Print =>
  (v, [part = U, at]) =>
    bool(at ? `${v}.${rust}_at(&${part}, &${at})` : `${v}.${rust}(&${part})`)
const pads =
  (rust: string): Print =>
  (v, [length = U, fill = U]) =>
    `${v}.${rust}(&${length}, &${fill})?`
const iterator =
  (rust: string): Print =>
  (_value, _args, ref) =>
    `fyrqo::js::${rust}(${ref})`

/** The methods without a callback. `print.ts` writes a loop for the others. */
const PRINT: Readonly<Record<Exclude<MethodName, Way>, Print>> = {
  at: (v, [at = U]) => `${v}.item_at(&${at})`,
  charAt: (v, [at = U]) => `${v}.char_at(&${at})`,
  charCodeAt: (v, [at = U]) => `${v}.char_code_at(&${at})`,
  codePointAt: (v, [at = U]) => `${v}.code_point_at(&${at})`,
  concat: (v, args) =>
    args.length
      ? args.reduce((all, one) => `${all}.concat(&${one})`, v)
      : `${v}.slice(&${U}, &${U})`,
  endsWith: holds('ends_with'),
  entries: iterator('entries'),
  flat: plain('flat'),
  includes: (v, [what = U, from]) =>
    bool(from ? `${v}.includes_from(&${what}, &${from})` : `${v}.includes(&${what})`),
  indexOf: (v, [what = U, from]) =>
    from ? `${v}.index_of_from(&${what}, &${from})` : `${v}.index_of(&${what})`,
  join: (v, [between = U]) => `${v}.join(&${between})`,
  keys: iterator('keys'),
  lastIndexOf: (v, [what = U]) => `${v}.last_index_of(&${what})`,
  padEnd: pads('try_pad_end'),
  padStart: pads('try_pad_start'),
  repeat: (v, [times = U]) => `${v}.try_repeat(&${times})?`,
  replace: (v, [what = U, by = U]) => `${v}.replace_first(&${what}, &${by})`,
  replaceAll: (v, [what = U, by = U]) => `${v}.replace_all(&${what}, &${by})`,
  reverse: plain('reverse'),
  slice: (v, [start = U, end = U]) => `${v}.slice(&${start}, &${end})`,
  // Throws, where JavaScript gives halves of a character, for an empty separator only known when it runs.
  split: (_value, [by = U, limit = U], ref) => `fyrqo::js::split(${ref}, &${by}, &${limit})?`,
  startsWith: holds('starts_with'),
  substring: (v, [a = U, b = U]) => `${v}.substring(&${a}, &${b})`,
  toFixed: (v, [digits = U]) => `${v}.try_to_fixed(&${digits})?`,
  toLowerCase: plain('to_lower_case'),
  toReversed: plain('reverse'),
  toString: (_value, [radix], ref) =>
    radix ? `fyrqo::js::radix::based(${ref}, &${radix})?` : `fyrqo::js::string(${ref})`,
  toUpperCase: plain('to_upper_case'),
  trim: plain('trim'),
  trimEnd: plain('trim_end'),
  trimStart: plain('trim_start'),
  values: iterator('values'),
  with: (v, [at = U, value = U]) => `${v}.with_item(&${at}, ${value})?`,
}

/** A method with its Rust. One without `emit` takes a callback. */
export interface Method extends Described {
  readonly emit?: Print
}

const printed = new Map<string, Print>(Object.entries(PRINT))

export const METHODS: Readonly<Record<string, Method>> = Object.fromEntries(
  Object.entries<Described>(LIST).map(([name, method]) => {
    const emit = printed.get(name)
    return [name, emit ? { ...method, emit } : method]
  }),
)

/** The entry for `name` with its Rust. */
export const rustMethod = (name: string): Method | undefined =>
  Object.hasOwn(METHODS, name) ? METHODS[name] : undefined
