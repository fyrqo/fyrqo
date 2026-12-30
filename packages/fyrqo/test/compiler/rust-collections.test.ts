import { describe, expect, test } from 'bun:test'
import { emitModule, PortableError, scanModule } from '../../src/compiler/rust/index.ts'

const compile = (file: string, source: string): string => {
  try {
    return emitModule(scanModule(`/app/${file}`, file, source), { resolve: () => undefined })
  } catch (error) {
    if (error instanceof PortableError) return `${error.line}: ${error.reason}`
    throw error
  }
}

/** The Rust of the statements of a function, or why there is none. */
const rustOf = (body: string): string => {
  const code = compile('src/m.ts', `export function f(xs, k) {\n${body}\n}`)
  return code.includes('fn f_f(') ? code.slice(code.indexOf('fn f_f(')) : code
}

describe('a `Map` or a `Set` belongs to the function that makes it', () => {
  test('its methods change and read it where it is', () => {
    const code = rustOf(
      'const m = new Map(); m.set(k, (m.get(k) ?? 0) + 1); if (m.has(k)) m.delete(k); return m.size',
    )
    expect(code).toContain('let mut v_m = fyrqo::js::Keyed::default();')
    expect(code).toMatch(/v_m\.set\(v_k\.clone\(\), .*v_m\.get\(v_k\.clone\(\)\)/)
    expect(code).toMatch(/if v_m\.has\(v_k\.clone\(\)\)\.truthy\(\) \{ let _ = v_m\.delete\(/)
    expect(code).toContain('v_m.size()')
  })

  test('what goes over it gets a list', () => {
    for (const [body, list] of [
      ['const s = new Set(xs); return [...s]', 'v_s.keys()'],
      ['const s = new Set(xs); return [...s.entries()]', 'v_s.doubles()'],
      ['const s = new Set(xs); for (const x of s.values()) k(x)', '`k` can'],
      ['const m = new Map(xs); return [...m]', 'v_m.entries()'],
      ['const m = new Map(xs); return [...m.values()].map((v) => v)', 'v_m.values()'],
      ['const m = new Map(xs); const [first] = m; return first', 'v_m.entries()'],
      ['const m = new Map(xs); return [...new Set(m.keys())]', 'set_of(&v_m.keys())'],
      ['return [...new Set(xs)].length', 'set_of(&v_xs.clone())?.keys()'],
      ['return new Set(xs).has(k)', 'set_of(&v_xs.clone())?.has('],
    ] as const)
      expect([body, rustOf(body)]).toEqual([body, expect.stringContaining(list)])
  })

  test('nothing hands it on', () => {
    const leaves = 'which only the function that makes it can use'
    for (const body of [
      'const s = new Set(xs); return s',
      'const s = new Set(xs); return { s }',
      'const s = new Set(xs); return [s]',
      'const s = new Set(xs); const other = s; return other.size',
      'const s = new Set(xs); return JSON.stringify(s)',
      'const s = new Set(xs); return `${s}`',
      'const s = new Set(xs); return xs === s',
      'const s = new Set(xs); return xs.map((x) => s)',
    ])
      expect([body, rustOf(body)]).toEqual([body, expect.stringContaining(leaves)])
    expect(rustOf('return new Set(xs)')).toContain('`new Set()` is not portable')
    expect(rustOf('let s = new Set(xs); s = new Set(); return s.size')).toMatch(/^2: /)
  })

  test('what differs from JavaScript is refused', () => {
    for (const [body, why] of [
      ['const s = new Set(xs); for (const x of s) s.add(x + 1)', 'of [...s])'],
      ['const m = new Map(xs); for (const x of m.keys()) { if (x) m.delete(x) }', 'of [...m])'],
      ['const s = new Set(xs); return s.add(1).size', '`.add()` gives the `Set` itself'],
      ['const s = new Set(xs); return xs.map((x) => s.add(x) && x)', '`.add()` gives the `Set`'],
      ['const m = new Map(); m.set(k, xs); m.get(k).push(1); return [...m, xs]', '`.push()`'],
      ['const m = new Map(xs); m.forEach((v, k) => { m.delete(k) })', 'of [...m])'],
      ['const s = new Set(xs); s.forEach((x) => { return x })', 'Use `for (const … of …)`'],
      ['const s = new Set(xs); return s.get(1)', '`.get` of a `Set`'],
      ['const m = new Map(xs); m.add(1)', '`.add` of a `Map`'],
      ['const m = new Map(xs); const keys = m.keys(); return 1', '`.keys` of a `Map`'],
    ] as const)
      expect([body, rustOf(body)]).toEqual([body, expect.stringContaining(why)])
    // A copy may change while a loop goes over what it was made of.
    expect(rustOf('const s = new Set(xs); for (const x of [...s]) s.delete(x)')).toContain(
      'v_s.delete(',
    )
  })

  test('what a change gives is a step of its own', () => {
    for (const [body, ...parts] of [
      [
        'const s = new Set(); return xs.filter((x) => !s.has(x) && s.add(x))',
        /if v_s\.has\(.*Bool\(false\)[\s\S]*v_s\.add\([\s\S]*Bool\(true\)/,
      ],
      [
        "const m = new Map(); m.set('a', 1).set('b', 2); return m.size",
        /v_m\.set\(.*"a"[\s\S]*v_m\.set\(.*"b"/,
      ],
      ["const m = new Map().set('a', 1); return m.size", /let mut v_m = fyrqo::js::Keyed::map\(/],
      [
        'const m = xs.reduce((all, x) => all.set(x.id, x), new Map()); return m.size',
        /let mut v_m = fyrqo::js::Keyed::default\(\);\s*.*for [\s\S]*v_m\.set\(/,
      ],
      ['return [...xs.reduce((s, x) => s.add(x), new Set())]', /v_s\.add\([\s\S]*v_s\.keys\(\)/],
      [
        'const m = new Map(xs); let n = 0; m.forEach((v, key) => { if (key) return; n += v }); return n',
        /v_m\.entries\(\)[\s\S]*continue/,
      ],
      [
        'const m = new Map(); for (const x of xs) { const l = m.get(x.k); if (l) l.push(x); else m.set(x.k, [x]) } return [...m]',
        /v_m\.has\([\s\S]*v_m\.grow\(__key, __new, false\)/,
      ],
    ] as const)
      for (const part of parts)
        expect([body, rustOf(body)]).toEqual([body, expect.stringMatching(part)])
  })

  test('code that runs later does not get it', () => {
    const loader = (body: string): string =>
      compile(
        'src/routes/+page.tsx',
        `const load = async (n) => n\nexport async function loader(ctx) { const s = new Set([1]); ${body}; return 1 }\nexport default () => <p>a</p>`,
      )
    for (const body of ['ctx.defer(async () => { await load(s.size) })', 'ctx.defer(load(s.size))'])
      expect([body, loader(body)]).toEqual([body, expect.stringContaining('runs later')])
    expect(loader('const n = s.size; ctx.defer(load(n))')).toContain('fn f_loader')
  })

  test('a page reads a copy of it, and changes it nowhere', () => {
    const page = (body: string): string =>
      compile(
        'src/components/List.tsx',
        `import { For } from 'fyrqo'\nexport function List({ xs }) { const s = new Set(xs); ${body} }`,
      )
    expect(page('return <ul><For each={[...s]}>{(x) => <li>{x}</li>}</For></ul>')).toContain(
      'v_s.keys()',
    )
    expect(page('return <ul>{xs.map((x) => { s.add(x); return <li>{x}</li> })}</ul>')).toContain(
      'inside of JSX',
    )
  })
})

test('handlers of an island change it in the browser, and the server renders what it holds', () => {
  const island = (body: string): string =>
    compile(
      'src/components/Pick.tsx',
      `import { computed, effect, signal } from 'fyrqo'\nexport function Pick({ xs }) { const n = signal(0); const s = new Set(xs); ${body} }`,
    )
  for (const body of [
    'return <b onClick={() => { s.add(1); n.value = s.size }}>{s.size}</b>',
    'const flip = (x) => { if (s.has(x)) s.delete(x); else s.add(x) }; return <b onClick={() => flip(n.value)}>{s.size}</b>',
    'effect(() => { s.add(n.value) }); const all = computed(() => s.size); return <b>{all.value}</b>',
  ])
    expect([body, island(body)]).toEqual([body, expect.stringContaining('v_s.size()')])
  const late = 'const all = computed(() => s.size); s.add(1); return <b>{all.value}</b>'
  expect(island(late)).toContain('client:only')
})

test('a name of the app goes before that of JavaScript', () => {
  expect(rustOf('const Map = xs; const m = new Map(); return m')).toContain('is not portable')
})
