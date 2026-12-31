/**
 * One WebAssembly function in Rust. Its blocks and loops are the labelled ones of Rust, which have the same rules. What
 * is on its stack becomes an expression, and a variable where it has to be known before something changes.
 */
import { HALVES, LOADS, OPERATIONS, STORES } from './operations.ts'
import {
  type Instruction,
  item,
  NotTranslated,
  Reader,
  type Signature,
  type WasmFunction,
  type WasmModule,
} from './read.ts'

/** A value of the stack. */
interface Item {
  code: string
  /** The locals it reads. */
  reads: ReadonlySet<number>
  /** The same as a `bool`. */
  test?: string
}

interface Block {
  /** `outer`: the function itself. */
  kind: 'outer' | 'block' | 'loop' | 'if'
  label: string
  gives: number
  /** How many items were on the stack when it began. */
  base: number
  /** Which line begins it. */
  line: number
}

const NONE: ReadonlySet<number> = new Set()

/** A list as the values of a Rust tuple, where one alone is no tuple. */
export const tuple = (all: readonly string[]): string =>
  all.length === 1 ? all.join() : `(${all.join(', ')})`

const HOLDS = /^(?:s\d+|-?\d+i(?:32|64))$/

const integer = (value: bigint, type: 'i32' | 'i64'): string => {
  if (value === -(1n << (type === 'i32' ? 31n : 63n))) return `${type}::MIN`
  return value < 0n ? `(${value}${type})` : `${value}${type}`
}

const hex = (value: bigint): string => `0x${value.toString(16)}`

export class Body {
  private readonly lines: string[] = []
  private readonly stack: Item[] = []
  private readonly blocks: Block[] = []
  /** How many names it has given: values that the function may hold at the same time, and blocks. */
  names = 0
  /** Of the blocks that began in code which nothing reaches, and one more for that itself. 0: this is reached. */
  private dead = 0

  constructor(
    private readonly module: WasmModule,
    private readonly fn: WasmFunction,
    /** How the code calls a function, by its number, and one of the table, by its type. */
    private readonly how: { call: (index: number) => string; table: (type: Signature) => string },
  ) {}

  /** The lines of the function. */
  write(): string[] {
    const { from, to, type } = this.fn
    const reader = new Reader(this.module.bytes, from, this.module.types)
    this.blocks.push({ kind: 'outer', label: '', gives: type.gives.length, base: 0, line: 0 })
    while (reader.at < to) this.next(reader.instruction())
    if (this.blocks.length) throw new NotTranslated('a function without an end')
    return this.lines
  }

  private say(line: string): void {
    this.lines.push(line)
  }

  private name(): string {
    return `s${this.names++}`
  }

  private pop(): Item {
    const top = this.stack.pop()
    if (!top) throw new NotTranslated('an empty stack')
    return top
  }

  private popped(count: number): Item[] {
    return this.stack.splice(this.stack.length - count)
  }

  private push(code: string, of: readonly Item[] = [], test?: string): void {
    const reads = of.some((i) => i.reads.size) ? new Set(of.flatMap((i) => [...i.reads])) : NONE
    this.stack.push({ code, reads, ...(test ? { test } : {}) })
  }

  /** Works a value out here. */
  private kept(value: Item): Item {
    if (HOLDS.test(value.code)) return value
    const name = this.name()
    this.say(`let ${name} = ${value.code};`)
    return { code: name, reads: NONE }
  }

  /** The same for those of the stack that `which` names. */
  private keep(which: (value: Item) => boolean = () => true): void {
    for (const [i, value] of this.stack.entries())
      if (which(value)) this.stack[i] = this.kept(value)
  }

  /** Puts names on the stack for what the code before it gives. */
  private named(count: number): string {
    const names = Array.from({ length: count }, () => this.name())
    for (const code of names) this.push(code)
    return tuple(names)
  }

  private top(count: number): string {
    return tuple(this.stack.slice(this.stack.length - count).map(({ code }) => code))
  }

  private test({ code, test }: Item): string {
    return test ?? `${code} != 0`
  }

