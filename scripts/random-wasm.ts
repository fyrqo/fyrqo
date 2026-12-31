/**
 * Random WebAssembly modules, for the comparison of what the Rust build makes of them with a real engine
 * (`e2e/random-wasm.test.ts`). They use every instruction that the build translates, with numbers at the edges of their
 * types. Where WebAssembly leaves the bits of a `NaN` open, a program does not look at them.
 */
import { random } from './parity-programs.ts'

type Type = 'i32' | 'i64' | 'f32' | 'f64' | 'v128'
const CODES: Record<Type, number> = { i32: 0x7f, i64: 0x7e, f32: 0x7d, f64: 0x7c, v128: 0x7b }
const TYPES: readonly Type[] = ['i32', 'i64', 'f32', 'f64', 'v128']

const unsigned = (n: number): number[] => (n < 128 ? [n] : [(n & 127) | 128, ...unsigned(n >>> 7)])
function signed(n: bigint): number[] {
  const low = Number(n & 127n)
  const rest = n >> 7n
  return rest === (low & 64 ? -1n : 0n) ? [low] : [low | 128, ...signed(rest)]
}
const list = (items: readonly (readonly number[])[]): number[] => [
  ...unsigned(items.length),
  ...items.flat(),
]
const section = (id: number, items: readonly (readonly number[])[]): number[] => {
  const body = list(items)
  return [id, ...unsigned(body.length), ...body]
}
const text = (value: string): number[] => {
  const bytes = [...new TextEncoder().encode(value)]
  return [...unsigned(bytes.length), ...bytes]
}
const vector = (op: number, ...rest: number[]): number[] => [0xfd, ...unsigned(op), ...rest]
const float = (value: number): number[] => [
  0x44,
  ...new Uint8Array(new Float64Array([value]).buffer),
]
const single = (value: number): number[] => [
  0x43,
  ...new Uint8Array(new Float32Array([value]).buffer),
]

const range = (from: number, to: number): number[] =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i)

/** From two of a type to one of it, from one to one, and from two to an `i32`. */
const TWO = {
  i32: range(0x6a, 0x78),
  i64: range(0x7c, 0x8a),
  f32: range(0x92, 0x97),
  f64: range(0xa0, 0xa5),
}
const ONE = {
  i32: [0x67, 0x68, 0x69, 0xc0, 0xc1],
  i64: [0x79, 0x7a, 0x7b, 0xc2, 0xc3, 0xc4],
  f32: [0x8b, ...range(0x8c, 0x91)],
  f64: [0x99, ...range(0x9a, 0x9f)],
}
const ORDER = {
  i32: range(0x46, 0x4f),
  i64: range(0x51, 0x5a),
  f32: range(0x5b, 0x60),
  f64: range(0x61, 0x66),
}
/** From another type. Those that stop at a number which is too large come seldom enough. */
const FROM: Record<'i32' | 'i64' | 'f32' | 'f64', readonly (readonly [Type, readonly number[]])[]> =
  {
    i32: [
      ['i64', [0xa7]],
      ['f32', [0xfc, 0]],
      ['f32', [0xfc, 1]],
      ['f64', [0xfc, 2]],
      ['f64', [0xfc, 3]],
      ['f64', [0xaa]],
      ['f64', [0xab]],
      ['f32', [0xa8]],
      ['f32', [0xa9]],
      ['i64', [0x50]],
      ['v128', vector(0x64)],
      ...range(0, 3).map((lane) => ['v128', vector(0x1b, lane)] as const),
    ],
    i64: [
      ['i32', [0xac]],
      ['i32', [0xad]],
      ['f32', [0xfc, 4]],
      ['f32', [0xfc, 5]],
      ['f64', [0xfc, 6]],
      ['f64', [0xfc, 7]],
      ['f32', [0xae]],
      ['f32', [0xaf]],
      ['f64', [0xb0]],
      ['f64', [0xb1]],
      ['v128', vector(0x1d, 0)],
      ['v128', vector(0x1d, 1)],
    ],
    f32: [
      ['i32', [0xb2]],
      ['i32', [0xb3]],
      ['i64', [0xb4]],
      ['i64', [0xb5]],
      ['f64', [0xb6]],
      ['i32', [0xbe]],
    ],
    f64: [
      ['i32', [0xb7]],
      ['i32', [0xb8]],
      ['i64', [0xb9]],
      ['i64', [0xba]],
      ['f32', [0xbb]],
      ['i64', [0xbf]],
      ['v128', vector(0x21, 0)],
      ['v128', vector(0x21, 1)],
    ],
  }
