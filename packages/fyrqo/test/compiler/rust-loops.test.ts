import { describe, expect, test } from 'bun:test'
import { emitModule, PortableError, scanModule } from '../../src/compiler/rust/index.ts'

const compile = (file: string, source: string): string =>
  emitModule(scanModule(`/app/${file}`, file, source), { resolve: () => undefined })

/** The Rust of the statements of a function. */
const rustOf = (body: string, params = 'n, xs, text'): string => {
  const code = compile('src/m.ts', `const act = (v) => v\nexport function f(${params}) { ${body} }`)
  return code.slice(code.indexOf('fn f_f('))
}

/** The Rust of a loader, or why there is none. */
const loader = (body: string): string => {
  try {
    return compile(
      'src/routes/+page.tsx',
      `const load = async (n) => n\nexport async function loader(ctx) { ${body} }\nexport default () => <p>a</p>`,
    )
  } catch (error) {
    if (error instanceof PortableError) return error.reason
    throw error
  }
}

describe('a loop goes on where JavaScript goes on', () => {
  test('what follows a turn runs after a `continue` too', () => {
    const code = rustOf('for (let i = 0; i < 9; i++) { if (i === xs) continue; act(1) }')
    expect(code).toMatch(/while \(v_i < 9\.0\) \{ '__loop\d_turn: \{ .*break '__loop\d_turn; /s)
    expect(code).toMatch(/\} v_i = \(v_i \+ 1\.0\); \}/)
  })

  test('labels are written where something leaves by them', () => {
    expect(rustOf('for (let i = 0; i < 9; i++) act(1)')).not.toContain("'__loop")
    expect(rustOf('for (const x of xs) act(x)')).not.toContain("'__loop")
    expect(rustOf('for (const x of xs) { if (x) break; if (n) continue }')).toMatch(
      /'(__loop\d): for .*break '\1;.*continue '\1;/s,
    )
    // A `break` in a `switch` leaves the `switch`, a `continue` the turn of the loop.
    expect(rustOf('while (n) { switch (n) { case 1: break; default: continue } }')).toMatch(
      /'(__loop\d): while .*'(__switch\d): .*break '\2;.*continue '\1;/s,
    )
    expect(rustOf('all: for (;;) { for (const x of xs) { break all } }')).toMatch(
      /'(__loop\d): loop \{ .*for .*break '\1;/s,
    )
  })

  test('the test of `do … while` runs after a `continue` too', () => {
    expect(rustOf('let i = 0; do { i++; if (n) continue } while (i < 3)')).toMatch(
      /loop \{ '(__loop\d)_turn: \{ .*break '\1_turn; \} \} if !\(v_i < 3\.0\) \{ break '\1; \} \}/s,
    )
  })

  test('a way out of a `try` is taken after its `finally`', () => {
    const code = rustOf(
      'for (const x of xs) { try { break } catch { continue } finally { act(1) } }',
    )
    expect(code).toMatch(/(__exit\d) = 1; return Ok\(None\);.*\1 = 2; return Ok\(None\);/s)
    expect(code).toMatch(
      /f_act.*match __exit\d \{ 1 => \{ break '(__loop\d); \} 2 => \{ continue '\1; \}/s,
    )
  })
})

