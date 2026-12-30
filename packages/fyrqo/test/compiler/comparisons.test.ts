import { expect, test } from 'bun:test'
import { parseSync } from 'oxc-parser'
import { type AnyNode, asNodes } from '../../src/compiler/ast.ts'
import { emitModule, scanModule } from '../../src/compiler/rust/index.ts'
import { comparedInPlace, comparisonsOf } from '../../src/compiler/targets/comparisons.ts'
import { PortableError } from '../../src/compiler/targets/errors.ts'

/** How many comparisons without a place of their own `code` has left, and the names it still declares. */
function rest(code: string): { sorts: string[]; left: boolean } {
  const { program, errors } = parseSync('a.ts', code)
  expect(errors).toEqual([])
  const tree: AnyNode = structuredClone({ ...program })
  const known = comparisonsOf(tree)
  for (const one of asNodes(tree.body)) {
    const own = known(one)
    if (own) comparedInPlace(one, own, true)
  }
  const sorts: string[] = []
  let left = false
  JSON.stringify(tree, (_key, one: unknown) => {
    if (typeof one !== 'object' || one === null || !('type' in one)) return one
    const { type, callee, arguments: args, id } = one as AnyNode
    if (type === 'CallExpression' && (callee as AnyNode).property) {
      const { name } = (callee as AnyNode).property as AnyNode
      if (name === 'sort' || name === 'toSorted') sorts.push(String(asNodes(args)[0]?.type))
    }
    if (type === 'VariableDeclarator' && (id as AnyNode).name === 'ways') left = true
    return one
  })
  return { sorts, left }
}

const ARROW = 'ArrowFunctionExpression'
const WAYS = 'const ways = { up: (a, b) => a.n - b.n, down: (a, b) => b.n - a.n }'

test('a comparison with a name, and each of a table, stands where it is used', () => {
  const byN = 'const byN = (a, b) => a.n - b.n'
  expect(rest(`${byN}\nexport const f = (xs) => xs.toSorted(byN)`).sorts).toEqual([ARROW])
  expect(
    rest(`function byN(a, b) { return a.n - b.n }\nexport const f = (xs) => [...xs].sort(byN)`)
      .sorts,
  ).toEqual([ARROW])
  expect(rest(`export const f = (xs, by) => { ${WAYS}; return [...xs].sort(ways[by]) }`)).toEqual({
    sorts: [ARROW, ARROW],
    left: false,
  })
  expect(
    rest(
      `export const f = (xs, by) => { ${WAYS}; const way = ways[by] ?? ways.up; return xs.toSorted(way) }`,
    ),
  ).toEqual({
    sorts: [ARROW, ARROW, ARROW],
    left: false,
  })
  // Each function of a file may have a table of its own by the same name.
  const twice = ['f', 'g'].map(
    (name) => `export const ${name} = (xs, by) => { ${WAYS}; return xs.toSorted(ways[by]) }`,
  )
  expect(rest(twice.join('\n'))).toEqual({ sorts: [ARROW, ARROW, ARROW, ARROW], left: false })
})

test('what may be another comparison when the code runs stays as it is', () => {
  const byN = 'const byN = (a, b) => a.n - b.n'
  const kept = { sorts: ['Identifier'], left: false }
  for (const code of [
    // Another variable of the same name, nearer.
    `${byN}\nexport const f = (xs, byN) => xs.toSorted(byN)`,
    `${byN}\nexport const f = (xs) => { for (const byN of xs.ways) xs.toSorted(byN) }`,
    `import { byN } from './ways'\nexport const f = (xs) => xs.toSorted(byN)`,
    `let byN = (a, b) => a.n - b.n\nexport const g = (to) => { byN = to }\nexport const f = (xs) => xs.toSorted(byN)`,
    // It reads what changes.
    'let down = false\nexport const g = () => { down = !down }\nconst byN = (a, b) => (down ? b.n - a.n : a.n - b.n)\nexport const f = (xs) => xs.toSorted(byN)',
    // `ways.up` when the name was made, which was another one then.
    `export const f = (xs, by) => { ${WAYS}; let at = by; const way = ways[at]; at = 'up'; return xs.toSorted(way) }`,
  ])
    expect(rest(code).sorts, code).toEqual(kept.sorts)
  for (const code of [
    `${WAYS}\nexport const g = (way) => { ways.up = way }\nexport const f = (xs, by) => xs.toSorted(ways[by])`,
    `${WAYS}\nexport const g = () => { delete ways.up }\nexport const f = (xs, by) => xs.toSorted(ways[by])`,
    `${WAYS}\nexport const g = (to) => Object.assign(ways, to)\nexport const f = (xs, by) => xs.toSorted(ways[by])`,
    `export ${WAYS}\nexport const f = (xs, by) => xs.toSorted(ways[by])`,
    // What gives the name does something.
    `${WAYS}\nexport const f = (xs, next) => xs.toSorted(ways[next()])`,
  ])
    expect(rest(code), code).toEqual({ sorts: ['MemberExpression'], left: true })
})