/** The instructions that read and write memory. */
const LOAD: Record<Type, readonly (readonly number[])[]> = {
  i32: [[0x28], ...range(0x2c, 0x2f).map((op) => [op])],
  i64: [[0x29], ...range(0x30, 0x35).map((op) => [op])],
  f32: [[0x2a]],
  f64: [[0x2b]],
  v128: [vector(0), vector(0x5c), vector(0x5d)],
}
const STORE: Record<Type, readonly (readonly number[])[]> = {
  i32: [[0x36], [0x3a], [0x3b]],
  i64: [[0x37], [0x3c], [0x3d], [0x3e]],
  f32: [[0x38]],
  f64: [[0x39]],
  v128: [vector(0x0b)],
}

const WHOLE = [0n, 1n, -1n, 2n, 7n, 31n, 64n, 255n, 65_535n, 2n ** 31n - 1n, -(2n ** 31n)]
const LONG = [...WHOLE, 2n ** 53n, 2n ** 63n - 1n, -(2n ** 63n), 0x0123_4567_89ab_cdefn]
const REAL = [0, -0, 1, -1, 0.5, 1.5, 2.5, -2.5, 1e10, -1e19, 2 ** 31, 2 ** 63, 1e300, 5e-324]
const ODD = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]

/** Where the programs have their memory. Duoryn's own data begins after it. */
export const PLACE = 4096
const PLACES = 256
/** The turns that the loops of a function have together. */
const TURNS = 60

interface Made {
  takes: Type[]
  gives: Type[]
  code: number[]
}

class Maker {
  /** The types of the locals: the parameters, some of each type, one of each for a moment, and the turns left. */
  private readonly locals: Type[]
  private readonly spare: Record<Type, number>
  private readonly left: number
  /** What each block around gives when something jumps to it, the innermost one last. A loop takes nothing. */
  private readonly labels: (readonly Type[])[] = []

  constructor(
    private readonly next: () => number,
    private readonly made: readonly Made[],
    private readonly takes: Type[],
    private readonly gives: Type[],
  ) {
    const own = TYPES.flatMap((type) => [type, type])
    this.locals = [...takes, ...own, ...TYPES, 'i32']
    const first = takes.length + own.length
    this.spare = { i32: first, i64: first + 1, f32: first + 2, f64: first + 3, v128: first + 4 }
    this.left = first + 5
  }

  private chance(of: number): boolean {
    return this.next() < of
  }
  private below(most: number): number {
    return Math.floor(this.next() * most)
  }
  private pick<T>(from: readonly T[]): T {
    const found = from[this.below(from.length)]
    if (found === undefined) throw new Error('nothing to pick from')
    return found
  }

  constant(type: Type): number[] {
    if (type === 'i32') return [0x41, ...signed(this.pick(WHOLE))]
    if (type === 'i64') return [0x42, ...signed(this.pick(LONG))]
    if (type === 'v128')
      return vector(0x0c, ...Array.from({ length: 16 }, () => this.pick([0, 1, 127, 128, 255])))
    const value = this.pick(this.chance(0.1) ? ODD : REAL)
    return type === 'f32' ? single(value) : float(value)
  }

