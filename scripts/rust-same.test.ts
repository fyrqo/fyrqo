import { expect, test } from 'bun:test'
import { compare, difference, programs } from './rust-same.ts'
import { collect } from './rust-same-collect.ts'

test('results that are equal are the same, and what is new does not count as changed', () => {
  const base = { a: 'fn a() {}', b: 'refused: classes\nat a.ts:1:2\nNo.' }
  expect(compare(base, { ...base })).toEqual({
    same: true,
    report: 'the same: 2 results (1 refusals), 41 characters.',
  })
  const more = compare(base, { ...base, c: 'new' })
  expect(more.same).toBe(true)
  expect(more.report).toEndWith('1 more only in the working tree.')
})

test('a comparison of nothing is no success', () => {
  expect(compare({}, { a: 'x' }).same).toBe(false)
})

test('the first difference is shown with its line, and the others by name', () => {
  const base = { a: 'one', b: 'let a = 1;\nlet b = 2;', c: 'x', d: 'y' }
  const { same, report } = compare(base, { a: 'one', b: 'let a = 1;\nlet b = 3;', c: 'z' })
  expect(same).toBe(false)
  expect(report).toBe(
    '3 of 4 results differ.\nb, line 2:\n  - let b = 2;\n  + let b = 3;\n            ^\nAlso:\n  c\n  d',
  )
  expect(compare({ a: 'x' }, {}).report).toContain('a, missing in the working tree')
})

test('of a long line only the part around the difference is shown', () => {
  const line = `${'a'.repeat(5_000)}b${'c'.repeat(5_000)}`
  const shown = difference(line, line.replace('b', 'd'))
  expect(shown.length).toBeLessThan(500)
  expect(shown).toContain('ab')
  expect(shown).toContain('ad')
})

test('one text that goes on where the other ends differs at its end', () => {
  expect(difference('ab', 'abc')).toBe('line 1:\n  - ab\n  + abc\n      ^')
})

test('a difference before an empty first line is shown as well', () => {
  expect(difference('\na', 'x\na')).toBe('line 1:\n  - \n  + x\n    ^')
})

test('a refusal is compared with its rule and its place', async () => {
  const results = await collect({
    apps: {},
    examples: {
      'rule classes': { in: 'module', code: 'export const x = 1\nclass A extends B {}' },
    },
    modules: { sum: 'function p(d) { return d + 1 }', bad: 'function p(d) {\n  delete d.a\n}' },
  })
  expect(results.sum).toContain('fyrqo::js::add(')
  expect(results.bad).toStartWith('refused: `delete`\nat /v/values.ts:2:3\n')
  expect(results['rule classes']).toStartWith('refused: ')
})

test('the programs are the same ones each time', () => {
  const all = programs()
  expect(Object.keys(all).length).toBeGreaterThan(3_000)
  expect(all).toEqual(programs())
})
