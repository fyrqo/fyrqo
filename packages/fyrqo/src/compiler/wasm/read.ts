/** Reads a WebAssembly module (https://webassembly.github.io/spec/core/binary/): its sections and its instructions. */

/** The types of values, as Rust has them. */
export type Kind = 'i32' | 'i64' | 'f32' | 'f64' | 'u128'

const KINDS: ReadonlyMap<number, Kind> = new Map([
  [0x7f, 'i32'],
  [0x7e, 'i64'],
  [0x7d, 'f32'],
  [0x7c, 'f64'],
  [0x7b, 'u128'],
])

export interface Signature {
  takes: readonly Kind[]
  gives: readonly Kind[]
}

export interface WasmFunction {
  type: Signature
  /** Its parameters come first. */
  locals: readonly Kind[]
  /** Where its instructions are in the module. */
  from: number
  to: number
}

export interface WasmModule {
  bytes: Uint8Array
  types: readonly Signature[]
  /** The functions that the host has, by their numbers, which are those before `functions`. */
  imports: readonly { name: string; type: Signature }[]
  functions: readonly WasmFunction[]
  /** The numbers of the functions that are called through the table, by their places in it. */
  table: ReadonlyMap<number, number>
  data: readonly { at: number; bytes: Uint8Array }[]
  exports: ReadonlyMap<string, number>
  /** With a memory of its own (Duoryn 0.21): the bytes that it begins with, and where the stack ends. */
  own?: { memory: number; top: number }
}

/** One instruction. The numbers of those with a prefix are `0xfc00` and `0xfd00` more than what follows that. */
export interface Instruction {
  op: number
  /** Labels, numbers of functions and locals, places in memory. */
  args: readonly number[]
  /** The value of a constant, and the lanes of a shuffle: as the bits that it has. */
  value: bigint
  /** The type of a block. */
  type?: Signature
}

/** The module has something that is not translated. */
export class NotTranslated extends Error {
  override name = 'NotTranslated'
}

/** An item of a list that a valid module has. */
export function item<T>(list: ArrayLike<T>, at: number): T {
  const found = list[at]
  if (found === undefined) throw new NotTranslated(`there is no ${at} in a list of ${list.length}`)
  return found
}

const BLOCKS = new Set([0x02, 0x03, 0x04])
/** Instructions with one number: branches, calls, locals. */
const ONE = new Set([0x0c, 0x0d, 0x10, 0x20, 0x21, 0x22, 0x3f, 0xfc0b])
const TWO = new Set([0x11, 0xfc0a])
const LANE = { from: 0xfd15, to: 0xfd22 }

const isMemory = (op: number): boolean =>
  (op >= 0x28 && op <= 0x3e) || (op >= 0xfd00 && op <= 0xfd0b) || op === 0xfd5c || op === 0xfd5d

export class Reader {
  constructor(
    private readonly bytes: Uint8Array,
    public at: number,
    private readonly types: readonly Signature[] = [],
  ) {}

  byte(): number {
    return item(this.bytes, this.at++)
  }

  /** A number without a sign, of at most 32 bits. */
  number(): number {
    let all = 0
    for (let scale = 1; ; scale *= 128) {
      const byte = this.byte()
      all += (byte & 127) * scale
      if (byte < 128) return all
    }
  }

  signed(): bigint {
    let all = 0n
    for (let bits = 0n; ; ) {
      const byte = this.byte()
      all |= BigInt(byte & 127) << bits
      bits += 7n
      if (byte < 128) return byte & 64 ? all - (1n << bits) : all
    }
  }

  take(size: number): Uint8Array {
    this.at += size
    if (this.at > this.bytes.length) throw new NotTranslated('the module ends too early')
    return this.bytes.subarray(this.at - size, this.at)
  }

  text(): string {
    return new TextDecoder().decode(this.take(this.number()))
  }

  kind(): Kind {
    const byte = this.byte()
    const kind = KINDS.get(byte)
    if (!kind) throw new NotTranslated(`the type 0x${byte.toString(16)}`)
    return kind
  }

  list<T>(one: () => T): T[] {
    return Array.from({ length: this.number() }, one)
  }

  private bits(size: number): bigint {
    return this.take(size).reduceRight((all, byte) => (all << 8n) | BigInt(byte), 0n)
  }

  private blockType(): Signature {
    const byte = item(this.bytes, this.at)
    if (byte === 0x40 || KINDS.has(byte)) {
      this.at++
      const kind = KINDS.get(byte)
      return { takes: [], gives: kind ? [kind] : [] }
    }
    return item(this.types, Number(this.signed()))
  }

