/**
 * Programs in portable TypeScript for the comparison of both runtimes (`rust-parity-values.ts`): a call of each method
 * the Rust build knows, on every kind of value, and random programs. One seed always gives the same ones. A program is
 * the body of a function over a value `d`; it answers with what it made, and with `d`, which must not have changed.
 */
import { METHODS } from '../packages/fyrqo/src/compiler/rust/methods.ts'

/**
 * What a hole of a template stands for: a number, text, a list, an object, a condition, something to loop over that
 * may turn out not to be, or any value.
 */
type Kind = 'n' | 't' | 'l' | 'o' | 'b' | 'i' | 'a'

const isKind = (name: string | undefined): name is Kind =>
  name !== undefined && Object.hasOwn(LEAVES, name)

const LEAVES: Record<Kind, string[]> = {
  n: ['d.n', 'd.m', 'd.i', '(0)', '(1)', '(2.5)'],
  t: ['d.s', 'd.t', "''", "'a'", "'a,b'", "' 10 '"],
  l: ['d.xs', 'd.ys', '[]', "[1, 'a', null]"],
  o: ['d.o', 'd.q', '({})', "({ k: 1, x: 'y' })"],
  b: ['d.yes', 'true', 'false'],
  i: ['d.xs', 'd.ys', 'd.s', 'd.a', 'd.b', 'd.missing'],
  a: ['d.a', 'd.b', 'null', 'undefined', 'd.missing'],
}

/** `$n` is an expression of the kind `n`, and `$fb` a callback that gives one of the kind `b`. */
const EXPRESSIONS: Record<Kind, string[]> = {
  n: [
    ...['$n + $n', '$n - $n', '$a - $a', '$n * $a', '$n / $n', '$n % $n', '-$a', '+$a'],
    ...['Math.floor($n)', 'Math.round($n)', 'Math.trunc($n)', 'Math.sign($a)', 'Math.abs($n)'],
    ...['Math.clz32($a)', 'Math.fround($n)', 'Math.imul($n, $a)', 'Math.sqrt($n)'],
    ...['Math.max($n, $a)', 'Math.min($n, $n, $n)', 'Number($a)', '$b ? $n : $n'],
    ...['parseInt($t, 10)', 'parseInt($a)', 'parseFloat($t)', '$l.length', '$t.length'],
    ...['$l.indexOf($a)', '$t.indexOf($t, $n)', '$l.findIndex($fb)', '$l.reduce($r, $n)'],
    ...['$l.lastIndexOf($a)', '$t.lastIndexOf($t)'],
  ],
  t: [
    // The last digits may differ, as between JavaScript engines.
    ...[
      'sin',
      'cos',
      'asin',
      'acos',
      'atan',
      'tanh',
      'asinh',
      'atanh',
      'log',
      'log2',
      'log10',
      'log1p',
    ].map((name) => `Math.${name}($a).toFixed(6)`),
    ...['Math.atan2($n, $a).toFixed(6)', '(Math.hypot() + Math.hypot($n)).toFixed(6)'],
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a template in the program
    ...['$t + $a', '$a + $t', '`${$a}-${$n}`', 'String($a)', 'typeof $a', '$n.toFixed(2)'],
    ...['$t.trim()', '$t.toUpperCase()', '$t.toLowerCase()', '$t.slice($n, $n)', '$t.slice($n)'],
    ...[
      '$t.padStart(4, $t)',
      '$t.padEnd(5)',
      '$t.repeat(2)',
      '$t.replaceAll($t, $t)',
      '$t.replace($t, $t)',
      '$t[0]',
    ],
    ...['$t.substring($n, $n)', '$t.charAt($n)', '$t.trimStart()', '$t.trimEnd()'],
    ...['$l.join($t)', '$l.join()', '$a.toString()', 'JSON.stringify($a)', '$b ? $t : $t'],
  ],
  l: [
    ...['[$a, $a]', '[...$i, $a, ...$i]', '[...$t.trim()]', '$l.map($fa)', '$l.filter($fb)'],
    ...['$l.flatMap($fl)', '$l.slice($n, $n)', '$l.concat($a, $l)', '[...$i].reverse()'],
    ...['$l.flat()', '$l.toReversed()'],
    ...["$t.split(',')", "$t.split(',', 2)", 'Object.keys($o)', 'Object.values($o)'],
    ...['Object.entries($a)', '[...$l.entries()]', '[...$l.keys()]', '$b ? $l : $l'],
  ],
  o: [
    ...['{ k: $a, x: $a }', '{ ...$o, k: $a }', '{ ...$a }', '{ [$t]: $a, 2: $a, 1: $a }'],
    ...['{ $o }', '$b ? $o : $o'].map((code) => code.replace('{ $o }', '{ x: $o, l: $l }')),
  ],
  b: [
    ...['$n < $n', '$a >= $a', '$t < $t', '$a === $a', '$a !== $a', '$a == null', '$a != $n'],
    ...['$a == $t', '!$a', '$b && $b', '$b || $b', '$t.includes($t)', '$l.includes($a)'],
    ...['$t.startsWith($t)', '$t.endsWith($t)', '$l.some($fb)', '$l.every($fb)'],
    ...['Array.isArray($a)', 'Number.isInteger($a)', 'Boolean($a)'],
  ],
  i: ['$l.slice($n)', "$t.split(',')", 'd.xs.concat($a)', 'd.a ?? d.xs', '$l.filter($fb)'],
  a: [
    ...['$n', '$t', '$l', '$o', '$b', '$a.k', '$a?.k', '$o.k', '$o.x.k', '$o?.x?.k', '$o[$t]'],
    ...['$l[$n]', '$a?.[0]', '$a ?? $a', '$a || $a', '$a && $a', '$b ? $a : $a', '$l.find($fb)'],
    ...['$a?.trim().length', '$l[0]?.k?.x', '$a.length'],
  ],
}