  private local(type: Type): number {
    const known = this.locals.slice(0, this.spare.i32).flatMap((t, i) => (t === type ? [i] : []))
    return this.pick(known)
  }

  /** A number whose bits are the same on every engine: 0 in place of `NaN`. */
  private known(type: 'f32' | 'f64', code: readonly number[]): number[] {
    const spare = this.spare[type]
    const get = [0x20, ...unsigned(spare)]
    const same = type === 'f32' ? 0x5b : 0x61
    const zero = type === 'f32' ? single(0) : float(0)
    return [...code, 0x21, ...unsigned(spare), ...get, ...zero, ...get, ...get, same, 0x1b]
  }

  /** The same for both numbers of a vector. */
  private both(code: readonly number[]): number[] {
    const spare = unsigned(this.spare.v128)
    const lane = (i: number): number[] => this.known('f64', [0x20, ...spare, ...vector(0x21, i)])
    return [
      ...code,
      0x21,
      ...spare,
      ...vector(0x0c, ...Array.from({ length: 16 }, () => 0)),
      ...lane(0),
      ...vector(0x22, 0),
      ...lane(1),
      ...vector(0x22, 1),
    ]
  }

  private place(depth: number): number[] {
    // Seldom one that is outside of the memory.
    if (this.chance(0.004)) return [0x41, ...signed(-8n)]
    const inside = [0x41, ...signed(BigInt(PLACES - 1)), 0x71, 0x41, ...signed(BigInt(PLACE)), 0x6a]
    return [...this.value('i32', depth), ...inside]
  }

  /** Code that puts a value of a type on the stack. */
  value(type: Type, depth: number): number[] {
    const kind = this.next()
    if (depth <= 0 || kind < 0.15)
      return this.chance(0.6) ? [0x20, ...unsigned(this.local(type))] : this.constant(type)
    const one = (of: Type): number[] => this.value(of, depth - 1)
    if (kind < 0.22) {
      const local = unsigned(this.local(type))
      return [...one(type), 0x22, ...local]
    }
    if (kind < 0.3) return [...this.place(depth - 1), ...this.pick(LOAD[type]), 0, this.below(9)]
    if (kind < 0.36) return [...one(type), ...one(type), ...one('i32'), 0x1b]
    if (kind < 0.42) {
      this.labels.push([type])
      const then = [...this.steps(depth - 2), ...one(type)]
      const other = [...this.steps(depth - 2), ...one(type)]
      this.labels.pop()
      return [...one('i32'), 0x04, CODES[type], ...then, 0x05, ...other, 0x0b]
    }
    if (kind < 0.46) {
      const found = this.made.flatMap((fn, i) =>
        fn.gives.length === 1 && fn.gives[0] === type ? [{ fn, i }] : [],
      )
      if (found.length) {
        const { fn, i } = this.pick(found)
        return [...fn.takes.flatMap(one), 0x10, ...unsigned(i + 1)]
      }
    }
    if (type === 'v128') return this.vector(depth)
    if (kind < 0.55) return this.from(type, depth)
    if (kind < 0.65) return [...one(type), this.pick(ONE[type])]
    if (type === 'i32' && kind < 0.75) {
      const of = this.pick(['i32', 'i64', 'f32', 'f64'] as const)
      return [...one(of), ...one(of), this.pick(ORDER[of]), ...(this.chance(0.3) ? [0x45] : [])]
    }
    if ((type === 'f32' || type === 'f64') && kind < 0.7)
      return [...one(type), ...this.known(type, one(type)), type === 'f32' ? 0x98 : 0xa6]
    return [...one(type), ...one(type), this.pick(TWO[type])]
  }

  private from(type: 'i32' | 'i64' | 'f32' | 'f64', depth: number): number[] {
    if (type === 'i32' && this.chance(0.1))
      return [...this.known('f32', this.value('f32', depth - 1)), 0xbc]
    if (type === 'i64' && this.chance(0.1))
      return [...this.known('f64', this.value('f64', depth - 1)), 0xbd]
    const [of, op] = this.pick(FROM[type])
    return [...this.value(of, depth - 1), ...op]
  }

