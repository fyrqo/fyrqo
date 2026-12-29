/**
 * End-to-end: the hooks of an app before the routes of a server in Duoryn (`fixtures/duoryn-hooks.ts`). Each request is
 * asked of the same app on Bun alone too, and the answers are the same. Skipped without the compiler (`FYRQO_DUORYN`) and
 * where Duoryn has no program for the system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type Both, bothServers, got, hasDuoryn } from './fixtures/duoryn-both.ts'
import { HANDLE_CASES, HANDLE_FILES, HOOK_CASES, HOOK_FILES } from './fixtures/duoryn-hooks.ts'

describe.skipIf(!hasDuoryn)('hooks of an app before its routes in Duoryn', () => {
  let app: ReturnType<typeof bothServers>
  let both: Both
  beforeAll(async () => {
    app = bothServers('duoryn-hooks', HOOK_FILES)
    both = await app.serve('hooks', '')
  }, 600_000)
  afterAll(() => app?.end())

  test('the build compiles all routes', () => {
    expect(both.log).toMatch(
      /Duoryn answers (?=.*GET \/plain)(?=.*POST \/plain)(?=.*POST \/orders)/,
    )
    expect(both.log).toMatch(/Duoryn answers (?=.*GET \/users\/\[id\])(?=.*GET \/page)/)
    expect(both.log).not.toContain('JavaScript answers')
  })

  for (const [path, init] of HOOK_CASES)
    test(`${init.method ?? 'GET'} ${path} ${JSON.stringify(init.headers)}`, async () => {
      expect(await got(both.duo, path, init)).toEqual(await got(both.alone, path, init))
    })

  test('HEAD', async () => {
    const init = { method: 'HEAD', headers: { 'x-request-id': 'r-1' } }
    const [duo, alone] = [
      await got(both.duo, '/plain', init),
      await got(both.alone, '/plain', init),
    ]
    // The program says how long the answer to a GET is; Bun does not.
    duo.headers = duo.headers.filter(([name]) => name !== 'content-length')
    expect(duo).toEqual(alone)
  })

  test('a request without an id gets a new one, and each a different one', async () => {
    const ids = await Promise.all(
      Array.from({ length: 200 }, async () => {
        const { id }: { id: string } = await (await fetch(`${both.duo}/plain`)).json()
        return id
      }),
    )
    for (const id of ids)
      expect(id).toMatch(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/)
    expect(new Set(ids).size).toBe(ids.length)
  })

  test('the program runs the hooks itself', () =>
    both.withoutJavaScript(async () => {
      for (const path of [
        '/plain',
        '/plain?late',
        '/plain?stop=answer',
        '/plain?stop=throw',
        '/page',
      ]) {
        const answer = await fetch(both.duo + path, { signal: AbortSignal.timeout(2000) })
        expect(answer.headers.get('x-hook'), path).toBe(path.endsWith('answer') ? 'gate' : 'first')
        await answer.text()
      }
    }))
})

describe.skipIf(!hasDuoryn)('`handle` around the hooks and routes of an app in Duoryn', () => {
  let app: ReturnType<typeof bothServers>
  let both: Both
  beforeAll(async () => {
    app = bothServers('duoryn-handle', HANDLE_FILES)
    both = await app.serve('handle', '')
  }, 600_000)
  afterAll(() => app?.end())

  test('the build compiles all routes', () => {
    expect(both.log).toMatch(/Duoryn answers (?=.*GET \/plain)(?=.*POST \/orders)(?=.*GET \/page)/)
    expect(both.log).not.toContain('JavaScript answers')
  })

  for (const [path, init] of HANDLE_CASES)
    test(`${init.method ?? 'GET'} ${path} ${JSON.stringify(init.headers)}`, async () => {
      expect(await got(both.duo, path, init)).toEqual(await got(both.alone, path, init))
    })

  test('the program runs it itself', () =>
    both.withoutJavaScript(async () => {
      for (const path of [
        '/plain',
        '/plain?handle=pass',
        '/plain?handle=answer',
        '/page',
        '/asked',
      ]) {
        const answer = await fetch(both.duo + path, { signal: AbortSignal.timeout(2000) })
        const own = answer.headers.has('x-early') || path.endsWith('pass')
        expect(answer.headers.has('x-handle'), path).toBe(!own)
        await answer.text()
      }
    }))
})
