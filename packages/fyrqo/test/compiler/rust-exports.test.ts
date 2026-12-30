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
      a: 'export enum A { B = "b".length }',
    }),
  ).toThrow('An enum is portable when')
})

test('types passed on are nothing to compile', () => {
  const index = `export type { A } from './gone'\nexport { type B } from './gone'\nexport type * from './gone'\n${DOUBLE}`
  expect(compile({ use: use('double'), index })).toContain('super::m_src_lib_index::f_double')
})

test('a type of the file is nothing to compile, however it is exported', () => {
  const index = `interface A { b: number }\ntype C = A\nimport type { D } from './gone'\nimport { type E } from './gone'\n${DOUBLE}\nexport { A, C as F, D, E }`
  expect(compile({ use: use('double'), index })).toContain('super::m_src_lib_index::f_double')
  const at = 'src/routes/api/+server.ts'
  const scan = (source: string) => () => scanModule(`/app/${at}`, at, source)
  const own = "import { json } from 'fyrqo/server'\nexport const GET = () => json(1)\n"
  expect(scan(`${own}interface A { b: number }\nexport { A }`)).not.toThrow()
  // A guard that is a value of another file is still no guard that is left out without a word.
  expect(scan(`${own}import { guard } from './gone'\nexport { guard }`)).toThrow('guard')
})

test('a function that calls itself through an index is boxed', () => {
  const tree =
    "import { tree } from './index'\nexport const tree2 = async (n: number): Promise<number> => n > 0 ? await tree(n - 1) : 0\nexport { tree2 as tree3 }"
  const files = { index: "export { tree2 as tree } from './a'", a: tree }
  expect(compile(files, 'a')).toContain('boxed_f_tree2')
})

test('an option of a route or a channel is read from a const, and any other form stops the build', () => {
  const at = { route: 'src/routes/api/+server.ts', channel: 'src/channels/chat.ts' }
  const scan = (file: string, source: string) => () => scanModule(`/app/${file}`, file, source)
  const limit = '{ limit: 1, window: 60 }'
  for (const [file, source] of [
    [at.route, `export let rateLimit = ${limit}`],
    [at.route, `export var rules = { rateLimit: ${limit} }`],
    [at.route, `let own = ${limit}\nexport { own as rateLimit }`],
    [at.route, "export let cache = 'private, no-store'"],
    [at.route, 'export function before() {}'],
    [at.channel, 'export let connections = { limit: 1 }'],
    ['src/hooks.ts', 'export const before = () => {}'],
  ] as const)
    expect(scan(file, source), source).toThrow(/The build reads `\w+` where it is written/)
  // A function that a channel names so is a handler, and a module's own names are its own.
  expect(scan(at.channel, 'export function rateLimit() {}')().locals.get('rateLimit')?.kind).toBe(
    'fn',
  )
  expect(scan('src/lib/a.ts', 'export let cache = 1')().exports.has('cache')).toBe(true)
})

/** Compiles an endpoint, with `./a` beside it. */
const endpoint = (code: string, a = ''): string => {
  const own = scanModule('/app/src/routes/api/+server.ts', 'src/routes/api/+server.ts', code)
  const other = scanModule('/app/src/routes/api/a.ts', 'src/routes/api/a.ts', a)
  return emitModule(own, { resolve: (_, from) => (from === './a' ? other : undefined) })
}
const HEAD = `import { json, background } from 'fyrqo/server'
import { route } from 'fyrqo/openapi'
function log() {}
function own() {}
`
const GET = 'export const GET = () => json(1)\n'

test('nothing after an option of route() may replace it', () => {
  const made = (spec: string) => () =>
    endpoint(`${HEAD}export const GET = route(${spec}, async () => json(1))`)
  for (const last of ['...{ before: [own] }', "['before']: [own]", 'before: [own]'])
    expect(made(`{ before: [log], ${last} }`), last).toThrow('Write `before` after it, once.')
  expect(made('{ rules: { cache: false }, ...{} }')).toThrow('Write `rules` after it, once.')
  // What comes before it is replaced by it, and a key that is written out is another one.
  expect(made("{ ...{ before: [own] }, before: [log], summary: 'x', after: [own] }")).not.toThrow()
})

test('route() and background() are the ones of Fyrqo', () => {
  const says = (name: string) => `The build reads \`${name}()\` as the one of`
  const mine = "import { route } from './a'\nimport { json } from 'fyrqo/server'\n"
  const guarded = "export const GET = route('admin', () => json(1))"
  const wraps = 'export const route = (role: string, run: () => unknown) => role'
  expect(() => endpoint(mine + guarded, wraps)).toThrow(says('route'))
  expect(() => endpoint(`import { json } from 'fyrqo/server'\n${wraps}\n${guarded}`)).toThrow(
    says('route'),
  )
  expect(() =>
    endpoint(`import { json } from 'fyrqo/server'
function log() {}
function background(f: unknown) { return f }
export const before = [background(log)]
${GET}`),
  ).toThrow(says('background'))
  // Passed on by a module of the app, it is the same function.
  const open = 'export const GET = route({}, () => json(1))'
  expect(() => endpoint(mine + open, "export { route } from 'fyrqo/openapi'")).not.toThrow()
  expect(() => endpoint(`${HEAD}export const before = [background(log)]\n${GET}`)).not.toThrow()
})

test('nothing else in the file changes a list of hooks or a hook', () => {
  const file = (more: string) => () =>
    endpoint(`${HEAD}export const before = [log]\n${more}\n${GET}`)
  for (const more of [
    'const n = before.push(own)',
    'const n = (before[0] = own)',
    'const n = Object.assign(before, [own])',
    'export function add() { before.push(own) }',
  ])
    expect(file(more), more).toThrow('nothing else in the file can use or change it')
  expect(() =>
    endpoint(
      `${HEAD}const hooks = [log]\nexport { hooks as before }\nconst n = hooks.pop()\n${GET}`,
    ),
  ).toThrow('nothing else in the file can use or change it')
  expect(file('const n = (log = own)')).toThrow("`log` is a hook: it can't get another value.")
  // Another variable of that name, a key and a type are none of its uses.
  for (const more of [
    'export function f(before: number) { return before + 1 }',
    'export function f() { const before = 1; return { before, log: 2 }.before }',
    'type Hooks = typeof before',
  ])
    expect(file(more), more).not.toThrow()
})
