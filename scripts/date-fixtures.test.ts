import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cases } from './gen-date-fixtures.ts'

test('date fixtures shared with the Rust fyrqo::js::date_iso are current, and agree with the engine', () => {
  const file = join(import.meta.dir, '..', 'crates', 'fyrqo', 'tests', 'fixtures', 'dates.json')
  // `cases()` throws where the compiler's grammar and this engine disagree.
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(cases())
})
