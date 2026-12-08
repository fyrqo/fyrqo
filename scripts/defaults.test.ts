import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { generate } from './gen-defaults.ts'

test('Rust defaults match the TypeScript defaults', () => {
  const rust = readFileSync(
    join(import.meta.dir, '..', 'crates', 'fyrqo', 'src', 'defaults.rs'),
    'utf8',
  )
  expect(rust).toBe(generate())
})
