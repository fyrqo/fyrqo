import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cases } from './gen-route-fixtures.ts'

test('router fixtures shared with the Rust matcher are current', () => {
  const file = join(import.meta.dir, '..', 'crates', 'fyrqo', 'tests', 'fixtures', 'routes.json')
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(JSON.parse(JSON.stringify(cases())))
})