/** Statements, and the kinds of the names they declare (`$1`, `$2`…). */
const STATEMENTS: [code: string, ...declares: Kind[]][] = [
  ['const $1 = $a', 'a'],
  ['const $1 = $n', 'n'],
  ['const $1 = await later($a)', 'a'],
  ['let $1 = $a; if ($b) { $1 = $a } else { $1 += $a }', 'a'],
  ['let $1 = $a; $1++; $1 -= $n', 'n'],
  ['let $1 = $a; const $2 = $1++, $3 = -(--$1)', 'n', 'n', 'n'],
  ['let $1 = $a; const $2 = [($1 ??= $a), $n], $3 = ($1 = $a) ? $t : $t', 'a', 'l', 't'],
  ['let $1 = $n; const $2 = () => ($1 += 2) * 3; const $3 = [$2(), $2()]', 'n'],
  [
    'let $1 = $t; const $2 = (x, y = $t) => { if (x) return y; $1 += y; return x }; const $3 = $2($b, $a)',
    't',
  ],
  ["let $1 = ''; for (const $2 of $i) { if ($b) { $1 += String($2) } }", 't'],
  ['let $1 = 0; for (const [$2, $3] of $l.entries()) $1 += $2 + Number($3)', 'n'],
  ['const { k: $1, x: $2 = $a, ...$3 } = $a', 'a', 'a', 'o'],
  ['const [$1, $2 = $a, ...$3] = $i', 'a', 'a', 'l'],
  ['let $1 = 0; switch ($a) { case $a: $1 = 1; break; case $a: $1 = 2; default: $1 += 3 }', 'n'],
  [
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a template in the program
    "let $1 = ''; try { $1 += String($a); if ($b) throw new Error($t) } catch (e) { $1 += `${e.name}: ${e.message === $t}` } finally { $1 += '.' }",
    't',
  ],
  ['if ($b) return $a'],
]

