import { describe, expect, test } from 'bun:test'
import { emitModule, PortableError, scanModule } from '../../src/compiler/rust/index.ts'
import { type Looks, translate, Unmatched } from '../../src/compiler/rust/patterns.ts'

const compile = (source: string): string => {
  try {
    return emitModule(scanModule('/app/src/m.ts', 'src/m.ts', source), { resolve: () => undefined })
  } catch (error) {
    if (error instanceof PortableError) return `refused: ${error.reason}`
    throw error
  }
}

/** The Rust of the statements of a function, or why there is none. */
const rustOf = (body: string): string => compile(`export function f(text, k) {\n${body}\n}`)

const ALL: Looks = { groups: true, pieces: true, between: true, all: true }
const ONE: Looks = { groups: true, pieces: true }

/** The pattern in Rust, or why there is none. */
const inRust = (pattern: RegExp, looks: Looks = {}): string => {
  try {
    return translate(pattern.source, pattern.flags, looks).rust
  } catch (error) {
    if (error instanceof Unmatched) return `refused: ${error.message}`
    throw error
  }
}

describe('a pattern has the characters that JavaScript gives it', () => {
  test('its classes are written out', () => {
    expect(inRust(/^\d+$/)).toBe('^[0-9]+$')
    expect(inRust(/\w/)).toBe('[0-9A-Z_a-z]')
    expect(inRust(/\s/)).toContain('\\x{FEFF}')
    expect(inRust(/\ba/)).toBe('(?-u:\\b)a')
    expect(inRust(/k/i)).toBe('[Kk]')
    expect(inRust(/k/iu)).toBe('[Kk\\x{212A}]')
    expect(inRust(/s/iu)).toBe('[Ss\\x{17F}]')
    expect(inRust(/\u{1f600}|\ud83d\ude01/u)).toBe('\\x{1F600}|\\x{1F601}')
    expect(inRust(/(?<year>\d)-(?:a|b)??/, ONE)).toBe('([0-9])\\x{2D}(?:a|b)??')
    // A use that does not look at them has no groups.
    expect(inRust(/(a)(?<b>b)/)).toBe('(?:a)(?:b)')
  })

  test('patterns that apps have are found with their groups, in any text', () => {
    for (const pattern of [
      /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
      /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/,
      /[^a-z0-9]+/gi,
      /^-+|-+$/g,
      /\s+/g,
      /\{\{\s*(\w+)\s*\}\}/g,
      /"([^"\\]*)"/g,
      /<[^>]*>/g,
      /<b>(.*?)<\/b>/gs,
      /^([^:]+):\s*(.*)$/,
      /\r?\n/g,
      /[&<>"']/g,
      /\B(?:\d{3})+$/u,
      /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i,
      /^\/users\/([^/]+)\/?$/,
      /([a-z])([A-Z])/g,
      /\$\{(\w+)\}/g,
      /^[\p{L}\p{M} '-]{1,50}$/u,
      /^.{1,20}/u,
    ])
      expect([pattern, inRust(pattern, ALL)]).toEqual([
        pattern,
        expect.not.stringContaining('refused'),
      ])
  })

  test('one that can tell an emoji from its halves reads both', () => {
    const halves = (pattern: RegExp, looks: Looks = {}): boolean =>
      translate(pattern.source, pattern.flags, looks).halves
    for (const pattern of [/^.$/, /^.{1,20}$/, /\ude00/, /[^a]b?[^a]/, /\B/])
      expect([pattern, halves(pattern)]).toEqual([pattern, true])
    for (const pattern of [/^.$/u, /a/, /\s*,\s*/, /[😀]/u])
      expect([pattern, halves(pattern)]).toEqual([pattern, false])
    expect(inRust(/[^,]/)).toBe(
      '[\\x{0}-\\x{2B}\\x{2D}-\\x{D7FF}\\x{E000}-\\x{FFFF}\\x{100000}-\\x{1007FF}]',
    )
  })

  test('where it would give or leave half of an emoji, it is refused', () => {
    for (const [pattern, looks] of [
      [/./, ONE],
      [/^.{1,20}/, ONE],
      [/(.+)(.+)/, ONE],
      [/^(.)/, ONE],
      [/.+?/, ONE],
      [/\ud83d/, ONE],
      [/x*/g, ALL],
      [/(?:)/g, ALL],
      [/\B/g, ALL],
    ] as const)
      expect([pattern, inRust(pattern, looks)]).toEqual([
        pattern,
        expect.stringContaining('in the middle of an emoji'),
      ])
    // What does not look at the text may.
    expect(inRust(/^.{1,20}$/)).not.toContain('refused')
  })

  test('what the runtime has no equal of is refused', () => {
    for (const [pattern, why] of [
      ['(?=a)', 'look ahead'],
      ['(?<!a)b', 'look ahead'],
      ['(a)\\1', 'reference'],
      ['(?<n>a)\\k<n>', 'reference'],
      ['(?:a?)*', 'may be empty'],
      ['(?:(a)|b)+', 'not every round'],
      ['a{0}', 'zero times'],
      ['[]', 'without any character'],
      ['\\012', '\\012'],
      ['(?:a{1,100}){1,100}', 'too large'],
      ['('.repeat(30) + 'a' + ')'.repeat(30), 'too large'],
      ['(', 'a mistake'],
    ] as const) {
      let said = ''
      try {
        translate(pattern, '', ONE)
      } catch (error) {
        said = String(error)
      }
      expect([pattern, said]).toEqual([pattern, expect.stringContaining(why)])
    }
    for (const flag of ['v', 'y', 'd'])
      expect(() => translate('a', flag, {})).toThrow(`the flag \`${flag}\``)
    expect(() => translate('^a', 'm', {})).toThrow('go over the lines')
    expect(() => translate('\\ba', 'iu', {})).toThrow('with the flags `iu`')
    expect(translate('a', 'gm', {}).rust).toBe('a')
  })
})

