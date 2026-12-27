/**
 * Regular expressions for the comparison of both runtimes (`rust-parity-values.ts`): a list of hard cases, and random
 * ones on random texts. Both are made of the characters that the two sides could take for something else: emojis (two
 * characters for JavaScript without the flag `u`), letters whose case has three forms, combining marks, line ends.
 */
import { emitModule, PortableError, scanModule } from '../packages/fyrqo/src/compiler/rust/index.ts'
import { random } from './parity-programs.ts'

const LETTERS = ['a', 'b', 'c', 'A', 'B', '1', '0', '_', '-', ',', ' ', '"', '/', '$']
const RARE = [
  ...[
    'k',
    'K',
    '\u212a',
    's',
    'S',
    '\u017f',
    'i',
    'I',
    '\u0130',
    '\u0131',
    'ß',
    '\u1e9e',
    'ς',
    'σ',
    'Σ',
  ],
  ...[
    'é',
    'e\u0301',
    '\u00b5',
    '\u03bc',
    'Å',
    '\u212b',
    '日',
    '\u01c5',
    '\u0345',
    '\u0399',
    '\uffff',
    '\ue000',
  ],
  ...[
    '\n',
    '\r',
    '\u2028',
    '\u2029',
    '\u0085',
    '\t',
    '\u00a0',
    '\ufeff',
    '\u180e',
    '\u200b',
    '\u0000',
  ],
]
const EMOJIS = [
  ...['😀', '😀', '😁', '🙀', '👍🏽', '👨‍👩‍👧', '𝒳', '𐐀', '𐐨', '𞤀', '𞤢'],
  ...['\u{10000}', '\u{100000}', '\u{100400}', '\u{10ffff}'],
]
const CLASSES = [
  ...[
    '.',
    '.',
    '.',
    '\\d',
    '\\w',
    '\\s',
    '\\D',
    '\\W',
    '\\S',
    '[ab]',
    '[^a]',
    '[^,]',
    '[a-c]',
    '[\\s\\S]',
    '[^]',
  ],
  ...[
    '[^\\s,]',
    '[\\w-]',
    '[A-Z]',
    '[^\\w]',
    '[^"]',
    '[\\d_]',
    '[k-t]',
    '[^a-z]',
    '[é-ü]',
    '[Σ-ω]',
    '[^😀]',
    '[😀a]',
  ],
]
/** Halves of emojis. */
const HALVES = [
  '\\ud83d',
  '\\ude00',
  '[\\ud83d]',
  '[^\\ud83d]',
  '[\\ud800-\\udbff]',
  '[\\udc00-\\udfff]',
  '\\udc68',
]
const POINTS = [
  '\\p{L}',
  '\\P{L}',
  '\\p{Lu}',
  '\\p{Emoji}',
  '\\u{1f600}',
  '[😀-😂]',
  '[^\\p{L}]',
  '[𐐀-𐐧]',
  '\\ud83d\\ude00',
]
const COUNTS = [
  '*',
  '+',
  '?',
  '*?',
  '+?',
  '??',
  '{2}',
  '{1,2}',
  '{2,}',
  '{0,3}',
  '{1,2}?',
  '{2,}?',
  '{1}',
]
const TEMPLATES = [
  ...[
    '',
    '-',
    '$1',
    '$2',
    '$&',
    '$$',
    '$`',
    "$'",
    '$<x>',
    '$<y>',
    '$<',
    '$',
    '$0',
    '$01',
    '$10',
    '$12',
    '$00',
    '$3',
  ],
  ...['$1$1', '<$&>', '$x', '$$1', '$<x', '😀'],
]

