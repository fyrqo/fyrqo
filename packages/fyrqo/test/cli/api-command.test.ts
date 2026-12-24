import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apiCommand } from '../../src/cli/api-command.ts'

const dir = mkdtempSync(join(tmpdir(), 'fyrqo-api-diff-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const doc = (paths: Record<string, unknown>) =>
  JSON.stringify({ openapi: '3.1.0', info: { title: 'T', version: '1' }, paths })
const get = { get: { responses: { 200: { description: 'OK' } } } }
writeFileSync(join(dir, 'old.json'), doc({ '/a': get, '/b': get }))
// `/b` removed (breaking), `/c` added (not).
writeFileSync(join(dir, 'new.json'), doc({ '/a': get, '/c': get }))
writeFileSync(
  join(dir, 'same.yaml'),
  'openapi: 3.1.0\ninfo: { title: T, version: "1" }\npaths: {}\n',
)
writeFileSync(join(dir, 'broken.json'), '{"openapi": ')

const run = (...args: string[]) => apiCommand(['diff', ...args], dir)

test('exit codes: 0 compared, 1 breaking with --fail-on breaking, 2 a wrong command or document', async () => {
  expect(await run('old.json', 'new.json')).toEqual({
    out: 'breaking      GET /b: removed\nnon-breaking  GET /c: added\n1 breaking, 1 non-breaking',
    code: 0,
  })
  expect((await run('old.json', 'new.json', '--fail-on', 'breaking')).code).toBe(1)
  expect((await run('--fail-on', 'breaking', 'old.json', 'old.json')).code).toBe(0)
  expect((await run('new.json', 'old.json', '--fail-on', 'breaking')).code).toBe(1)
  expect((await run('same.yaml', 'same.yaml', '--fail-on', 'breaking')).out).toBe('No changes.')
  expect(await run('old.json')).toMatchObject({ code: 2, out: expect.stringContaining('Usage:') })
  expect(await apiCommand(['verify'], dir)).toMatchObject({ code: 2 })
  expect(await run('old.json', 'new.json', '--fail-on', 'everything')).toMatchObject({
    code: 2,
    out: expect.stringContaining('--fail-on takes `breaking`'),
  })
  expect(await run('old.json', 'missing.json')).toMatchObject({
    code: 2,
    out: expect.stringContaining('missing.json:'),
  })
  expect((await run('old.json', 'broken.json')).code).toBe(2)
  // An option of other commands, which this one does not read.
  expect(await run('old.json', 'old.json', '--exclude', '/a')).toMatchObject({
    code: 2,
    out: expect.stringContaining('Usage:'),
  })
})

test('--json: the counts and every change', async () => {
  const r = await run('old.json', 'new.json', '--json')
  expect(JSON.parse(r.out)).toEqual({
    breaking: 1,
    nonBreaking: 1,
    changes: [
      { breaking: true, at: 'GET /b', change: 'removed' },
      { breaking: false, at: 'GET /c', change: 'added' },
    ],
  })
})

test('a URL is fetched; the CLI exits with the code', async () => {
  const served = (async (url: string) =>
    new Response(url.endsWith('/old') ? doc({ '/a': get }) : doc({}), {
      headers: { 'content-type': 'application/json' },
    })) as unknown as typeof fetch
  const r = await apiCommand(
    ['diff', 'https://x.example/old', 'https://x.example/new', '--fail-on', 'breaking'],
    dir,
    served,
  )
  expect(r).toEqual({ out: 'breaking      GET /a: removed\n1 breaking, 0 non-breaking', code: 1 })
  const bin = join(import.meta.dir, '..', '..', 'bin', 'fyrqo.ts')
  const cli = (...args: string[]) =>
    Bun.spawnSync([process.execPath, bin, 'api', 'diff', ...args], { cwd: dir }).exitCode
  expect(cli('old.json', 'new.json', '--fail-on', 'breaking')).toBe(1)
  expect(cli('old.json', 'new.json')).toBe(0)
  expect(cli('old.json')).toBe(2)
})
