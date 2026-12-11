import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createMatcher } from '../packages/fyrqo/src/router/match.ts'
import { cases, paths, patterns } from './gen-route-fixtures.ts'

test('router fixtures shared with the Rust matcher are current', () => {
  const file = join(import.meta.dir, '..', 'crates', 'fyrqo', 'tests', 'fixtures', 'routes.json')
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(JSON.parse(JSON.stringify(cases())))
})

test('the shared route table matches the same in reverse declaration order', () => {
  const table = patterns.map((p) => ({ id: p, pattern: p, layouts: [] }))
  const forward = createMatcher(table)
  const reverse = createMatcher([...table].reverse())
  for (const path of paths.filter((p) => !p.includes('%E0%A4%A')))
    expect(reverse(path)).toEqual(forward(path))
})