  private block(depth: number): Block {
    return item(this.blocks, this.blocks.length - 1 - depth)
  }

  /** A jump to a label. Out of a block it takes the values along that the block gives. */
  private jump(depth: number): string {
    const { kind, label, gives } = this.block(depth)
    if (kind === 'outer') return `return Ok(${this.top(gives)});`
    if (kind === 'loop') return `continue '${label};`
    return `break '${label}${gives ? ` ${this.top(gives)}` : ''};`
  }

  /** What follows is not reached. */
  private ends(line: string): void {
    this.say(line)
    this.dead = 1
  }

  private next(instruction: Instruction): void {
    const { op, type } = instruction
    if (this.dead) {
      if (type) this.dead++
      else if (op === 0x0b && this.dead > 1) this.dead--
      else if (op === 0x0b || (op === 0x05 && this.dead === 1)) this.closes(op)
      return
    }
    if (type) this.opens(op, type)
    else if (op === 0x05 || op === 0x0b) this.closes(op)
    else if (!(this.flows(instruction) || this.remembers(instruction) || this.counts(instruction)))
      throw new NotTranslated(`the instruction 0x${op.toString(16)}`)
  }

  private opens(op: number, { takes, gives }: Signature): void {
    const test = op === 0x04 ? this.test(this.pop()) : ''
    this.keep()
    // A loop would get other values each time.
    if (takes.length && op !== 0x02) throw new NotTranslated('a loop with parameters')
    const label = `b${this.names++}`
    const kind = op === 0x02 ? 'block' : op === 0x03 ? 'loop' : 'if'
    const base = this.stack.length - takes.length
    this.blocks.push({ kind, label, gives: gives.length, base, line: this.lines.length })
    const begins = { block: '{', loop: 'loop { m.turn()?;', if: `{ if ${test} {` }[kind]
    this.say(`'${label}: ${begins}`)
  }

  /** `else` and `end`. */
  private closes(op: number): void {
    const block = this.block(0)
    if (!this.dead) {
      const all = this.top(block.gives)
      if (block.kind === 'outer') this.say(`Ok(${all})`)
      else if (block.kind === 'loop') this.say(`break '${block.label} ${all};`)
      else if (block.gives) this.say(all)
    }
    this.dead = 0
    this.stack.length = block.base
    if (op === 0x05) {
      this.say('} else {')
      return
    }
    this.blocks.pop()
    if (block.kind === 'outer') return
    this.say(block.kind === 'if' ? '} };' : '};')
    if (block.gives)
      this.lines[block.line] = `let ${this.named(block.gives)} = ${item(this.lines, block.line)}`
  }

  /** Where the program goes on. */
  private flows({ op, args }: Instruction): boolean {
    switch (op) {
      case 0x00:
        this.ends('return Err(wasm::unreachable());')
        return true
      case 0x01:
        return true
      case 0x0c:
        this.ends(this.jump(item(args, 0)))
        return true
      case 0x0d: {
        const test = this.test(this.pop())
        const depth = item(args, 0)
        // What the block gets stays here too when this does not jump.
        const { kind, gives } = this.block(depth)
        if (kind !== 'loop' && gives) this.keep()
        this.say(`if ${test} { ${this.jump(depth)} }`)
        return true
      }
      case 0x0e: {
        const at = this.pop().code
        const jumps = args.map((depth) => `{ ${this.jump(depth)} }`)
        const arms = jumps.map((jump, i) => `${i === jumps.length - 1 ? '_' : i} => ${jump}`)
        this.ends(`match ${at} { ${arms.join(' ')} }`)
        return true
      }
      case 0x0f:
        this.ends(`return Ok(${this.top(this.fn.type.gives.length)});`)
        return true
      case 0x10: {
        const index = item(args, 0)
        const { imports, functions } = this.module
        const type = imports[index]?.type ?? item(functions, index - imports.length).type
        this.calls(this.how.call(index), type, type.takes.length)
        return true
      }
      case 0x11: {
        const type = item(this.module.types, item(args, 0))
        // After its arguments the stack has the place in the table.
        this.calls(this.how.table(type), type, type.takes.length + 1)
        return true
      }
      default:
        return false
    }
  }

