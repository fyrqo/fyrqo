/** Random functions of portable TypeScript, and random values to call them with, for the comparison with Duoryn. */

/** Numbers from 0 up to 1, the same ones for the same seed. */
export function randomOf(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

type Scalar = 'number' | 'string' | 'boolean'
/** A type as the program writes it. */
type T =
  | Scalar
  | 'Item'
  | 'Box'
  | { list: T }
  | { maybe: Scalar | 'Item' | 'Box' | { list: Scalar }; empty: 'null' | 'undefined' }

const written = (type: T): string => {
  if (typeof type === 'string') return type
  if ('list' in type) {
    const of = written(type.list)
    return of.includes('|') ? `(${of})[]` : `${of}[]`
  }
  return `${written(type.maybe)} | ${type.empty}`
}

/** What every program begins with. `Box` holds an `Item`, so patterns and chains have somewhere to go. */
const HEAD = `import { error, notFound } from 'fyrqo/server'
interface Item { id: number; name: string; note?: string; tags: string[]; ok: boolean }
interface Box { item: Item; other: Item | null; sizes: number[]; label?: string }
const LIMIT = 2.5 * 4
const WORDS = ['a', 'é', '🎉 x', '']
const BASE: Item = { id: 7, name: 'base', tags: ['t', 'u'], ok: true }
const SIZES = Object.freeze({ small: 1.5, big: 40, none: 0 })
const clip = (n: number): number => (n > LIMIT ? LIMIT : n)
const rank = (n: number): number => (n === n ? n : 0)
function shown(item: Item | null): string { return item ? \`\${item.name}#\${item.id}\` : 'none' }
function need(n: number): number { if (n < 0) throw new Error(\`below \${n}\`); return n }
function ask(name: string, items: Item[]): Item {
  const found = items.find((item) => item.name === name)
  if (!found) throw notFound(\`no \${name}\`)
  if (!found.ok) throw error(409, 'not ok')
  return found
}
`

/** Functions that give a value or nothing. TypeScript knows what a literal is, and finds a test of it a mistake. */
const MAYBES = (['number', 'string', 'boolean', 'Item'] as const).flatMap((of) =>
  (['null', 'undefined'] as const).map((empty) => {
    const test = { number: 'x > 1', string: "x !== 'a'", boolean: 'x', Item: 'x.ok' }[of]
    return `const ${of}Or${empty} = (x: ${of}): ${of} | ${empty} => (${test} ? x : ${empty})`
  }),
)

/** The same for a value that is there. */
const OPEN = {
  number: ['ZERO', 'ONE', 'HALF', 'BIG', 'MINUS', 'LOST', 'ENDLESS'],
  string: ['EMPTY', 'WORD', 'BLANKS'],
  boolean: ['YES', 'NO'],
} as const
const OPENED = `const ZERO: number = 0, ONE: number = 1, HALF: number = 0.5, BIG: number = 1e21
const MINUS: number = -0, LOST: number = 0 / 0, ENDLESS: number = -1 / 0
const EMPTY: string = '', WORD: string = 'a', BLANKS: string = ' b\\t'
const YES: boolean = true, NO: boolean = false
const item = (x: Item): Item => x
const noneOrundefined = (n: number): undefined => { need(n); return undefined }
const noneOrnull = (n: number): null => { need(n); return null }
`

const FIELDS: Readonly<Record<'Item' | 'Box', readonly (readonly [string, T])[]>> = {
  Item: [
    ['id', 'number'],
    ['name', 'string'],
    ['note', { maybe: 'string', empty: 'undefined' }],
    ['tags', { list: 'string' }],
    ['ok', 'boolean'],
  ],
  Box: [
    ['item', 'Item'],
    ['other', { maybe: 'Item', empty: 'null' }],
    ['sizes', { list: 'number' }],
    ['label', { maybe: 'string', empty: 'undefined' }],
  ],
}

interface Variable {
  name: string
  type: T
  changes: boolean
}

const same = (a: T, b: T): boolean => written(a) === written(b)
const SCALARS: readonly Scalar[] = ['number', 'string', 'boolean']
const NUMBERS = [
  '0',
  '1',
  '2',
  '3',
  '10',
  '0.1',
  '0.5',
  '2.5',
  '1e21',
  '1e-7',
  '100',
  '1234.5678',
  'MINUS',
  'LOST',
  'ENDLESS',
  'HALF',
]
const TEXTS = [
  "''",
  "'a'",
  "' b '",
  "'é'",
  "'🎉 x'",
  "'a,b,,c'",
  "'1'",
  "'\\u00a0n\\n'",
  "'x-y'",
  `'"q"'`,
]

/** What leaves a loop. */
const LOOP = ['break;', 'continue;']

/** An object literal where a statement could stand gets parentheses. */
const alone = (code: string): string => (code.startsWith('{') ? `(${code})` : code)

class Program {
  private n = 0
  private vars: Variable[] = []
  /** What may leave the loop or the turn around a statement. */
  private outs: readonly string[] = []
  constructor(private readonly random: () => number) {}

  private int(below: number): number {
    return Math.floor(this.random() * below)
  }
  private pick<X>(list: readonly X[]): X {
    const one = list[this.int(list.length)]
    if (one === undefined) throw new Error('Nothing to pick from.')
    return one
  }
  private chance(of: number): boolean {
    return this.random() < of
  }
  private name(): string {
    return `${this.pick(['a', 'b', 'x', 'list', 'text', 'sum', '_q', '$n'])}${this.n++}`
  }

  type(depth = 2): T {
    const kind = this.int(depth > 0 ? 9 : 4)
    if (kind < 4) return this.pick([...SCALARS, 'string'])
    if (kind === 4) return 'Item'
    if (kind === 5) return 'Box'
    if (kind < 8)
      return { list: this.type(0) === 'boolean' ? 'Item' : this.pick(['number', 'string']) }
    return {
      maybe: this.pick(['number', 'string', 'boolean', 'Item', { list: 'number' }]),
      empty: this.pick(['null', 'undefined']),
    }
  }

  /** Runs `write` with one more variable in reach, or several. */
  private having(vars: Variable[], write: () => string): string {
    const before = this.vars
    this.vars = [...before, ...vars]
    const code = write()
    this.vars = before
    return code
  }

  /** Runs `write` for code that `outs` may leave. */
  private leaving(outs: readonly string[], write: () => string): string {
    const before = this.outs
    this.outs = outs
    const code = write()
    this.outs = before
    return code
  }

  /** The variables of a type, and the fields of those that are records. */
  private known(type: T): string[] {
    return this.vars.flatMap((v) => {
      if (same(v.type, type)) return [v.name]
      if (v.type !== 'Item' && v.type !== 'Box') return []
      return FIELDS[v.type].flatMap(([name, of]) => (same(of, type) ? [`${v.name}.${name}`] : []))
    })
  }

  private any(depth: number): string {
    return this.of(this.pick(SCALARS), depth)
  }

  /** An expression of the type. */
  of(type: T, depth: number): string {
    const known = this.known(type)
    if (known.length && this.chance(depth > 0 ? 0.35 : 0.8)) return this.pick(known)
    if (depth > 0 && this.chance(0.12))
      return `(${this.of('boolean', depth - 1)} ? ${this.of(type, depth - 1)} : ${this.of(type, depth - 1)})`
    if (typeof type === 'object') {
      return 'list' in type ? this.list(type.list, depth) : this.maybe(type, depth)
    }
    switch (type) {
      case 'number':
        return this.number(depth)
      case 'string':
        return this.string(depth)
      case 'boolean':
        return this.boolean(depth)
      default:
        return this.record(type, depth)
    }
  }

  /** An expression whose value TypeScript does not know before the code runs. */
  private open(type: T, depth: number): string {
    const code = this.of(type, depth)
    if (!/^\(*(['"\d[{!-]|(true|false|null|undefined)\b)/.test(code) || typeof type !== 'string')
      return code
    return type === 'Item' || type === 'Box' ? code : this.pick(OPEN[type])
  }

  private maybe(type: Extract<T, { maybe: unknown }>, depth: number): string {
    const { maybe: of, empty } = type
    if (empty === 'undefined' && depth > 0) {
      const kind = this.int(4)
      if (kind === 0 && typeof of === 'string')
        return `${this.list(of, depth - 1)}[${this.pick(['0', '1', '9'])}]`
      if (kind === 1 && of === 'Item') return this.callback('Item', 'find', depth)
      if (kind === 2 && of === 'string') return `${this.maybeItem(depth)}?.name`
      if (kind === 3 && of === 'number')
        return this.pick([`${this.maybeItem(depth)}?.tags.length`, `${this.maybeItem(depth)}?.id`])
    }
    if (typeof of === 'string' && of !== 'Box' && this.chance(0.7))
      return `${of}Or${empty}(${this.of(of, depth - 1)})`
    if (this.chance(0.3)) return `noneOr${empty}(${this.of('number', depth - 1)})`
    return this.chance(0.3) ? empty : this.of(of, depth - 1)
  }

  private maybeItem(depth: number): string {
    const known = this.known({ maybe: 'Item', empty: 'null' })
    return known.length ? this.pick(known) : this.callback('Item', 'find', depth)
  }

  /** `xs.map((x, i) => …)`: `gives` is the type of what the callback gives. */
  private callback(of: T, way: string, depth: number, gives: T = 'boolean'): string {
    const [item, index] = [this.name(), this.name()]
    const vars: Variable[] = [{ name: item, type: of, changes: false }]
    const counted = this.chance(0.3)
    if (counted) vars.push({ name: index, type: 'number', changes: false })
    const body = this.having(vars, () => this.leaving([], () => this.body(gives, depth - 1)))
    return `${this.list(of, depth - 1)}.${way}((${item}${counted ? `, ${index}` : ''}) => ${body})`
  }

  /** The body of a callback: a value, or a block that ends in one. */
  private body(gives: T, depth: number): string {
    if (depth < 1 || this.chance(0.6)) return alone(this.of(gives, depth))
    return `{ ${this.statements(1, depth, undefined)} ${this.ending(gives, depth)} }`
  }

  /** Statements that end in a `return` on every way. */
  private ending(gives: T, depth: number): string {
    const back = this.chance(0.06)
      ? `throw new Error(${this.of('string', depth)});`
      : `return ${this.of(gives, depth)};`
    if (depth < 1 || this.chance(0.5)) return back
    const test = this.of('boolean', depth - 1)
    return this.chance(0.5)
      ? `if (${test}) { ${this.ending(gives, depth - 1)} } ${back}`
      : `if (${test}) { ${this.ending(gives, depth - 1)} } else { ${this.ending(gives, depth - 1)} }`
  }

  private list(of: T, depth: number): string {
    const known = this.known({ list: of })
    if (known.length && this.chance(0.5)) return this.pick(known)
    if (depth < 1 || this.chance(0.3)) {
      const items = Array.from({ length: 1 + this.int(3) }, () => this.of(of, depth - 1))
      if (known.length && this.chance(0.4)) items.push(`...${this.pick(known)}`)
      return `[${items.join(', ')}]`
    }
    const kind = this.int(of === 'string' ? 10 : of === 'number' ? 9 : 7)
    switch (kind) {
      case 0:
        return this.callback(of, 'filter', depth)
      case 1:
        return this.callback(this.pick(['number', 'string', 'Item']), 'map', depth, of)
      case 2:
        return `${this.list(of, depth - 1)}.slice(${this.pick(['1', '-1', '0, 1', '-2, -1', '1, 9', '0.5', '2, 1'])})`
      case 3:
        return `${this.list(of, depth - 1)}.concat(${this.list(of, depth - 1)}, ${this.of(of, depth - 1)})`
      case 4:
        return `[...${this.list(of, depth - 1)}].reverse()`
      case 5:
        return this.callback(this.pick(['number', 'string', 'Item']), 'flatMap', depth, {
          list: of,
        })
      case 6:
        return this.sorted(of, depth)
      case 7:
        return of === 'number' ? 'Object.values(SIZES)' : `[...${this.of('string', depth - 1)}]`
      case 8:
        return of === 'number' ? this.sorted(of, depth) : 'Object.keys(SIZES)'
      default:
        return `${this.of('string', depth - 1)}.split(${this.pick(["','", "' '", "'a'", "', '"])})`
    }
  }

  /** Without numbers that are none: what a `sort` by those gives depends on the engine. */
  private sorted(of: T, depth: number): string {
    const by: Partial<Record<string, readonly string[]>> = {
      number: ['rank(#)', 'rank(# * 2 - 1)', 'Math.abs(rank(#))', 'rank(#) > 1 ? 1 : 0'],
      string: ["#.split('a').length", "(# === 'a' ? 1 : 0)"],
      Item: ['rank(#.id)', '#.tags.length', '(#.ok ? 0 : 1)', '(#.note ? 1 : -0)'],
    }
    const keys = by[written(of)]
    if (!keys) return `[...${this.list(of, depth - 1)}].reverse()`
    const key = (): string => {
      const code = `(${this.pick(keys)})`
      const sides = [code.replaceAll('#', 'a'), code.replaceAll('#', 'b')]
      return (this.chance(0.5) ? sides : sides.reverse()).join(' - ')
    }
    return `[...${this.list(of, depth - 1)}].sort((a, b) => ${this.chance(0.4) ? `${key()} || ${key()}` : key()})`
  }

  /** JSON of values whose fields the compiler knows. */
  private json(depth: number): string {
    const some = (): string => {
      const type = this.pick(SCALARS)
      const more: readonly T[] = [
        type,
        { list: type },
        { maybe: type, empty: 'null' },
        { maybe: type, empty: 'undefined' },
      ]
      return this.of(this.pick(more), depth)
    }
    if (this.chance(0.4)) return `JSON.stringify(${this.of({ list: this.pick(SCALARS) }, depth)})`
    const inside = this.chance(0.4) ? `, c: [{ d: ${some()} }]` : ''
    return `JSON.stringify({ a: ${some()}, 'b"': ${some()}${inside} })`
  }

  private record(type: 'Item' | 'Box', depth: number): string {
    const known = this.known(type)
    if (type === 'Item' && depth > 0 && this.chance(0.25))
      return this.pick([
        'BASE',
        `ask(${this.of('string', 0)}, ${this.list('Item', depth - 1)})`,
        `(${this.callback('Item', 'find', depth)} ?? BASE)`,
      ])
    if (known.length && this.chance(0.4)) {
      const [name, of] = this.pick(
        FIELDS[type].filter(([key]) => key !== 'note' && key !== 'label'),
      )
      return `{ ...${this.pick(known)}, ${name}: ${this.of(of, depth - 1)} }`
    }
    const fields = FIELDS[type].flatMap(([name, of]) => {
      const open = typeof of === 'object' && 'maybe' in of && of.empty === 'undefined'
      if (depth < 1 && type === 'Box' && name === 'item') return ['item: BASE']
      if (open) return this.chance(0.5) ? [] : [`${name}: ${this.of('string', depth - 1)}`]
      return [`${name}: ${this.of(of, depth - 1)}`]
    })
    return `{ ${fields.join(', ')} }`
  }

  private number(depth: number): string {
    if (depth < 1) return this.pick(NUMBERS)
    const one = () => this.of('number', depth - 1)
    switch (this.int(15)) {
      case 0:
      case 1:
      case 2:
        return `(${one()} ${this.pick(['+', '-', '*', '/', '%'])} ${one()})`
      case 3:
        return `-(${one()})`
      case 4:
        return `Math.${this.pick(['round', 'floor', 'ceil', 'abs', 'trunc', 'sign', 'sqrt'])}(${one()})`
      case 5:
        return `Math.${this.pick(['max', 'min'])}(${one()}, ${one()}, ${one()})`
      case 6:
        return `${this.list(this.pick(SCALARS), depth - 1)}.length`
      case 7:
        return `(${this.of({ maybe: 'number', empty: this.pick(['null', 'undefined']) }, depth - 1)} ?? ${one()})`
      case 8: {
        const [total, item] = [this.name(), this.name()]
        const of = this.pick(['number', 'string', 'Item'] as const)
        const vars: Variable[] = [
          { name: total, type: 'number', changes: false },
          { name: item, type: of, changes: false },
        ]
        const body = this.having(vars, () => this.body('number', depth - 1))
        return `${this.list(of, depth - 1)}.reduce((${total}, ${item}) => ${body}, ${one()})`
      }
      case 9:
        return `${this.list('string', depth - 1)}.indexOf(${this.of('string', depth - 1)})`
      case 10:
        return this.callback(this.pick(['number', 'string', 'Item']), 'findIndex', depth)
      case 11:
        return `clip(${one()})`
      case 12:
        return `need(${one()})`
      case 13:
        return `Number(${this.of('boolean', depth - 1)})`
      default:
        return this.pick(['LIMIT', 'Math.PI', `(${this.open('number', depth - 1)} || ${one()})`])
    }
  }

  private string(depth: number): string {
    if (depth < 1) return this.pick(TEXTS)
    const one = () => this.of('string', depth - 1)
    switch (this.int(15)) {
      case 0:
        return `(${one()} + ${this.any(depth - 1)})`
      case 13:
        return this.json(depth - 1)
      case 1:
      case 2:
        return `\`${this.pick(['', 'a ', 'é'])}\${${this.any(depth - 1)}}${this.pick(['', '-', '"'])}\${${this.any(depth - 1)}}\``
      case 3:
        return `${one()}.trim()`
      case 4:
        return `${this.list(this.pick(SCALARS), depth - 1)}.join(${this.pick(['', "', '", "''"])})`
      case 5:
        return `${one()}.replaceAll(${this.pick(["'a', 'bb'", "' ', ''", "'x', 'é'"])})`
      case 6:
        return `(${this.of('number', depth - 1)}).toFixed(${this.pick(['', '0', '1', '2', '10'])})`
      case 7:
        return `String(${this.pick([this.any(depth - 1), `1 / (${this.of('number', depth - 1)})`])})`
      case 8:
        return `${one()}.repeat(${this.pick(['0', '2'])})`
      case 9:
        return `(${this.open('string', depth - 1)} || ${one()})`
      case 10:
        return `(${this.of({ maybe: 'string', empty: this.pick(['null', 'undefined']) }, depth - 1)} ${this.pick(['??', '||'])} ${one()})`
      case 11:
        return `shown(${this.of({ maybe: 'Item', empty: 'null' }, depth - 1)})`
      case 12:
        return `String(${this.of({ maybe: this.pick(SCALARS), empty: this.pick(['null', 'undefined']) }, depth - 1)})`
      default:
        return `${one()}.concat(${one()})`
    }
  }

  private boolean(depth: number): string {
    if (depth < 1) return this.pick(['true', 'false'])
    const one = () => this.of('boolean', depth - 1)
    switch (this.int(13)) {
      case 0:
      case 1:
        return `(${this.open('number', depth - 1)} ${this.pick(['<', '>', '<=', '>=', '===', '!=='])} ${this.open('number', depth - 1)})`
      case 2:
        return `(${this.open('string', depth - 1)} ${this.pick(['===', '!==', '=='])} ${this.of('string', depth - 1)})`
      case 3:
        return `!${one()}`
      case 4:
        return `(${one()} ${this.pick(['&&', '||', '==='])} ${one()})`.replace(
          /^\((true|false) /,
          '(YES ',
        )
      case 5:
        return `${this.of('string', depth - 1)}.${this.pick(['includes', 'startsWith', 'endsWith'])}(${this.of('string', depth - 1)})`
      case 6: {
        const of = this.pick(['number', 'string'] as const)
        return `${this.list(of, depth - 1)}.includes(${this.of(of, depth - 1)})`
      }
      case 7:
        return this.callback(
          this.pick(['number', 'string', 'Item']),
          this.pick(['some', 'every']),
          depth,
        )
      case 8: {
        const empty = this.pick(['null', 'undefined'] as const)
        const of = this.pick([...SCALARS, 'Item'] as const)
        return `(${this.of({ maybe: of, empty }, depth - 1)} ${this.pick(['===', '!==', '==', '!='])} ${empty})`
      }
      case 9: {
        const of = this.pick(SCALARS)
        const empty = this.pick(['null', 'undefined'] as const)
        return `(${this.of({ maybe: of, empty }, depth - 1)} ${this.pick(['===', '!=='])} ${this.of(of, depth - 1)})`
      }
      case 10:
        return `Boolean(${this.of(this.type(1), depth - 1)})`
      case 11:
        return `Number.isInteger(${this.of('number', depth - 1)})`
      default:
        return `WORDS.includes(${this.of('string', depth - 1)})`
    }
  }

  /** Statements. Their variables stay in reach until the caller takes them back. `gives`: what a `return` gives. */
  statements(count: number, depth: number, gives: T | undefined): string {
    return Array.from({ length: count }, () => this.statement(depth, gives)).join(' ')
  }

  private inside(depth: number, gives: T | undefined): string {
    return this.having([], () => this.statements(1 + this.int(2), depth, gives))
  }

  private statement(depth: number, gives: T | undefined): string {
    const changing = this.vars.filter((v) => v.changes)
    if (this.outs.length && this.chance(0.12))
      return `if (${this.of('boolean', depth)}) ${this.pick(this.outs)}`
    const kind = this.int(depth > 0 ? 16 : 12)
    if (kind < 4 || (kind < 7 && changing.length === 0)) {
      const type = this.type()
      const name = this.name()
      const changes = this.chance(0.5)
      const code = `${changes ? 'let' : 'const'} ${name}: ${written(type)} = ${this.of(type, depth)};`
      this.vars = [...this.vars, { name, type, changes }]
      return code
    }
    if (kind < 7) {
      const { name, type } = this.pick(changing)
      if (type === 'number' && this.chance(0.5))
        return this.pick([
          `${name} += ${this.of(type, depth)};`,
          `${name}++;`,
          `${name} -= ${this.of(type, depth)};`,
        ])
      if (type === 'string' && this.chance(0.5)) return `${name} += ${this.any(depth)};`
      return `${name} = ${this.of(type, depth)};`
    }
    if (kind === 7 && depth > 0) {
      const item = this.name()
      const type = this.pick(['number', 'string', 'Item'] as const)
      const over =
        type === 'string' && this.chance(0.3)
          ? this.of('string', depth - 1)
          : this.list(type, depth - 1)
      const body = this.having([{ name: item, type, changes: false }], () =>
        this.leaving(LOOP, () => this.inside(depth - 1, gives)),
      )
      return `for (const ${item} of ${over}) { ${body} }`
    }
    if (kind > 11 && depth > 0) {
      if (kind === 12) return this.repeated(depth, gives)
      return kind === 13 ? this.turns(depth) : this.tried(depth, gives)
    }
    if (kind === 8 && depth > 0) return this.choose(depth, gives)
    if (kind === 9) return this.pattern(depth)
    if (kind === 10 && gives && this.chance(0.5))
      return `if (${this.of('boolean', depth)}) return ${this.of(gives, depth)};`
    if (kind === 11 && this.chance(0.3))
      return `if (${this.of('boolean', depth)}) throw ${this.pick([`new Error(${this.of('string', depth)})`, `error(400, ${this.of('string', depth)})`])};`
    const empty = this.pick(['null', 'undefined'] as const)
    const name = this.name()
    const type: T = { maybe: this.pick(['number', 'string', 'Item'] as const), empty }
    const start = `const ${name}: ${written(type)} = ${this.of(type, depth)};`
    const test = this.pick([`${name} !== ${empty}`, `${name} != null`, `${name}`])
    const inside = this.having([{ name, type: type.maybe, changes: false }], () =>
      this.inside(depth - 1, gives),
    )
    return `${start} if (${test}) { ${inside} } else { ${this.inside(depth - 1, gives)} }`
  }

  /** A loop that ends, whatever is in it. */
  private repeated(depth: number, gives: T | undefined): string {
    const count = this.name()
    const body = this.having([{ name: count, type: 'number', changes: false }], () =>
      this.leaving(LOOP, () => this.inside(depth - 1, gives)),
    )
    const most = this.pick(['1', '3', '7'])
    const more = this.chance(0.5) ? ` && ${this.of('boolean', depth - 1)}` : ''
    const kind = this.random()
    if (kind < 0.4) {
      const by = this.pick([`${count}++`, `${count} += 2`, `${count}++, ${count} += 0`])
      const inner = kind < 0.1 ? `{ ${count}++; ${body} }` : `{ ${body} }`
      return `for (let ${count} = 0; ${count} < ${most}${more}; ${by}) ${inner}`
    }
    if (kind < 0.5)
      return `let ${count} = 0; do { ${count}++; ${body} } while (${count} < ${most}${more});`
    return kind < 0.8
      ? `let ${count} = 0; while (${count} < ${most}${more}) { ${count}++; ${body} }`
      : `let ${count} = 0; while (true) { ${count} += 1; if (${count} > ${most}) break; ${body} }`
  }

  private turns(depth: number): string {
    const [item, index] = [this.name(), this.name()]
    const type = this.pick(['number', 'string', 'Item'] as const)
    const vars: Variable[] = [
      { name: item, type, changes: false },
      { name: index, type: 'number', changes: false },
    ]
    const body = this.having(vars, () =>
      this.leaving(['return;'], () => this.inside(depth - 1, undefined)),
    )
    return `${this.list(type, depth - 1)}.forEach((${item}, ${index}) => { ${body} });`
  }

  private tried(depth: number, gives: T | undefined): string {
    const risk = this.pick([
      `need(${this.of('number', depth - 1)});`,
      `ask(${this.of('string', 0)}, ${this.list('Item', depth - 1)});`,
      `if (${this.of('boolean', depth - 1)}) throw ${this.pick(["new Error('own')", "error(418, 'tea')", 'notFound()'])};`,
      '',
    ])
    const inside = this.having([], () => {
      const first = this.statements(this.int(2), depth - 1, gives)
      return `${first} ${risk} ${this.statements(this.int(2), depth - 1, gives)}`
    })
    const text = this.vars.find((v) => v.changes && v.type === 'string')?.name
    const says = text
      ? this.pick([
          `${text} += e instanceof Error ? e.message : String(e);`,
          `${text} = (e as Error).message;`,
        ])
      : ''
    const again = this.chance(0.15) ? `if (${this.of('boolean', depth - 1)}) throw e;` : ''
    return `try { ${inside} } catch (e) { ${says} ${again} ${this.inside(depth - 1, gives)} }`
  }

  private choose(depth: number, gives: T | undefined): string {
    const type = this.pick(['number', 'string'] as const)
    const cases = [...new Set([this.of(type, 0), this.of(type, 0), this.of(type, 0)])].map(
      (test) =>
        `case ${test}: ${this.chance(0.25) ? '' : `{ ${this.inside(depth - 1, gives)} break }`}`,
    )
    const other = `default: { ${this.inside(depth - 1, gives)} }`
    return `switch (${this.open(type, depth - 1)}) { ${cases.join(' ')} ${this.chance(0.7) ? other : ''} }`
  }

  private pattern(depth: number): string {
    const [first, second, third] = [this.name(), this.name(), this.name()]
    if (this.chance(0.5)) {
      const code = `const [${first} = ${this.of('string', 0)}, ${second}] = ${this.list('string', depth)}.slice(0);`
      this.vars = [
        ...this.vars,
        { name: first, type: 'string', changes: false },
        { name: second, type: { maybe: 'string', empty: 'undefined' }, changes: false },
      ]
      return code
    }
    const code = `const { id: ${first}, note: ${second} = ${this.of('string', 0)}, tags: [${third}] } = item(${this.of('Item', depth)});`
    this.vars = [
      ...this.vars,
      { name: first, type: 'number', changes: false },
      { name: second, type: 'string', changes: false },
      { name: third, type: { maybe: 'string', empty: 'undefined' }, changes: false },
    ]
    return code
  }

  function(name: string): Omit<Case, 'name' | 'calls'> & { params: T[] } {
    this.vars = []
    const params = Array.from({ length: 1 + this.int(3) }, () => this.type())
    const vars = params.map((type): Variable => ({ name: this.name(), type, changes: false }))
    const gives = this.type()
    const depth = 1 + this.int(3)
    const list = vars.map((v) => `${v.name}: ${written(v.type)}`).join(', ')
    const body = this.having(
      vars,
      () => `${this.statements(this.int(4), depth, gives)} ${this.ending(gives, depth)}`,
    )
    const code = `export function ${name}(${list}): ${written(gives)} { ${body} }`
    const names = vars.map((v) => v.name).join(', ')
    const passes = `export const ${name} = (${list}): ${written(gives)} => other.${name}(${names})`
    return { code, passes, params }
  }

  value(type: T): unknown {
    if (typeof type === 'object') {
      if ('list' in type) return Array.from({ length: this.int(4) }, () => this.value(type.list))
      if (this.chance(0.4)) return type.empty === 'null' ? null : undefined
      return this.value(type.maybe)
    }
    switch (type) {
      case 'number':
        return this.pick([
          0,
          1,
          -1,
          2,
          3,
          0.1,
          0.5,
          -0.5,
          1.005,
          -2.5,
          1e21,
          1e-7,
          2 ** 53,
          1234.5678,
          this.random() * 100,
          this.int(50) - 25,
        ])
      case 'string':
        return this.pick([
          '',
          'a',
          ' b ',
          'é',
          '🎉 x',
          'a,b,,c',
          '1',
          '\u00a0n\n',
          'base',
          `t${this.int(9)}`,
          'x-y',
        ])
      case 'boolean':
        return this.chance(0.5)
      default: {
        const fields = FIELDS[type].map(([name, of]) => [name, this.value(of)] as const)
        return Object.fromEntries(fields.filter(([, value]) => value !== undefined))
      }
    }
  }
}

export interface Case {
  name: string
  code: string
  /** The same function when it stands in another file. */
  passes: string
  /** The arguments of each call. */
  calls: unknown[][]
}

/** A file with `count` random functions, and `calls` calls of each. */
export function randomFile(
  seed: number,
  count: number,
  calls: number,
): { source: string; cases: Case[] } {
  const program = new Program(randomOf(seed))
  const cases = Array.from({ length: count }, (_, i): Case => {
    const { params, ...code } = program.function(`f${i}`)
    const values = Array.from({ length: calls }, () => params.map((type) => program.value(type)))
    return { name: `f${i}`, ...code, calls: values }
  })
  return {
    source: `${HEAD}${OPENED}${MAYBES.join('\n')}\n${cases.map(({ code }) => code).join('\n')}\n`,
    cases,
  }
}

/** Every declaration of `code` for other files. */
const exported = (code: string): string =>
  code.replace(/^(?=(interface|const|function) )/gm, 'export ')

/** The names of the values in `code` that begin a line. */
const declared = (code: string): string[] =>
  [...code.matchAll(/^(?:const|function) (.*)$/gm)].flatMap(([, line = '']) =>
    [...line.matchAll(/(?:^|, )(\w+)(?=: \w+ =|: \w+\[\] =| = |\()/g)].map(([, name = '']) => name),
  )

/**
 * The same functions in several files that import each other: half of them in one of their own, what they share in
 * another one, and all of that through a file which has nothing but `export … from`.
 */
export function inFiles(cases: readonly Case[]): { source: string; more: Record<string, string> } {
  const limit = 'const LIMIT = 2.5 * 4\n'
  const shared = `${HEAD.replace(limit, '')}${OPENED}${MAYBES.join('\n')}\n`
  const names = declared(shared)
  // `clip` goes by another name on its way, and `LIMIT` comes from the file that imports all others.
  const taken = names.map((name) => (name === 'clip' ? 'cut as clip' : name)).join(', ')
  const all = `import { type Box, type Item, ${taken} } from './duo-all.ts'\n`
  const answers = "import { error, notFound } from 'fyrqo/server'\n"
  const isOwn = (_: Case, i: number): boolean => i % 2 === 0
  const away = cases.filter((one, i) => !isOwn(one, i))
  const others = away.map(({ name }) => `${name} as other_${name}`).join(', ')
  const own = cases.map((one, i) =>
    isOwn(one, i) ? one.code : one.passes.replace('other.', 'other_'),
  )
  return {
    source: `${answers}${all}import { ${others} } from './duo-all.ts'\nexport ${limit}${own.join('\n')}\n`,
    more: {
      'duo-shared.ts': `import { LIMIT } from './app.ts'\n${exported(shared)}`,
      'duo-part.ts': `${answers}${all}import { LIMIT } from './app.ts'\n${away.map(({ code }) => code).join('\n')}\n`,
      'duo-all.ts':
        "export * from './duo-shared.ts'\nexport { clip as cut } from './duo-shared.ts'\nexport * from './duo-part.ts'\n",
    },
  }
}