describe('a variable that holds nothing but numbers is one in Rust', () => {
  const numbers = (body: string): string[] =>
    [...rustOf(body).matchAll(/let (?:mut )?v_(\w+): f64/g)].map(([, name = '']) => name)

  test('whatever is calculated with it', () => {
    expect(
      numbers('let a = 0; let b = 1; for (let i = 0; i < n; i++) { a += i * n; b = a % 2 }'),
    ).toEqual([...['a', 'b', 'i']])
    expect(numbers('let a = 0; while (n) { a = n ? Math.floor(n) : -a; const b = a / 2 }')).toEqual(
      [...['a', 'b']],
    )
    // Each of them only as long as the other one is.
    expect(numbers('let a = 0; let b = 0; while (n) { a = b; b = a }')).toEqual(['a', 'b'])
    expect(numbers('let a = 0; let b = 0; while (n) { a = b; b = n }')).toEqual([])
  })

  test('and not one that may hold something else', () => {
    for (const change of [
      ...['a = n', 'a += n', "a = ''", 'a ??= 1', 'a ||= 1', 'a = xs[0]', 'a += xs.length'],
      ...['if (n) a = null', 'xs.map(() => { a = n; return 1 })'],
    ])
      expect([change, numbers(`let a = 0; while (n) { ${change} }`)]).toEqual([change, []])
    expect(numbers('let a; while (n) { a = 1 }')).toEqual([])
    // Another variable of the same name.
    expect(numbers("let a = 0; while (n) { let a = ''; a += n }")).toEqual(['a'])
    // The app has a `Math` of its own.
    const own = compile(
      'src/m.ts',
      "const Math = { floor: 'a' }\nexport function f() { let a = 0; while (a) a = Math.floor; return a }",
    )
    expect(own).toContain('let mut v_a: fyrqo::Value')
  })

  test('only in a function that counts', () => {
    expect(numbers('let a = 0; for (const x of xs) a += 1; return a')).toEqual([])
  })

  test('whole ones divide as such, and no others', () => {
    const rest = (body: string): string => rustOf(body).match(/js::(\w*remainder)/)?.[1] ?? ''
    expect(rest('for (let i = 0; i < n; i++) act(i % 3)')).toBe('whole_remainder')
    expect(rest('for (let i = 9; i > n; i -= 2) { const j = i + 1; act(j % i) }')).toBe(
      'whole_remainder',
    )
    for (const loop of [
      'let i = -0; i < n; i++',
      'let i = 0.5; i < n; i++',
      'let i = 0; i < n; i += 0.5',
      'let i = 0; i < n; i += 9000',
      'let i = 1; i < n; i *= 2',
      'let i = 1; i < n; i = i + i',
    ])
      expect([loop, rest(`for (${loop}) act(i % 3)`)]).toEqual([loop, 'remainder'])
  })
})

test('what a loop finds out about a text is kept beside it, as long as the text stays', () => {
  const kept = (body: string): number => rustOf(body).match(/Letters::default\(\)/g)?.length ?? 0
  const code = rustOf("for (let i = 0; i < text.length; i++) if (text[i] === ',') act(1)")
  expect(code).toMatch(
    /let (__letters\d) = .*v_text\.read_length\(&\1\)\?.*v_text\.read_letter\(&\1, /s,
  )
  // One for all loops inside of each other.
  expect(kept('while (n) { while (text[n]) { act(text.length) } }')).toBe(1)
  for (const other of [
    'while (n) { act(text[0]) }',
    'let t = text; while (t.length) { t = t.slice(1) }',
    'for (const x of xs) act(text[x])',
    'while (n) { const t = xs.a; if (t.length) break }',
  ])
    expect([other, kept(other)]).toEqual([other, 0])
  // Another value in each turn has its own in each turn.
  expect(rustOf('while (n) { const t = act(1); while (t.length) { act(1) } }')).toMatch(
    /while .*let v_t: .*Letters::default\(\)/s,
  )
})

describe('a function that runs later sees what JavaScript shows it', () => {
  const later = 'ctx.defer(async () => { await load(i) })'
  const changes = '`i` changes after this function is made'

  test('a variable of its own turn', () => {
    for (const code of [
      `for (let i = 0; i < 3; i++) ${later}`,
      `for (let i = 0; i < 3; i++) { i += 1; ${later} }`,
      `for (const i of [1, 2]) ${later}`,
      `for (let i = 0; i < 3; i++) ${later}\nfor (let i = 0; i < 3; i++) { i += 1 }`,
      `let i = 1; i = 2; ${later}`,
      'let i = 0; while (i < 3) { i++; ctx.defer(load(i)) }',
    ])
      expect([code, loader(`${code}; return 1`)]).toEqual([
        code,
        expect.stringContaining('fn f_loader'),
      ])
  })

  test('and not one that goes on changing', () => {
    for (const code of [
      `let i = 0; for (; i < 3; i++) ${later}`,
      `let i = 0; while (i < 3) { i++; ${later} }`,
      `for (let i = 0; i < 3; i++) { ${later}; i += 1 }`,
      `let i = 1; ${later}; i = 2`,
      'let i = 1; ctx.defer(async () => { i++; await load(i) })',
    ])
      expect([code, loader(`${code}; return 1`)]).toEqual([code, expect.stringContaining(changes)])
  })
})
