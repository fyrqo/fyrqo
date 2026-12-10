import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cases } from './gen-image-fixtures.ts'

test('image fixtures shared with the Rust fyrqo::image are current', () => {
  const file = join(import.meta.dir, '..', 'crates', 'fyrqo', 'tests', 'fixtures', 'image.json')
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(JSON.parse(JSON.stringify(cases())))
})
