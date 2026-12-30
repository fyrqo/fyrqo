/**
 * End-to-end: `bindings` of the config, and an object of a package that a server in Duoryn calls itself
 * (`fixtures/duoryn-bindings.ts`). Each request is asked of the same app on Bun alone too, and the answers are the same.
 * Skipped without the compiler (`FYRQO_DUORYN`) and where Duoryn has no program for the system.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BOUND_CASES, BOUND_FILES, fillShelf, SHELF } from './fixtures/duoryn-bindings.ts'
import { type Both, bothServers, got, hasDuoryn } from './fixtures/duoryn-both.ts'

describe.skipIf(!hasDuoryn)('an object of a package in a server in Duoryn', () => {
  let app: ReturnType<typeof bothServers>
  let both: Both
  const shelf = mkdtempSync(join(tmpdir(), 'duoryn-shelf-'))
  /** What was called since the last test began, and by which form. */
  const calls = (): string[] =>
    readFileSync(join(shelf, 'calls'), 'utf8').split('\n').filter(Boolean)
  /** The answers of both for the same documents. */
  const answers = async (path: string, init: RequestInit = {}) => {
    const all: Awaited<ReturnType<typeof got>>[] = []
    for (const url of [both.alone, both.duo]) {
      fill()
      all.push(await got(url, path, init))
    }
    return all
  }
  const fill = (): void => fillShelf(shelf)

  beforeAll(async () => {
    app = bothServers('duoryn-bindings', BOUND_FILES)
    both = await app.serve('bindings', `bindings: { DB: './src/db.ts' }`, { [SHELF]: shelf })
  }, 600_000)
  beforeEach(fill)
  afterAll(async () => {
    await app?.end()
    rmSync(shelf, { recursive: true, force: true })
  })

  test('only what passes the object on, or calls what the file does not have, stays JavaScript', () => {
    const [, stays = ''] = both.log.split('JavaScript answers')
    expect(stays).toContain('/whole')
    expect(stays.match(/^ {2,}\/\S+/gm)?.length).toBe(2)
    expect(stays).toContain('that its Duoryn file does not have')
  })

  test('a method that the file does not have is never asked of it', async () => {
    const [alone, duo] = await answers('/clear/ann', { method: 'POST' })
    expect(duo).toEqual(alone)
    expect(duo?.body).toBe('{"cleared":true}')
    expect(calls()).toEqual(['javascript clear'])
  })

  for (const [path, called, init] of BOUND_CASES)
    test(`${init?.method ?? 'GET'} ${path}`, async () => {
      const [alone, duo] = await answers(path, init)
      expect(duo).toEqual(alone)
      expect(calls()).toEqual(called.map((name) => `duoryn ${name}`))
    })

  test('what a call that asks can not say, the JavaScript does', async () => {
    const [alone, duo] = await answers('/odd')
    expect(duo).toEqual(alone)
    expect(duo?.body).toBe('"odd one"')
    expect(calls()).toEqual(['duoryn odd', 'javascript odd'])
  })

  test('what only JavaScript can have before a change begins again there, and changes once', async () => {
    // The cut goes through the emoji.
    const path = `/short/${encodeURIComponent('an🎉a')}`
    const [alone, duo] = await answers(path, { method: 'POST' })
    expect(duo).toEqual(alone)
    expect(calls()).toEqual(['javascript put'])
  })

  test('a call that may have changed something is not made twice', async () => {
    const answer = await got(both.duo, '/odd', { method: 'POST' })
    expect(answer.status).toBe(500)
    expect(calls()).toEqual(['duoryn bump'])
    expect(both.written().duo.err + both.written().duo.out).toContain('may be done already')
  })

  test('the object is the one of the config on every server', async () => {
    const [alone, duo] = await answers('/whole')
    expect(duo).toEqual(alone)
    expect(duo?.body).toBe('true')
  })
})
