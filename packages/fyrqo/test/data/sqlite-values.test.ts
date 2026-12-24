/**
 * Values go into SQLite and come back alike on every runtime: the vectors in `spec/fixtures/sqlite.json`, which the
 * Rust server is tested against too (`crates/fyrqo-server/tests/sqlite_values.rs`). People develop on Bun, so a
 * difference on another server shows in data that is written already.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import vectors from '../../spec/fixtures/sqlite.json'

const work = mkdtempSync(join(tmpdir(), 'fyrqo-sqlite-values-'))
afterAll(() => rmSync(work, { recursive: true, force: true }))

const run = (command: string[]) =>
  Bun.spawnSync(command, { env: { ...process.env, DENO_NO_UPDATE_CHECK: '1' }, stderr: 'pipe' })

/** Node has `node:sqlite` since 22.5, without a flag since 22.13. */
const node = Bun.which('node')
const hasSqlite = node !== null && run([node, '-e', "require('node:sqlite')"]).exitCode === 0
const deno = Bun.which('deno')
const RUNTIMES: [string, string[]][] = [
  ['bun', [process.execPath]],
  ...(node && hasSqlite ? [['node', [node]] satisfies [string, string[]]] : []),
  ...(deno ? [['deno', [deno, 'run', '-A']] satisfies [string, string[]]] : []),
]

const app = join(work, 'values.mjs')
beforeAll(async () => {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, 'sqlite-values-app.ts')],
    outdir: work,
    target: 'node',
    naming: 'values.mjs',
  })
  expect(built.logs).toEqual([])
})

test.each(RUNTIMES)('%s', (_, command) => {
  const { stdout, stderr } = run([...command, app])
  const text = stdout.toString()
  expect(text, stderr.toString()).toStartWith('{')
  expect(JSON.parse(text)).toEqual({
    values: vectors.values.map(({ value, text: written, type }) => ({
      written,
      type,
      kept: typeof value === 'boolean' ? Number(value) : value === 0 ? 0 : value,
    })),
    queries: vectors.queries.map(({ rows }) => rows),
    beyond: 'SQLite has 64 bits for a whole number: 9223372036854775808 does not fit.',
    // On each of the four ways that the app tries.
    refused: vectors.texts
      .filter((text) => text.several)
      .flatMap(() => Array.from({ length: 4 }, () => expect.stringContaining('one statement'))),
    large: 1,
    left: ['a', 'b', 'seen', 't'].map((name) => ({ name })),
  })
})

test('a Node without SQLite says which one has it', () => {
  if (!node) return
  const without = hasSqlite ? ['--no-experimental-sqlite'] : []
  const { exitCode, stderr } = run([node, ...without, app])
  expect(exitCode).not.toBe(0)
  expect(stderr.toString()).toContain('SQLite needs Node 22.13 or later')
})