  private calls(name: string, { gives }: Signature, takes: number): void {
    const values = this.popped(takes).map(({ code }) => `, ${code}`)
    // They may read memory that the function changes, but nothing of them is left to work out: each was read at once.
    const line = `${name}(m${values.join('')})?;`
    this.say(gives.length ? `let ${this.named(gives.length)} = ${line}` : line)
  }

  /** Locals and memory. */
  private remembers({ op, args }: Instruction): boolean {
    const [first = 0, offset = 0] = args
    const load = LOADS.get(op)
    if (load) {
      const read = `m.load::<${load.type}>(${this.pop().code}, ${offset})?`
      this.push(load.as ? `(${read} as ${load.as})` : read)
      this.keep()
      return true
    }
    const store = STORES.get(op)
    if (store) {
      const [at, value] = this.popped(2)
      const cuts = op >= 0x3a && op <= 0x3e ? ` as ${store}` : ''
      this.say(`m.store::<${store}>(${at?.code}, ${offset}, ${value?.code}${cuts})?;`)
      return true
    }
    switch (op) {
      case 0x20:
        this.stack.push({ code: `l${first}`, reads: new Set([first]) })
        return true
      case 0x21:
      case 0x22: {
        const value = this.pop()
        this.keep(({ reads }) => reads.has(first))
        this.say(`l${first} = ${value.code};`)
        if (op === 0x22) this.stack.push({ code: `l${first}`, reads: new Set([first]) })
        return true
      }
      case 0x3f:
        this.push('m.pages()')
        this.keep()
        return true
      case 0xfc0a:
      case 0xfc0b: {
        const all = this.popped(3).map(({ code }) => code)
        this.say(`m.${op === 0xfc0a ? 'copy' : 'fill'}(${all.join(', ')})?;`)
        return true
      }
      default:
        return false
    }
  }

  /** Values out of values. */
  private counts({ op, args, value }: Instruction): boolean {
    const operation = OPERATIONS.get(op)
    if (operation) {
      const of = this.popped(operation.takes)
      const code = operation.code(...of.map((i) => i.code))
      if (operation.asks) this.push(`((${code}) as i32)`, of, code)
      else this.push(code, of)
      if (operation.fails) this.keep()
      return true
    }
    // i32x4.extract_lane
    if (op === 0xfd1b) {
      const of = this.popped(1)
      this.push(`(wasm::quarter::<${item(args, 0)}>(${of[0]?.code}) as i32)`, of)
      return true
    }
    const half = HALVES.get(op)
    if (half) {
      const lane = item(args, 0)
      const of = this.popped(half.reads ? 1 : 2)
      const [vector, more] = of.map((i) => i.code)
      const read = `wasm::half::<${lane}>(${vector})`
      if (half.reads) this.push(half.float ? `f64::from_bits(${read})` : `(${read} as i64)`, of)
      else {
        const bits = half.float ? `${more}.to_bits()` : `${more} as u64`
        this.push(`wasm::with_half::<${lane}>(${vector}, ${bits})`, of)
      }
      return true
    }
    switch (op) {
      case 0x1a:
        this.pop()
        return true
      case 0x1b: {
        const of = this.popped(3)
        const [yes, no, asked] = of
        if (!asked) throw new NotTranslated('an empty stack')
        this.push(`(if ${this.test(asked)} { ${yes?.code} } else { ${no?.code} })`, of)
        return true
      }
      case 0x41:
        this.push(integer(value, 'i32'))
        return true
      case 0x42:
        this.push(integer(value, 'i64'))
        return true
      case 0x43:
        this.push(`f32::from_bits(${hex(value)})`)
        return true
      case 0x44:
        this.push(`f64::from_bits(${hex(value)})`)
        return true
      case 0xfd0c:
        this.push(`${hex(value)}u128`)
        return true
      case 0xfd0d: {
        const of = this.popped(2)
        this.push(`wasm::shuffle::<${hex(value)}>(${of.map((i) => i.code).join(', ')})`, of)
        return true
      }
      default:
        return false
    }
  }
}
