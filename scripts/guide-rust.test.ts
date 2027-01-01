/**
 * What the Rust compiler says about the guide is named at its line of the page. The check itself
 * (`scripts/guide-rust.ts`) is a unit of the preflight's Rust job.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type Crates, cratesOf, errorsIn } from './guide-rust.ts'
import { guidePages } from './guide-samples.ts'

const base = realpathSync(mkdtempSync(join(tmpdir(), 'fyrqo-guide-rust-')))
afterAll(() => rmSync(base, { recursive: true, force: true }), 60_000)

const [[page = '', text = ''] = []] = guidePages(['storage'])
const lineOf = (of: string, code: string): number =>
  of.split('\n').findIndex((line) => line.includes(code)) + 1

/** The line `cargo check` prints for a mistake where `file` first has `code`. */
function said(file: string, code: string, level = 'error'): string {
  const line_start = lineOf(readFileSync(join(base, file), 'utf8'), code)
  const spans = [
    { file_name: 'elsewhere.rs', line_start: 1, is_primary: false },
    { file_name: file, line_start, is_primary: true },
  ]
  const message = { level, message: 'mismatched types', spans }
  return JSON.stringify({ reason: 'compiler-message', message })
}

describe('a mistake is named at its page and line', () => {
  let crates: Crates
  beforeAll(async () => {
    crates = await cratesOf(page, text, base)
  })
  const linesOf = (...output: string[]) =>
    errorsIn(output.join('\n'), [crates], base).map(({ page, line }) => `${page}:${line}`)

  test('in an excerpt of Rust', () => {
    const [excerpt] = crates.excerpts
    const file = excerpt?.file.slice(base.length + 1) ?? ''
    const line = lineOf(text, 'MyRedis::new(redis)')
    expect(linesOf(said(file, 'MyRedis::new(redis)'))).toEqual([`storage.md:${line}`])
  })

  test("in a file of the app's crate", () => {
    const code = 'fyrqo::data::MemoryKv::new()'
    const file = 'storage-1/server/src/lib.rs'
    expect(linesOf(said(file, code))).toEqual([`storage.md:${lineOf(text, code)}`])
  })

  test('in what the compiler made of TypeScript: the sample it is from', () => {
    const file = 'storage-1/.fyrqo/rust/src/app.rs'
    const line = lineOf(text, '```ts title="src/routes/api/notes/+server.ts"') + 1
    expect(linesOf(said(file, 'pub mod m_src_routes_api_notes_server'))).toEqual([
      `storage.md:${line}`,
    ])
  })

  test('once, and a warning is none', () => {
    const file = 'storage-1/server/src/lib.rs'
    const again = said(file, 'pub fn scratch')
    expect(linesOf(again, again, said(file, 'MemoryKv', 'warning'), 'Checking server')).toEqual([
      `storage.md:${lineOf(text, 'pub fn scratch')}`,
    ])
  })
})

test('a mistake in no page stops the check', () => {
  const span = { file_name: '/crates/fyrqo/src/lib.rs', line_start: 1, is_primary: true }
  const output = JSON.stringify({ message: { level: 'error', message: 'no', spans: [span] } })
  expect(() => errorsIn(output, [], base)).toThrow('crates/fyrqo/src/lib.rs:1: no')
})