  instruction(): Instruction {
    const first = this.byte()
    const op = first === 0xfc || first === 0xfd ? first * 256 + this.number() : first
    if (BLOCKS.has(op)) return { op, args: [], value: 0n, type: this.blockType() }
    if (op === 0x41 || op === 0x42) return { op, args: [], value: this.signed() }
    if (op === 0x43 || op === 0x44) return { op, args: [], value: this.bits(op === 0x43 ? 4 : 8) }
    if (op === 0xfd0c || op === 0xfd0d) return { op, args: [], value: this.bits(16) }
    let args: number[] = []
    if (op === 0x0e) args = [...this.list(() => this.number()), this.number()]
    else if (TWO.has(op) || isMemory(op)) args = [this.number(), this.number()]
    else if (ONE.has(op)) args = [this.number()]
    else if (op >= LANE.from && op <= LANE.to) args = [this.byte()]
    return { op, args, value: 0n }
  }

  /** A place that is a constant, as the parts of data and of the table have it. */
  offset(): number {
    const { op, value } = this.instruction()
    if (op !== 0x41 || this.byte() !== 0x0b) throw new NotTranslated('a place that is no constant')
    return Number(BigInt.asUintN(32, value))
  }
}

/** The bytes of a page of memory. */
const PAGE = 65_536
/** The part of an address that is its place, in the memory of 256 MiB that `crates/fyrqo/src/wasm` has. */
const MASK = 0x0fff_ffff

/** Sections that say nothing which the Rust needs: names, the size of the table, the number of data parts. */
const LEFT_OUT = new Set([0, 4, 12])

export function readModule(bytes: Uint8Array): WasmModule {
  const types: Signature[] = []
  const imports: { name: string; type: Signature }[] = []
  const own: Signature[] = []
  const functions: WasmFunction[] = []
  const table = new Map<number, number>()
  const data: { at: number; bytes: Uint8Array }[] = []
  const exports = new Map<string, number>()
  const globals: number[] = []
  const places = new Map<string, number>()
  let memory: number | undefined
  const r = new Reader(bytes, 8)
  /** Parts of data and of the table can have forms that need more than their place. */
  const plain = (): void => {
    if (r.number() !== 0) throw new NotTranslated('a part of the module that is not placed at once')
  }
  const sections = new Map<number, () => void>([
    [
      1,
      () => {
        if (r.byte() !== 0x60) throw new NotTranslated('a type that is no function')
        types.push({ takes: r.list(() => r.kind()), gives: r.list(() => r.kind()) })
      },
    ],
    [
      2,
      () => {
        r.text()
        const name = r.text()
        const kind = r.byte()
        if (kind === 0) imports.push({ name, type: item(types, r.number()) })
        else if (kind !== 2) throw new NotTranslated(`the import ${name}`)
        // The limits of the memory: the host has its own.
        else for (let left = r.byte() & 1; left >= 0; left--) r.number()
      },
    ],
    [3, () => own.push(item(types, r.number()))],
    [
      5,
      () => {
        // The most that it can have is what the host gives to every program.
        const most = r.byte() & 1
        memory = r.number() * PAGE
        if (most) r.number()
      },
    ],
    [
      6,
      () => {
        r.kind()
        if (r.byte() !== 0) throw new NotTranslated('a global that changes')
        globals.push(r.offset())
      },
    ],
    [
      7,
      () => {
        const name = r.text()
        const kind = r.byte()
        const at = r.number()
        if (kind === 0) exports.set(name, at)
        if (kind === 3) places.set(name, item(globals, at))
      },
    ],
    [
      9,
      () => {
        plain()
        const at = r.offset()
        for (const [i, index] of r.list(() => r.number()).entries()) table.set(at + i, index)
      },
    ],
    [
      10,
      () => {
        const size = r.number()
        const to = r.at + size
        const type = item(own, functions.length)
        const locals = r.list(() => {
          const count = r.number()
          return Array.from<Kind>({ length: count }).fill(r.kind())
        })
        functions.push({ type, locals: [...type.takes, ...locals.flat()], from: r.at, to })
        r.at = to
      },
    ],
    [
      11,
      () => {
        plain()
        const at = r.offset()
        data.push({ at, bytes: r.take(r.number()) })
      },
    ],
  ])
  while (r.at < bytes.length) {
    const id = r.byte()
    const size = r.number()
    const end = r.at + size
    const read = sections.get(id)
    if (read) r.list(read)
    else if (!LEFT_OUT.has(id)) throw new NotTranslated(`the section ${id}`)
    r.at = end
  }
  const module = { bytes, types, imports, functions, table, data, exports }
  if (memory === undefined) return module
  const top = places.get('top')
  if (top === undefined || places.get('mask') !== MASK)
    throw new NotTranslated('this kind of memory')
  return { ...module, own: { memory, top } }
}
