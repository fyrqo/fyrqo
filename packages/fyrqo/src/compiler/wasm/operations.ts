/**
 * WebAssembly's operations in Rust. Those of integers wrap around, and a shift takes only the bits of its count that it
 * can use, as the functions of Rust with these names do. `wasm::…` is `crates/fyrqo/src/wasm`.
 */
import type { Kind } from './read.ts'

/** Rust code for a value. */
type Write = (...of: string[]) => string

export interface Operation {
  takes: number
  code: Write
  /** `code` is a `bool`, for which WebAssembly has a number. */
  asks?: true
  /** It can fail, so it is done where it stands. */
  fails?: true
}

const one = (code: (a: string) => string): Operation => ({ takes: 1, code: (a = '') => code(a) })
const two = (code: (a: string, b: string) => string): Operation => ({
  takes: 2,
  code: (a = '', b = '') => code(a, b),
})
const asks = (operation: Operation): Operation => ({ ...operation, asks: true })
const fails = (operation: Operation): Operation => ({ ...operation, fails: true })

const as = (type: string): Operation => one((a) => `(${a} as ${type})`)
const method = (name: string): Operation => one((a) => `${a}.${name}()`)
const infix = (sign: string): Operation => two((a, b) => `(${a} ${sign} ${b})`)
const call = (name: string): Operation => two((a, b) => `wasm::${name}(${a}, ${b})`)

/** The operations of integers: `first` is the number of the one that counts the zeros in front. */
function integers(signed: 'i32' | 'i64', first: number): [number, Operation][] {
  const unsigned = signed === 'i32' ? 'u32' : 'u64'
  const bits = signed === 'i32' ? 31 : 63
  const count = (name: string): Operation => one((a) => `(${a}.${name}() as ${signed})`)
  const wrapping = (name: string): Operation => two((a, b) => `${a}.wrapping_${name}(${b})`)
  const shift = (name: string): Operation => two((a, b) => `${a}.wrapping_${name}(${b} as u32)`)
  const turn = (name: string): Operation => two((a, b) => `${a}.${name}((${b} & ${bits}) as u32)`)
  const divide = (name: string): Operation =>
    fails(two((a, b) => `wasm::${name}::<${signed}>(${a}, ${b})?`))
  return [
    count('leading_zeros'),
    count('trailing_zeros'),
    count('count_ones'),
    wrapping('add'),
    wrapping('sub'),
    wrapping('mul'),
    divide('div'),
    divide('div_u'),
    divide('rem'),
    divide('rem_u'),
    infix('&'),
    infix('|'),
    infix('^'),
    shift('shl'),
    shift('shr'),
    two((a, b) => `((${a} as ${unsigned}).wrapping_shr(${b} as u32) as ${signed})`),
    turn('rotate_left'),
    turn('rotate_right'),
  ].map((operation, i) => [first + i, operation])
}

function comparisons(unsigned: 'u32' | 'u64', first: number): [number, Operation][] {
  const same = (sign: string): Operation => asks(two((a, b) => `${a} ${sign} ${b}`))
  const without = (sign: string): Operation =>
    asks(two((a, b) => `(${a} as ${unsigned}) ${sign} (${b} as ${unsigned})`))
  return [
    asks(one((a) => `${a} == 0`)),
    same('=='),
    same('!='),
    ...['<', '>', '<=', '>='].flatMap((sign) => [same(sign), without(sign)]),
  ].map((operation, i) => [first + i, operation])
}

/** Those of numbers with a point, from the number of `abs` on. */
const floats = (type: 'f32' | 'f64', first: number): [number, Operation][] =>
  [
    method('abs'),
    one((a) => `(-${a})`),
    method('ceil'),
    method('floor'),
    method('trunc'),
    method('round_ties_even'),
    method('sqrt'),
    ...['+', '-', '*', '/'].map(infix),
    ...['min', 'max'].map((name) => two((a, b) => `wasm::${name}::<${type}>(${a}, ${b})`)),
    two((a, b) => `${a}.copysign(${b})`),
  ].map((operation, i): [number, Operation] => [first + i, operation])

const ordered = (first: number): [number, Operation][] =>
  ['==', '!=', '<', '>', '<=', '>='].map((sign, i) => [
    first + i,
    asks(two((a, b) => `${a} ${sign} ${b}`)),
  ])