  private vector(depth: number): number[] {
    const one = (of: Type): number[] => this.value(of, depth - 1)
    const kind = this.next()
    if (kind < 0.05) return [...one('i32'), ...vector(0x11)]
    if (kind < 0.1) return [...one('i64'), ...vector(0x12)]
    if (kind < 0.2) return [...this.known('f64', one('f64')), ...vector(0x14)]
    if (kind < 0.3) return [...one('v128'), ...one('i64'), ...vector(0x1e, this.below(2))]
    if (kind < 0.35)
      return [...one('v128'), ...this.known('f64', one('f64')), ...vector(0x22, this.below(2))]
    if (kind < 0.4) return [...one('v128'), ...vector(0x4d)]
    if (kind < 0.45) return this.both([...one('v128'), ...vector(0x5f)])
    if (kind < 0.6) {
      const op = this.pick([0xf0, 0xf1, 0xf2, 0xf3])
      return this.both([...one('v128'), ...one('v128'), ...vector(op)])
    }
    if (kind < 0.7) {
      const lanes = Array.from({ length: 16 }, () => this.below(32))
      return [...one('v128'), ...one('v128'), ...vector(0x0d, ...lanes)]
    }
    const op = this.pick([0x23, 0x27, 0x4e, 0x50, 0x51, 0x6e, 0x77])
    return [...one('v128'), ...one('v128'), ...vector(op)]
  }

  /** A few statements. */
  steps(depth: number): number[] {
    if (depth <= 0) return this.set(1)
    return Array.from({ length: 1 + this.below(3) }, () => this.step(depth)).flat()
  }

  private set(depth: number): number[] {
    const type = this.pick(TYPES)
    return [...this.value(type, depth), 0x21, ...unsigned(this.local(type))]
  }

  /** The values that a jump to `label` takes along. */
  private along(label: number, depth: number): number[] {
    const types = this.labels[this.labels.length - 1 - label] ?? []
    return types.flatMap((type) => this.value(type, depth))
  }

  private step(depth: number): number[] {
    const kind = this.next()
    if (kind < 0.35) return this.set(depth)
    if (kind < 0.5) {
      const type = this.pick(TYPES)
      const value =
        type === 'f32' || type === 'f64'
          ? this.known(type, this.value(type, depth - 1))
          : this.value(type, depth - 1)
      return [...this.place(depth - 1), ...value, ...this.pick(STORE[type]), 0, this.below(9)]
    }
    if (kind < 0.56) {
      const [to, from] = [this.place(1), this.place(1)]
      const size = [0x41, ...signed(BigInt(this.below(40)))]
      return this.chance(0.5)
        ? [...to, ...from, ...size, 0xfc, 10, 0, 0]
        : [...to, ...this.value('i32', 1), ...size, 0xfc, 11, 0]
    }
    if (kind < 0.7) return this.block(depth)
    if (kind < 0.82) return this.loop(depth)
    if (kind < 0.9) return this.jump(depth)
    return [...this.value('i32', depth - 1), 0x04, 0x40, ...this.inside([], depth), 0x0b]
  }

  private inside(gives: readonly Type[], depth: number): number[] {
    this.labels.push(gives)
    const code = [...this.steps(depth - 1), ...gives.flatMap((type) => this.value(type, depth - 1))]
    this.labels.pop()
    return code
  }

  private block(depth: number): number[] {
    const type = this.chance(0.5) ? this.pick(TYPES) : undefined
    const code = this.inside(type ? [type] : [], depth)
    if (!type) return [0x02, 0x40, ...code, 0x0b]
    return [0x02, CODES[type], ...code, 0x0b, 0x21, ...unsigned(this.local(type))]
  }

