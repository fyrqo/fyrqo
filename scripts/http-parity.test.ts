/**
 * The HTTP status titles are written once per runtime (`config/http.ts`, `crates/fyrqo/src/http_rules.rs`); this keeps the
 * two tables one: a title added or changed on one side fails here until the other says the same.
 */
import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { STATUS_TITLES } from '../packages/fyrqo/src/config/http.ts'

test('both runtimes give every status the same title', () => {
  const rust = readFileSync(join(import.meta.dir, '../crates/fyrqo/src/http_rules.rs'), 'utf8')
  const table = rust.slice(rust.indexOf('pub const STATUS_TITLES'), rust.indexOf('];'))
  const pairs = Object.fromEntries(
    [...table.matchAll(/\((\d{3}), "([^"]+)"\)/g)].map((m) => [Number(m[1]), m[2]]),
  )
  expect(pairs).toEqual({ ...STATUS_TITLES })
})
