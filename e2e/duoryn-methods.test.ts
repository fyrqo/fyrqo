/**
 * End-to-end: the hooks of single methods, `route({ before, after })` (`fixtures/duoryn-methods.ts`), in a server in
 * Duoryn. Each request is asked of the same app on Bun alone too, and the answers are the same. Skipped without the
 * compiler (`FYRQO_DUORYN`) and where Duoryn has no program for the system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type Both, bothServers, got, hasDuoryn } from './fixtures/duoryn-both.ts'
import { METHOD_CASES, METHOD_FILES } from './fixtures/duoryn-methods.ts'

describe.skipIf(!hasDuoryn)('the hooks of a method, in a server in Duoryn', () => {
  let app: ReturnType<typeof bothServers>
  let both: Both
  beforeAll(async () => {
    app = bothServers('duoryn-methods', METHOD_FILES)
    both = await app.serve('methods', '')
  }, 600_000)
  afterAll(() => app?.end())

  test('the program answers all routes', () => expect(both.log).not.toContain('JavaScript answers'))

  for (const [path, init] of METHOD_CASES)
    test(`${init.method ?? 'GET'} ${path} ${JSON.stringify(init.headers)}`, async () => {
      const [duo, alone] = [await got(both.duo, path, init), await got(both.alone, path, init)]
      // Bun says nothing of the length of what it leaves out for HEAD.
      const said = duo.headers.filter(
        ([name]) => init.method !== 'HEAD' || name !== 'content-length',
      )
      expect({ ...duo, headers: said }).toEqual(alone)
    })

  test('the program itself runs them', () =>
    both.withoutJavaScript(async () => {
      const init = { headers: { 'x-user': 'ada' }, signal: AbortSignal.timeout(2000) }
      const answer = await got(both.duo, '/items/7', init)
      expect(answer.status).toBe(200)
      expect(Object.fromEntries(answer.headers)).toMatchObject({ 'x-seen': '200', 'x-id': '7' })
    }))
})