  /** It goes on while some of the function's turns are left, and as long as a value says so. */
  private loop(depth: number): number[] {
    const left = unsigned(this.left)
    this.labels.push([], [])
    const body = [
      ...[0x20, ...left, 0x45, 0x0d, 1],
      ...[0x20, ...left, 0x41, 1, 0x6b, 0x21, ...left],
      ...this.steps(depth - 1),
      ...this.value('i32', depth - 1),
      ...[0x0d, 0],
    ]
    this.labels.splice(-2)
    return [0x02, 0x40, 0x03, 0x40, ...body, 0x0b, 0x0b]
  }

  /** Away from here, perhaps. A jump back to a loop is safe: each turn counts at its start. */
  private jump(depth: number): number[] {
    const kind = this.next()
    const always = kind >= 0.6
    // One without a condition stands in an `if`, so that what follows is reached at times.
    if (always) this.labels.push([])
    const targets = this.labels.map((_, i) => i)
    const typesOf = (label: number): string =>
      String(this.labels[this.labels.length - 1 - label] ?? [])
    const label = this.pick(targets)
    const values = this.along(label, depth - 1)
    let away: number[]
    if (!always)
      away = [
        ...values,
        ...this.value('i32', depth - 1),
        ...[0x0d, ...unsigned(label)],
        ...(this.labels[this.labels.length - 1 - label] ?? []).map(() => 0x1a),
      ]
    else if (kind < 0.7) away = [...values, 0x0c, ...unsigned(label)]
    else if (kind < 0.75) away = [...this.gives.flatMap((type) => this.value(type, 1)), 0x0f]
    else if (kind < 0.76) away = [0x00]
    else {
      const same = targets.filter((other) => typesOf(other) === typesOf(label))
      const table = Array.from({ length: this.below(4) }, () => unsigned(this.pick(same)))
      const at = this.value('i32', depth - 1)
      away = [...values, ...at, 0x0e, ...list(table), ...unsigned(label)]
    }
    if (!always) return away
    this.labels.pop()
    return [...this.value('i32', depth - 1), 0x04, 0x40, ...away, 0x0b]
  }

  whole(): Made {
    this.labels.push(this.gives)
    const start = [0x41, ...signed(BigInt(TURNS)), 0x21, ...unsigned(this.left)]
    const body = [...this.steps(4), ...this.gives.flatMap((type) => this.value(type, 3))]
    const own = this.locals.slice(this.takes.length).map((type) => [1, CODES[type]])
    const code = [...list(own), ...start, ...body, 0x0b]
    return { takes: this.takes, gives: this.gives, code }
  }
}

/** The number of arguments that a program is called with, one after the other. */
export const CASES = 6
/** Where a program writes its results, and where it reads which case it is. */
const RESULTS = 8192
const CASE = 8000

const func = ({ takes, gives }: Pick<Made, 'takes' | 'gives'>): number[] => [
  0x60,
  ...list(takes.map((type) => [CODES[type]])),
  ...list(gives.map((type) => [CODES[type]])),
]
const long = (value: number): number[] => [0x42, ...signed(BigInt(value))]
/** Asks the system: 0 reads the input, 1 writes the output. */
const system = (op: number, place: number, size: number): number[] => [
  ...[op, op, place, size, 0, 0, 0].flatMap(long),
  ...[0x10, 0, 0x1a],
]

/**
 * A module that reads one byte, calls its last function with the arguments of that case, and writes what that gave and
 * the memory. It asks its system for the rest as Duoryn's do: `env.sys`, and `env.memory`.
 */