/** From one type to another, from `0xa7` on. A number that is too large for a whole one fails. */
const conversions: Operation[] = [
  as('i32'),
  ...['i32 as i32', 'u32 as i32', 'i32 as i32', 'u32 as i32'].map(whole),
  as('i64'),
  one((a) => `(${a} as u32 as i64)`),
  ...['i64 as i64', 'u64 as i64', 'i64 as i64', 'u64 as i64'].map(whole),
  as('f32'),
  one((a) => `(${a} as u32 as f32)`),
  as('f32'),
  one((a) => `(${a} as u64 as f32)`),
  as('f32'),
  as('f64'),
  one((a) => `(${a} as u32 as f64)`),
  as('f64'),
  one((a) => `(${a} as u64 as f64)`),
  as('f64'),
  one((a) => `(${a}.to_bits() as i32)`),
  one((a) => `(${a}.to_bits() as i64)`),
  one((a) => `f32::from_bits(${a} as u32)`),
  one((a) => `f64::from_bits(${a} as u64)`),
  as('i8 as i32'),
  as('i16 as i32'),
  as('i8 as i64'),
  as('i16 as i64'),
  as('i32 as i64'),
]

function whole(types: string): Operation {
  const [to = '', as = ''] = types.split(' as ')
  return fails(one((a) => `(wasm::whole::<${to}>(${a} as f64)? as ${as})`))
}

/** The nearest whole number: `i32.trunc_sat_f32_s` and those after it. */
const NEAREST = ['i32', 'u32 as i32', 'i32', 'u32 as i32', 'i64', 'u64 as i64', 'i64', 'u64 as i64']

/** Of 16 bytes, which are one number in Rust. The lane of an operation is its last argument. */
const VECTORS: [number, Operation][] = [
  [0x11, one((a) => `wasm::fourfold(${a} as u32)`)],
  [0x12, one((a) => `wasm::twice(${a} as u64)`)],
  [0x14, one((a) => `wasm::twice(${a}.to_bits())`)],
  [0x23, call('equal_bytes')],
  [0x27, call('greater_bytes')],
  [0x4d, one((a) => `(!${a})`)],
  [0x4e, infix('&')],
  [0x50, infix('|')],
  [0x51, infix('^')],
  [0x5f, one((a) => `wasm::promote(${a})`)],
  [0x64, one((a) => `wasm::bitmask(${a})`)],
  [0x6e, call('add_bytes')],
  [0x77, call('min_bytes')],
  [0xf0, call('add_floats')],
  [0xf1, call('sub_floats')],
  [0xf2, call('mul_floats')],
  [0xf3, call('div_floats')],
]

/** Those that read or change one half of a vector. */
export const HALVES: ReadonlyMap<number, { reads: boolean; float: boolean }> = new Map([
  [0xfd1d, { reads: true, float: false }],
  [0xfd1e, { reads: false, float: false }],
  [0xfd21, { reads: true, float: true }],
  [0xfd22, { reads: false, float: true }],
])

/** The operations that have only values: what they give depends on nothing else, and they change nothing. */
export const OPERATIONS: ReadonlyMap<number, Operation> = new Map([
  ...comparisons('u32', 0x45),
  ...comparisons('u64', 0x50),
  ...ordered(0x5b),
  ...ordered(0x61),
  ...integers('i32', 0x67),
  ...integers('i64', 0x79),
  ...floats('f32', 0x8b),
  ...floats('f64', 0x99),
  ...conversions.map((operation, i): [number, Operation] => [0xa7 + i, operation]),
  ...NEAREST.map((type, i): [number, Operation] => [0xfc00 + i, as(type)]),
  ...VECTORS.map(([op, operation]): [number, Operation] => [0xfd00 + op, operation]),
])

/** What an instruction reads from memory, and as what the program has it. */
export const LOADS: ReadonlyMap<number, { type: string; as?: Kind }> = new Map([
  [0x28, { type: 'i32' }],
  [0x29, { type: 'i64' }],
  [0x2a, { type: 'f32' }],
  [0x2b, { type: 'f64' }],
  [0x2c, { type: 'i8', as: 'i32' }],
  [0x2d, { type: 'u8', as: 'i32' }],
  [0x2e, { type: 'i16', as: 'i32' }],
  [0x2f, { type: 'u16', as: 'i32' }],
  [0x30, { type: 'i8', as: 'i64' }],
  [0x31, { type: 'u8', as: 'i64' }],
  [0x32, { type: 'i16', as: 'i64' }],
  [0x33, { type: 'u16', as: 'i64' }],
  [0x34, { type: 'i32', as: 'i64' }],
  [0x35, { type: 'u32', as: 'i64' }],
  [0xfd00, { type: 'u128' }],
  [0xfd5c, { type: 'u32', as: 'u128' }],
  [0xfd5d, { type: 'u64', as: 'u128' }],
])

/** The type that an instruction writes, of which it takes the lowest bits. */
export const STORES: ReadonlyMap<number, string> = new Map([
  [0x36, 'i32'],
  [0x37, 'i64'],
  [0x38, 'f32'],
  [0x39, 'f64'],
  [0x3a, 'i8'],
  [0x3b, 'i16'],
  [0x3c, 'i8'],
  [0x3d, 'i16'],
  [0x3e, 'i32'],
  [0xfd0b, 'u128'],
])