/** Numbers between 0 and 1, the same ones for the same seed (mulberry32). */
export function random(seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export class Programs {
  private readonly next: () => number
  private names = 0

  constructor(seed: number) {
    this.next = random(seed)
  }

  private chance(of: number): boolean {
    return this.next() < of
  }

  private pick<T>(from: readonly [T, ...T[]] | readonly T[]): T {
    const one = from[Math.floor(this.next() * from.length)]
    if (one === undefined) throw new Error('nothing to pick from')
    return one
  }

  /** An expression of a kind, or now and then of any: code gets values it does not expect. */
  private expression(wanted: Kind, depth: number, scope: Record<Kind, string[]>): string {
    // The build itself refuses to loop over what can't be looped over.
    const kind = wanted !== 'i' && this.chance(0.05) ? 'a' : wanted
    if (depth === 0 || this.chance(0.3)) return this.pick([...LEAVES[kind], ...scope[kind]])
    return `(${this.fill(this.pick(EXPRESSIONS[kind]), depth - 1, scope)})`
  }

  private fill(template: string, depth: number, scope: Record<Kind, string[]>): string {
    return template.replace(/\$(r|f?)([ntlobia])?(?!\d|\{)/g, (hole, f: string, kind?: string) => {
      const of = isKind(kind) ? kind : undefined
      if (f === '' && of) return this.expression(of, depth, scope)
      if (f === '') return hole
      // A callback sees the item and its position, a reducer what it has so far too.
      const [item, at, sum] = [`x${++this.names}`, `i${this.names}`, `s${this.names}`]
      const inner = { ...scope, a: [...scope.a, item, item], n: [...scope.n, at] }
      if (of) return `(${item}, ${at}) => ${this.expression(of, depth, inner)}`
      return `(${sum}, ${item}, ${at}) => ${this.expression('a', depth, { ...inner, a: [...inner.a, sum] })}`
    })
  }

  /** A random program. */
  program(): string {
    const scope: Record<Kind, string[]> = { n: [], t: [], l: [], o: [], b: [], i: [], a: [] }
    const lines: string[] = []
    for (let left = 1 + Math.floor(this.next() * 4); left > 0; left--) {
      const [code, ...declares] = this.pick(STATEMENTS)
      const first = this.names
      this.names += 3
      const filled = this.fill(code, 2, scope)
      lines.push(filled.replace(/\$([123])/g, (_, i: string) => `v${first + Number(i)}`))
      for (const [i, kind] of declares.entries()) scope[kind].push(`v${first + i + 1}`)
    }
    const made = Object.values(scope).flat()
    return `${lines.join('\n')}\nreturn [${[...made, this.expression('a', 3, scope), 'd'].join(', ')}]`
  }

  /** What a program gets. Text has no characters outside the Basic Multilingual Plane: Rust can't hold their halves. */
  value(deep = 0): unknown {
    const number = (): unknown =>
      this.pick([
        ...[0, 1, 2, 3, -1, 10, 0.1, 1.005, -2.5, 1e21, 1e-7, 4294967295, 9007199254740991],
        ...['$NaN', '$Infinity', '$-0', Math.floor(this.next() * 100), this.next()],
      ])
    const text = (): string =>
      this.pick(
        [
          '',
          'a',
          'abc',
          ' b ',
          'a,b,,c',
          '10',
          '1e3',
          '0x1F',
          '-',
          'k',
          'x',
          '2',
          '01',
          'aaa',
        ].concat([
          'Straße',
          '\ufeff7',
          '\u2028',
          '"\\\n',
          'ΑΣ',
          'İ',
          'null',
          'NaN',
          '[1,{"k":2}]',
          'é',
        ]),
      )
    const list = (): unknown[] =>
      Array.from({ length: this.next() * 5 }, () => this.value(deep + 1))
    const object = (): object =>
      Object.fromEntries(
        Array.from({ length: this.next() * 4 }, () => [
          this.pick(['k', 'x', 'k', '2', '1', '01', 'length', 'a b', '']),
          this.value(deep + 1),
        ]),
      )
    if (deep === 0)
      return {
        ...{ n: number(), m: number(), i: Math.floor(this.next() * 5) - 1, s: text(), t: text() },
        ...{ xs: list(), ys: list(), o: object(), q: object(), yes: this.chance(0.5) },
        ...{ a: this.value(1), b: this.value(1) },
      }
    const kind = this.next()
    if (deep > 2 || kind < 0.7)
      return this.pick([number(), number(), text(), text(), null, '$undefined', true, false])
    return kind < 0.85 ? list() : object()
  }
}

/** Calls of each method in the compiler's list, on every kind of value, with every number of arguments it takes. */
export function methodCalls(): string[] {
  const calls: string[] = []
  for (const [name, method] of Object.entries(METHODS))
    for (const on of ['d.a', 'd.s', 'd.xs', 'd.n', 'd.o', 'd.yes', 'd.missing']) {
      const value = method.changes ? `[...${on}]` : on
      const lists = method.emit
        ? [
            [],
            ['d.i'],
            ['d.t'],
            ['d.b'],
            ['d.i', 'd.b'],
            ['d.t', 'd.i'],
            ['d.t', 'd.t'],
            ['d.b', 'd.b'],
          ]
        : name === 'reduce'
          ? [['(sum, x, i) => [sum, x, i]', 'd.b']]
          : [['(x, i) => (i > 1 ? x : d.b)'], ['(x) => x'], ['(x) => x.k']]
      for (const list of lists)
        if (list.length <= method.max) {
          const call = `${value}.${name}(${list.join(', ')})`
          calls.push(`return [${method.iterator ? `[...${call}]` : call}, d]`)
        }
    }
  return calls
}
