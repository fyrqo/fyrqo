import { expect, test } from 'bun:test'
import { emitModule, type ModuleScan, scanModule } from '../../src/compiler/rust/index.ts'

/** Compiles `src/lib/<name>.ts` of these files, the others beside it. */
function compile(files: Record<string, string>, name = 'use'): string {
  const scans = new Map<string, ModuleScan>()
  const scan = (at: string): ModuleScan | undefined => {
    const source = files[at]
    if (source === undefined) return undefined
    const known = scans.get(at) ?? scanModule(`/app/src/lib/${at}.ts`, `src/lib/${at}.ts`, source)
    scans.set(at, known)
    return known
  }
  const own = scan(name)
  if (!own) throw new Error(`no ${name}`)
  return emitModule(own, {
    resolve: (_, from) => (from.startsWith('./') ? scan(from.slice(2)) : undefined),
  })
}

const use = (name: string): string =>
  `import { ${name} } from './index'\nexport const f = (n: number) => ${name}(n)`
const DOUBLE = 'export const double = (n: number) => n * 2'

test('a name that an index passes on is the declaration in its own file', () => {
  const direct = compile({ use: use('double').replace('./index', './a'), a: DOUBLE })
  const call = /super::m_src_lib_a::f_double/
  expect(direct).toMatch(call)
  for (const index of [
    "export { double } from './a'",
    "export * from './a'",
    "import { double } from './a'\nexport { double }",
    "export * from './b'",
  ])
    expect(compile({ use: use('double'), index, a: DOUBLE, b: "export * from './a'" })).toMatch(
      call,
    )
  expect(
    compile({ use: use('twice'), index: "export { double as twice } from './a'", a: DOUBLE }),
  ).toMatch(call)
  expect(
    compile({
      use: use('double'),
      index: "export { default as double } from './a'",
      a: 'export default function double(n: number) { return n * 2 }',
    }),
  ).toMatch(/super::m_src_lib_a::/)
})

test('an index makes the values of the modules it passes on, as JavaScript loads them', () => {
  const index = compile({ index: "export * from './a'", a: DOUBLE }, 'index')
  expect(index).toContain('super::m_src_lib_a')
})

test('what Fyrqo exports can be passed on by its name', () => {
  const code = (index: string, name: string) =>
    compile({
      use: `import { ${name} } from './index'\nexport const f = (n: number) => ${name}(n)`,
      index,
    })
  const direct = compile({
    use: "import { number } from 'fyrqo/fmt'\nexport const f = (n: number) => number(n)",
  })
  const body = (rust: string) => rust.split('\n').find((line) => line.includes('fn f_f'))
  expect(body(code("export { number } from 'fyrqo/fmt'", 'number'))).toBe(body(direct))
  expect(body(code("import { number } from 'fyrqo/fmt'\nexport { number as text }", 'text'))).toBe(
    body(direct),
  )
})

test('a package passed on is refused where it is used, by the name of the package', () => {
  const files = { use: use('slugify'), index: "export { default as slugify } from 'slugify'" }
  expect(() => compile(files)).toThrow('`slugify` comes from "slugify"')
  expect(() => compile(files, 'index')).not.toThrow()
})

test('its own export goes before `export *`, `default` is not among them, and two different ones are none', () => {
  const own = { index: `export * from './a'\n${DOUBLE}`, a: DOUBLE }
  expect(compile({ use: use('double'), ...own })).toContain('super::m_src_lib_index::f_double')
  const missing = '"./index" has no portable export'
  const stars = "export * from './a'\nexport * from './b'"
  expect(() => compile({ use: use('double'), index: stars, a: DOUBLE, b: DOUBLE })).toThrow(missing)
  // The same declaration by two ways is one.
  const b = "export { double } from './a'"
  expect(compile({ use: use('double'), index: stars, a: DOUBLE, b })).toContain('m_src_lib_a')
  const a = 'export default function double(n: number) { return n * 2 }'
  const byDefault = "import double from './index'\nexport const f = (n: number) => double(n)"
  expect(() => compile({ use: byDefault, index: "export * from './a'", a })).toThrow(missing)
})

test('modules that export all of each other end', () => {
  const files = { index: "export * from './a'", a: `export * from './index'\n${DOUBLE}` }
  expect(compile({ use: use('double'), ...files })).toContain('super::m_src_lib_a::f_double')
  expect(() => compile({ use: use('nothing'), ...files })).toThrow('has no portable export')
})

test('a name that is not there is said where it is passed on', () => {
  expect(() => compile({ index: "export { triple } from './a'", a: DOUBLE }, 'index')).toThrow(
    '/app/src/lib/index.ts:1:10: "./a" has no portable export `triple`',
  )
  expect(() => compile({ index: "export * from './gone'" }, 'index')).toThrow('./gone')
  expect(() =>
    compile({
      use: "import { A } from './index'\nexport const f = () => A.B",
      index: "export * from './a'",
      a: 'export enum A { B }',
    }),
  ).toThrow('Enums are not portable')
})

test('types passed on are nothing to compile', () => {
  const index = `export type { A } from './gone'\nexport { type B } from './gone'\nexport type * from './gone'\n${DOUBLE}`
  expect(compile({ use: use('double'), index })).toContain('super::m_src_lib_index::f_double')
})

test('a function that calls itself through an index is boxed', () => {
  const tree =
    "import { tree } from './index'\nexport const tree2 = async (n: number): Promise<number> => n > 0 ? await tree(n - 1) : 0\nexport { tree2 as tree3 }"
  const files = { index: "export { tree2 as tree } from './a'", a: tree }
  expect(compile(files, 'a')).toContain('boxed_f_tree2')
})
