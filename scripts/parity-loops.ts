/**
 * Random programs that count in loops, for the comparison of both runtimes (`rust-parity-values.ts`). The Rust build
 * keeps a variable that holds nothing but numbers in another way than one that may hold anything, so these calculate with
 * both, with numbers where the two could differ (`-0`, `NaN`, past 2^53), and leave their loops in every way there is.
 */
import { random } from './parity-programs.ts'

const LITERALS = [
  '0',
  '1',
  '2',
  '3',
  '7',
  '10',
  '(-1)',
  '(-0)',
  '0.5',
  '(-2.5)',
  '1e21',
  '9007199254740991',
]
/** What a program gets, which may be anything. */
const GIVEN = ['d.n', 'd.m', 'd.i', 'd.a', 'd.s', 'd.xs.length', 'd.s.length']
const MATH = [
  'Math.floor',
  'Math.ceil',
  'Math.trunc',
  'Math.abs',
  'Math.round',
  'Math.sign',
  'Number',
]
const ORDER = ['<', '>', '<=', '>=', '===', '!==', '==', '!=']

export class Loops {
  private readonly next: () => number
  private names = 0

  constructor(seed: number) {
    this.next = random(seed)
  }

  private chance(of: number): boolean {
    return this.next() < of
  }

  private pick(from: readonly string[]): string {
    return from[Math.floor(this.next() * from.length)] ?? ''
  }

  private number(vars: readonly string[], depth = 2): string {
    const one = (): string => this.number(vars, depth - 1)
    if (depth === 0 || this.chance(0.3))
      return this.chance(0.7) ? this.pick(vars) : this.pick(this.chance(0.8) ? LITERALS : GIVEN)
    const kind = this.next()
    if (kind < 0.7) return `(${one()} ${this.pick(['+', '-', '*', '/', '%', '%'])} ${one()})`
    if (kind < 0.85) return `${this.pick(MATH)}(${one()})`
    if (kind < 0.9) return `Math.max(${one()}, ${one()})`
    return kind < 0.95 ? `(-(${one()}))` : `(${this.test(vars, depth - 1)} ? ${one()} : ${one()})`
  }

  private test(vars: readonly string[], depth = 1): string {
    const one = (): string => (depth === 0 ? this.compared(vars) : this.test(vars, depth - 1))
    const kind = this.next()
    if (kind < 0.1) return `${one()} && ${one()}`
    if (kind < 0.2) return `(${one()} || ${one()})`
    if (kind < 0.25) return `!(${one()})`
    return kind < 0.3 ? this.number(vars, 1) : this.compared(vars)
  }

  private compared(vars: readonly string[]): string {
    return `${this.number(vars, 1)} ${this.pick(ORDER)} ${this.number(vars, 1)}`
  }

  /** A statement. `loops`: the labels of the loops around it, innermost last. */
  private statement(vars: readonly string[], loops: readonly string[], depth: number): string {
    const inside = (): string => this.statement(vars, loops, depth - 1)
    const kind = this.next()
    if (kind < 0.2)
      return `${this.pick(['a', 'b', 'x'])} ${this.pick(['=', '+=', '-=', '*=', '/=', '%='])} ${this.number(vars)};`
    if (kind < 0.3) return `${this.pick([...vars, 'x'])}${this.pick(['++', '--'])};`
    if (kind < 0.4) return `x = ${this.pick([...GIVEN, ...vars])};`
    if (kind < 0.45) return `x = d.s[${this.pick(vars)}] ?? d.xs[${this.pick(vars)}];`
    if (kind < 0.46) return `x = await later(${this.pick(vars)});`
    if (kind < 0.55 || depth === 0) return `s += ${this.pick([...vars, 'x'])} + ' ';`
    if (kind < 0.7) {
      const to = this.chance(0.3) ? ` ${this.pick(loops)}` : ''
      return `if (${this.test(vars)}) ${this.pick(['break', 'continue'])}${to};`
    }
    if (kind < 0.77) return `if (${this.test(vars)}) { ${inside()} } else { ${inside()} }`
    if (kind < 0.84) {
      const cases = [0, 1].map(
        (n) => `case ${n}: ${inside()} ${this.pick(['break;', 'continue;', ''])}`,
      )
      return `switch (${this.number(vars)} % 3) { ${cases.join(' ')} default: ${inside()} }`
    }
    if (kind < 0.92) {
      const last = this.chance(0.4) ? ` finally { ${inside()} }` : ''
      return `try { ${inside()} if (${this.test(vars)}) throw new Error('e'); ${inside()} } catch (e) { s += e.message; ${inside()} }${last}`
    }
    return this.loop(vars, loops, depth - 1)
  }

  private loop(vars: readonly string[], loops: readonly string[], depth: number): string {
    const [i, j, label] = [`i${++this.names}`, `j${this.names}`, `l${this.names}`]
    const kind = this.next()
    const counts = kind < 0.7
    const inner = counts ? [...vars, i, i, j] : vars
    const body = Array.from({ length: 1 + Math.floor(this.next() * 3) }, () =>
      this.statement(inner, [...loops, label], depth),
    )
    // Each turn of any loop takes one of those that are left, so the program ends.
    const block = `{ left--; if (left < 0) break; ${body.join(' ')} }`
    if (kind >= 0.85) return `${label}: do ${block} while (${this.test(inner)});`
    if (!counts) return `${label}: while (${this.test(inner)}) ${block}`
    const init = `let ${i} = ${this.number(vars, 1)}, ${j} = ${this.pick(LITERALS)}`
    const update = [`${i}++`, `${i} += ${this.pick(LITERALS)}`, `${i}--, ${j}++`, `${j} = ${i}`, '']
    return `${label}: for (${init}; ${this.chance(0.9) ? this.test(inner) : ''}; ${this.pick(update)}) ${block}`
  }

  /** A random program: the body of a function over a value `d`, as those of `parity-programs.ts`. */
  program(): string {
    const [a, b] = [this.pick(LITERALS), this.pick(LITERALS)]
    const start = `let left = 40; let a = ${a}; let b = ${b}; let x = ${this.pick(GIVEN)}; let s = '';`
    const loops = [0, 1].map(() => this.loop(['a', 'b'], [], 2))
    return `${start}\n${loops.join('\n')}\nreturn [left, a, b, x, s]`
  }
}
