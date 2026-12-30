import { expect, test } from 'bun:test'
import { parseSync } from 'oxc-parser'
import { type AnyNode, asNodes } from '../../src/compiler/ast.ts'
import { comparedInPlace, comparisonsOf } from '../../src/compiler/targets/comparisons.ts'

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