export function randomWasm(seed: number): Uint8Array<ArrayBuffer> {
  const next = random(seed)
  const some = (most: number): Type[] =>
    Array.from(
      { length: Math.floor(next() * (most + 1)) },
      () => TYPES[Math.floor(next() * 5)] ?? 'i32',
    )
  const made: Made[] = []
  for (let i = 0; i < 3; i++) {
    const gives = some(2)
    made.push(new Maker(next, made, some(3), i < 2 && !gives.length ? ['i64'] : gives).whole())
  }
  const last = made.at(-1)
  if (!last) throw new Error('no function')
  // The arguments and the bits of a number are known: 0 stands for `NaN`.
  const args = new Maker(next, [], [], [])
  const spares: Type[] = ['i32', 'i64', 'f32', 'f64', 'v128']
  const cases = Array.from({ length: CASES }, (_, i) => {
    const results = last.gives.map((type, at) => ({ type, place: RESULTS + 16 * at })).reverse()
    const writes = results.flatMap(({ type, place }) => {
      const local = 2 + spares.indexOf(type)
      const get = [0x20, local]
      const known =
        type === 'f32'
          ? [...get, ...single(0), ...get, ...get, 0x5b, 0x1b]
          : type === 'f64'
            ? [...get, ...float(0), ...get, ...get, 0x61, 0x1b]
            : get
      const store = { i32: [0x36], i64: [0x37], f32: [0x38], f64: [0x39], v128: vector(0x0b) }[type]
      return [0x21, local, 0x41, ...signed(BigInt(place)), ...known, ...store, 0, 0]
    })
    const call = [...last.takes.flatMap((type) => args.constant(type)), 0x10, made.length]
    const asked = [0x41, ...signed(BigInt(CASE)), 0x2d, 0, 0, 0x41, i, 0x46]
    const says = [...system(1, RESULTS, 32), ...system(1, PLACE, PLACES + 32)]
    return [...asked, 0x04, 0x40, ...call, ...writes, ...says, 0x0b]
  })
  const main: Made = {
    takes: ['i64', 'i64'],
    gives: ['i64'],
    code: [
      ...list(spares.map((type) => [1, CODES[type]])),
      ...system(0, CASE, 1),
      ...cases.flat(),
      ...long(0),
      0x0b,
    ],
  }
  const all = [...made, main]
  const sys = func({ takes: Array.from({ length: 7 }, () => 'i64' as const), gives: ['i64'] })
  const env = text('env')
  const memory = [...env, ...text('memory'), 0x02, 0x00, 1]
  const data = Array.from({ length: PLACES }, () => Math.floor(next() * 256))
  return new Uint8Array([
    ...[0, 0x61, 0x73, 0x6d, 1, 0, 0, 0],
    ...section(1, [sys, ...all.map(func)]),
    ...section(2, [[...env, ...text('sys'), 0x00, 0], memory]),
    ...section(
      3,
      all.map((_, i) => unsigned(i + 1)),
    ),
    ...section(7, [[...text('main'), 0x00, ...unsigned(all.length)]]),
    ...section(
      10,
      all.map(({ code }) => [...unsigned(code.length), ...code]),
    ),
    ...section(11, [[0x00, 0x41, ...signed(BigInt(PLACE)), 0x0b, ...unsigned(PLACES), ...data]]),
  ])
}

/** What a case of a module writes on the engine of this process, or `undefined` when it stops. */
export function runWasm(module: WebAssembly.Module, at: number): Uint8Array | undefined {
  const memory = new WebAssembly.Memory({ initial: 193 })
  const said: number[] = []
  const sys = (op: bigint, _: bigint, place: bigint, size: bigint): bigint => {
    const part = new Uint8Array(memory.buffer, Number(place), Number(size))
    if (op === 0n) part[0] = at
    else said.push(...part)
    return size
  }
  const { main } = new WebAssembly.Instance(module, { env: { memory, sys } }).exports
  if (typeof main !== 'function') throw new Error('The module has no main.')
  try {
    main(0n, 0n)
    return new Uint8Array(said)
  } catch (error) {
    if (error instanceof WebAssembly.RuntimeError) return undefined
    throw error
  }
}