/** Uses of a regular expression as apps have them. `RE` is it, `W` a text to put in, `d.u` the text. */
const USES = [
  'return RE.test(d.u)',
  'return d.u.search(RE)',
  'const m = d.u.match(RE); return m && [m[0], m[1], m[2], m[3], m.length, m.index]',
  'const m = RE.exec(d.u); if (!m) return null; const [all, ...rest] = m; return [m.index, all, rest]',
  "const [all = '-', a = 'none', b] = d.u.match(RE) ?? []; return [all, a, b, d.u.match(RE)?.[1]]",
  'return d.u.split(RE)',
  'return d.u.split(RE, 3)',
  'return d.u.replace(RE, W)',
  'const w = W; return d.u.replace(RE, w)',
  "return d.u.replace(RE, (all, a, b) => '<' + all + '|' + a + '|' + b + '>')",
  "return d.u.replace(RE, (all) => all.length + '')",
]
const ALL_USES = [
  'return d.u.match(RE)',
  'return d.u.match(RE)?.length ?? 0',
  'return d.u.replaceAll(RE, W)',
  "return d.u.replaceAll(RE, (all, a, b, c, e) => [all, a, b, c, e].join('|'))",
  'let out = []; for (const m of d.u.matchAll(RE)) out = [...out, m[0], m[1], m.index]; return out',
  'let out = []; for (const [all, a, b] of d.u.matchAll(RE)) out = [...out, all, a, b]; return out',
  'return [...d.u.matchAll(RE)].map((m, i) => [i, m.length, m[2]])',
]
const NAMED_USES = [
  'const m = d.u.match(RE); return [m?.groups?.x, m?.groups?.x === undefined]',
  'const m = d.u.match(RE); if (!m) return 0; const { x } = m.groups; return x',
  'const g = d.u.match(RE)?.groups; return [g?.x, g === undefined]',
  "return d.u.replace(RE, '[$<x>$<y>]')",
]

const T =
  "['', 'a', 'ab', 'aab,b', 'a\\nb', 'a\\r\\nb', '😀', 'a😀b', '😀😁', ' a  b ', '2026-12-27', 'K\u212a\u017fs', 'İıiI', '\ufeffx\u0085']"
/** Bodies that must compile. */
export const HARD: readonly string[] = [
  `return ${T}.map((t) => [/^$/.test(t), /^.$/.test(t), /^..$/.test(t), /^.$/u.test(t), /b$/.test(t), /^[^]*$/.test(t)])`,
  `return ${T}.map((t) => [t.search(/b/), t.search(/$/), t.search(/[^a]/), t.search(/\\ude00/), t.search(/\\B/)])`,
  `return ${T}.map((t) => [/k/i.test(t), /k/iu.test(t), /s/i.test(t), /s/iu.test(t), /i/i.test(t), /i/iu.test(t), /\\w/iu.test(t)])`,
  `return ${T}.map((t) => [t.split(/,/), t.split(/(,)|(b)/), t.split(/\\s*/u), t.split(/\\b/), t.split(/$/), t.split(/(?:)/u, 2)])`,
  `return ${T}.map((t) => [t.replace(/^/, '>'), t.replace(/$/g, '<'), t.replace(/\\b/g, '|'), t.replace(/x*/gu, '-'), t.trim().replace(/\\s+/g, ' ')])`,
  `return ${T}.map((t) => [t.match(/a|ab/g), t.match(/ab|a/g), t.match(/a+?/g), t.match(/(a)|b/)?.[1], t.match(/\\s/g), t.match(/.+/gs), t.match(/.+/g)])`,
  `return ${T}.map((t) => { const m = t.match(/(?<y>\\d{4})-(?<m>\\d\\d)-(?<d>\\d\\d)/); return m ? [m.groups.y, m.groups?.m, m[3], m.index] : 'none' })`,
  "return 'John Smith, Ada  Lovelace'.replace(/(\\w+)\\s+(\\w+)/g, '$2 $1 $3 $$ $& $` $\\'')",
  "return ['$1', '$01', '$10', '$11', '$0', '$<a>', '$<b>', '$<a', '$'].map((w) => 'xaby'.replace(/(?<a>a)(b)/, w))",
  "return ['$1', '$01', '$10', '$<a>'].map((w) => 'xaby'.replace(/ab/, w))",
  "return 'a1b22'.replace(/\\d+/g, (n) => Number(n) * 2)",
  "return ['a-b_c d', 'É À', ''].map((t) => t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, ''))",
  "return 'a😀b'.replace(/b/g, (all, at, text) => at + text)",
  'try { return d.none.match(/a/) === null } catch (e) { return e.name }',
  "return [/undefined/.test(undefined), /^null$/.test(null), /1/.test(12), /a,b/.test(['a', 'b'])]",
  "return [undefined, null, 0, 1, -1, 2.9, 'x', '1'].map((n) => 'a,b,c'.split(/,/, n))",
  "return ''.split(/a/).concat(''.split(/a*/u), 'ab'.split(/a*?/u), 'ab'.split(/a*/u), 'A<B>b</B>'.split(/<(\\/)?([^<>]+)>/))",
  "const RE = /(\\d)(\\d)?/; const m = '1'.match(RE); return [m?.[2], m?.[2] === undefined, m?.length]",
  "return new RegExp('^' + 'a\\\\.b' + '$', 'i').test('A.B')",
  "return '\u{100000}a'.match(/[^a]+/g)",
  "return 'aBc'.replace(/[A-Z]/g, (x) => { if (x === 'B') return '_' + x.toLowerCase(); return x })",
  "return ['hello {{ name }}!', '{{a}}{{b}}'].map((t) => t.replace(/{{\\s*(\\w+)\\s*}}/g, (all, key) => ({ name: 'Ada', a: 1 })[key] ?? all))",
]