describe('where code uses an expression', () => {
  test('each use has its own, made once', () => {
    for (const [body, call] of [
      ['return /a/.test(text)', '__P.test(&v_text)'],
      ['return text.search(/a/)', '__P.search(v_text.on('],
      ['return text.match(/a/g)', '__P.list(v_text.on('],
      ['return text.split(/,/, 2)', '__P.split(v_text.on('],
      ["return text.replace(/a/, 'b')", '&fyrqo::Value::str("b"), false)'],
      ["return text.replaceAll(/a/g, 'b')", '&fyrqo::Value::str("b"), true)'],
      ['return text.match(/a/)?.[0]', '__P.found(v_text.on('],
      ['return /a/.exec(text)?.[0]', '__P.found(&v_text)'],
      ["return new RegExp('^a' + `b`, 'i').test(text)", 'Pattern::new("^[Aa][Bb]", &[])'],
      ['const word = /a/; return word.test(text)', 'Pattern::new("a", &[])'],
      ['return /^.$/.test(text)', 'Pattern::of_halves('],
      ['for (const [all, a] of text.matchAll(/(a)/g)) k(a)', 'refused: `k`'],
      ['return [...text.matchAll(/(a)/g)].map(([, a]) => a)', '__P.all(v_text.on('],
    ] as const)
      expect([body, rustOf(body)]).toEqual([body, expect.stringContaining(call)])
    const code = compile(
      'const WORD = /a+/g\nexport const f = (t) => t.replace(WORD, "")\nexport const g = (t) => t.match(WORD)',
    )
    expect(code.match(/static __P: fyrqo::js::Pattern = /g)).toHaveLength(2)
  })

  test('a list that was found is looked at', () => {
    for (const read of [
      'if (!m) return 0; return m[1]',
      'return m ? m[1] : 0',
      'return m && m[1]',
      'return m === null',
      'return m?.length',
      'const [, a] = m ?? []; return a',
      'return m?.index',
      'return m?.groups?.b',
      'if (!m?.groups) return 0; const { b } = m.groups; return b',
      'return [...(m ?? [])]',
      'const g = m?.groups; return g?.b',
      'const g = m?.groups ?? {}; const { b } = g; return b',
      'const g = m?.groups; if (!g) return 0; return g.b',
      'return Boolean(m)',
      'return m?.slice(1)',
    ])
      expect([read, rustOf(`const m = text.match(/(?<b>a)/); ${read}`)]).toEqual([
        read,
        expect.not.stringContaining('refused'),
      ])
  })

  test('and not handed on', () => {
    for (const [body, why] of [
      ['return text.match(/a/)', 'What `.match()` gives'],
      ['return { m: /a/.exec(text) }', 'What `.exec()` gives'],
      ['const m = text.match(/a/); return m', 'What `.match()` gives'],
      ['const m = text.match(/a/); return { m }', 'What `.match()` gives'],
      ['const m = text.match(/a/); return JSON.stringify(m)', 'What `.match()` gives'],
      ['const m = text.match(/a/) || k; return m', 'What `.match()` gives'],
      ['const { index } = text.match(/a/); return index', 'What `.match()` gives'],
      ['return text.match(/a/)?.input', '`.input`'],
      ['return text.match(/a/)?.index', '`.index` is portable where'],
      ['const m = text.match(/a/); return m[k]', '`.[…]`'],
      ['const m = text.match(/a/); return m?.groups', '`.groups`'],
      ['const m = text.match(/(?<b>a)/); return `${m?.groups}`', '`.groups`'],
      ['const g = text.match(/(?<b>a)/)?.groups; return g', '`.groups`'],
      ['const g = text.match(/(?<b>a)/)?.groups; return { ...g }', '`.groups`'],
      ['let m = text.match(/a/); m = text.match(/b/); return m?.[0]', 'What `.match()` gives'],
      ['return [...text.matchAll(/a/g)]', 'only where something goes over it'],
      ['return [...text.matchAll(/a/g)].filter((m) => m[0])', 'only where something goes over it'],
      ['return text.matchAll(/a/).next()', 'without the flag `g`'],
      ['return [/a/]', 'can be used only where it stands'],
      ['const word = /a/; return word', 'can be used only where it stands'],
      ['const word = /a/g; return word.test(text)', '`word` has the flag `g`'],
      ['return /a/.source', '`.source` of a regular expression'],
      ['return text.replace(/a/, (...all) => all[0])', 'with a parameter for each group'],
      ['return text.replace(/a/, async () => 1)', 'with a parameter for each group'],
      ['return text.replace(/(?<b>a)/, (a, b, c, d, e) => e.b)', 'with a parameter for each group'],
    ] as const)
      expect([body, rustOf(body)]).toEqual([
        body,
        expect.stringMatching(new RegExp(`^refused.*${RegExp.escape(why)}`)),
      ])
  })

  test('one with the flag `g` that something else moves stays where it is', () => {
    const uses = 'const f = (t) => [...t.matchAll(WORD)].map((m) => m[0])'
    for (const [source, why] of [
      [`const WORD = /a/g\nexport ${uses}`, undefined],
      [`export const WORD = /a/g\nexport ${uses}`, 'has the flag `g`'],
      [
        `const WORD = /a/g\nexport ${uses}\nexport const g = (t) => WORD.test(t)`,
        'has the flag `g`',
      ],
      [`const WORD = /a/g\nexport ${uses}\nexport const g = (t, h) => h(WORD)`, 'has the flag `g`'],
    ] as const) {
      const code = compile(source)
      if (why) expect(code).toContain(why)
      else expect(code).not.toContain('refused')
    }
  })
})