/** The code of `text` for Rust, or why there is none. */
function rust(text: string): string {
  try {
    const scan = scanModule('/x/src/lib/a.ts', 'src/lib/a.ts', text)
    const made: unknown = emitModule(scan, { resolve: () => undefined })
    return typeof made === 'string' ? made : JSON.stringify(made)
  } catch (error) {
    if (error instanceof PortableError) return `refused: ${error.reason}`
    throw error
  }
}

test('a call of a function out of a table or a list says which one it is', () => {
  const ops = 'const ops = { add: (a, b) => a + b, half: (a) => Math.floor(a / 2) }'
  const checks =
    "const checks = [{ name: 'small', ok: (n) => n < 3 }, { name: 'whole', ok: (n) => n % 1 === 0 }]"
  for (const code of [
    `${ops}\nexport const f = (op) => ops[op](4, 2)`,
    `export const f = (op, base) => { const own = { up: (n) => n + base, down: (n) => n - base }; return [1, 2].map(own[op]) }`,
    `${ops}\nexport const f = (op) => { const run = ops[op]; if (!run) return Object.keys(ops); return run(4, 2) }`,
    `${ops}\nexport const f = (op) => (ops[op] ?? ops.add)(4, 2)`,
    `${checks}\nexport const f = (n) => checks.filter((one) => !one.ok(n)).map((one) => one.name)`,
    `${checks}\nexport const f = (n) => { const bad = checks.find(({ ok }) => !ok(n)); return bad ? bad.name : 'fine' }`,
    `${checks}\nconst NAMES = checks.map((one) => one.name)\nexport const f = () => NAMES`,
    `export const f = (n) => { const steps = [(k) => k + 1, (k) => k * 2]; return steps.reduce((at, step) => step(at), n) }`,
  ])
    expect(rust(code), code).not.toStartWith('refused')
})

test('a list of functions that code uses in another way has no form in Rust', () => {
  const list = 'const steps = [(k) => k + 1, (k) => k * 2]'
  for (const code of [
    // The function itself is handed on.
    `${list}\nexport const f = (g) => steps.map((step) => g(step))`,
    `${list}\nexport const f = () => steps`,
    `${list}\nexport const g = (one) => { steps.push(one) }\nexport const f = (n) => steps.map((step) => step(n))`,
    // One without the function would stop here with a `TypeError`.
    `const rules = [{ ok: (n) => n > 1 }, { name: 'none' }]\nexport const f = (n) => rules.map((rule) => rule.ok(n))`,
    `const steps = [function (k) { return this.n + k }]\nexport const f = (n) => steps.map((step) => step(n))`,
  ])
    expect(rust(code), code).toStartWith('refused')
})

test('a choice whose value nobody takes is an `if`', () => {
  const push = 'const out = []; for (const x of xs)'
  for (const code of [
    `export const f = (xs) => { ${push} x > 1 ? out.push(x) : null; return out }`,
    `export const f = (xs) => { ${push} x > 1 && out.push(x); return out }`,
    `export const f = (xs) => { ${push} x || out.push(x); return out }`,
    `export const f = (xs) => { ${push} x ?? out.push(x); return out }`,
    `export const f = (xs) => { const out = []; xs.forEach((x) => (x > 1 ? out.push(x) : out.push(-x))); return out }`,
  ])
    expect(rust(code), code).not.toStartWith('refused')
  expect(rust(`export const f = (xs) => { xs; return 1 }`)).toStartWith('refused')
})