/** Whether the Rust build takes `body`. */
function compiles(body: string): boolean {
  const code = `export function f(d) {\n${body}\n}`
  try {
    emitModule(scanModule('pattern.ts', 'pattern.ts', code), { resolve: () => undefined })
    return true
  } catch (error) {
    if (error instanceof PortableError) return false
    throw error
  }
}

export class Patterns {
  private readonly next: () => number
  private names = 0
  /** How many bodies the Rust build refused. */
  refused = 0

  constructor(seed: number) {
    this.next = random(seed)
  }

  private chance(of: number): boolean {
    return this.next() < of
  }

  private pick(from: readonly string[]): string {
    return from[Math.floor(this.next() * from.length)] ?? ''
  }

  private letter(): string {
    return this.pick(this.chance(0.65) ? LETTERS : this.chance(0.5) ? RARE : EMOJIS)
  }

  /** A text to look in. */
  text(): string {
    return Array.from({ length: Math.floor(this.next() * 12) }, () => this.letter()).join('')
  }

  private atom(depth: number, whole: boolean): string {
    if (depth > 0 && this.chance(0.35)) {
      const inner = this.choice(depth - 1, whole)
      if (this.chance(0.3)) return `(?:${inner})`
      if (this.chance(0.3) && this.names < 2) return `(?<${'xy'[this.names++]}>${inner})`
      return `(${inner})`
    }
    if (this.chance(0.12)) return this.pick(['^', '$', '\\b', '\\B'])
    if (this.chance(0.4)) return this.pick(CLASSES)
    if (this.chance(0.12)) return this.pick(whole ? POINTS : HALVES)
    return this.letter().replace(/[\\$/]/g, '\\$&')
  }

  private choice(depth: number, whole: boolean): string {
    const row = (): string =>
      Array.from({ length: Math.floor(this.next() * 3) + (this.chance(0.9) ? 1 : 0) }, () => {
        const atom = this.atom(depth, whole)
        return this.chance(0.35) && !/^(\^|\$|\\b)$/i.test(atom) ? atom + this.pick(COUNTS) : atom
      }).join('')
    let all = row()
    while (this.chance(0.2)) all += `|${row()}`
    return all
  }

  private body(): string {
    this.names = 0
    const whole = this.chance(0.35)
    const source = this.choice(2, whole)
    const all = this.chance(0.5)
    const flags = [all ? 'g' : '', this.chance(0.3) ? 'i' : '', this.chance(0.2) ? 's' : '']
    if (whole) flags.push('u')
    if (this.chance(0.1)) flags.push('m')
    const uses = [...USES, ...(all ? ALL_USES : []), ...(this.names > 0 ? NAMED_USES : [])]
    const made = `new RegExp(${JSON.stringify(source)}, '${flags.join('')}')`
    const ends: Record<string, string> = {
      '\n': '\\n',
      '\r': '\\r',
      '\u2028': '\\u2028',
      '\u2029': '\\u2029',
    }
    const literal = `/${source.replace(/[\n\r\u2028\u2029]/g, (end) => ends[end] ?? end)}/${flags.join('')}`
    const written = source === '' || this.chance(0.3) ? made : literal
    const use = this.pick(uses).replaceAll('W', () => JSON.stringify(this.pick(TEMPLATES)))
    return this.chance(0.3) ? `const RE = ${written}; ${use}` : use.replaceAll('RE', () => written)
  }

  /** A use of a random expression that the Rust build takes. */
  program(): string {
    for (;;) {
      const body = this.body()
      if (compiles(body)) return body
      this.refused++
    }
  }
}
