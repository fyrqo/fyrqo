/**
 * End-to-end: functions of an app that take the context of a request (`fixtures/duoryn-contexts.ts`), in a server in
 * Duoryn. Each request is asked of the same app on Bun alone too, and the answers are the same. Skipped without the
 * compiler (`FYRQO_DUORYN`) and where Duoryn has no program for the system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type Both, bothServers, got, hasDuoryn } from './fixtures/duoryn-both.ts'
import { CONTEXT_CASES, CONTEXT_FILES } from './fixtures/duoryn-contexts.ts'

describe.skipIf(!hasDuoryn)('functions with the context, in a server in Duoryn', () => {
  let app: ReturnType<typeof bothServers>
  let both: Both
  beforeAll(async () => {
    app = bothServers('duoryn-contexts', CONTEXT_FILES)
    both = await app.serve('contexts', '')
  }, 600_000)
  afterAll(() => app?.end())

  test('the program answers all routes', () => expect(both.log).not.toContain('JavaScript answers'))

  for (const [path, init] of CONTEXT_CASES)
    test(`${init.method ?? 'GET'} ${path} ${JSON.stringify(init.headers)}`, async () => {
      expect(await got(both.duo, path, init)).toEqual(await got(both.alone, path, init))
    })

  test('the program itself calls them', () =>
    both.withoutJavaScript(async () => {
      const init = { headers: { cookie: 'name=ada' }, signal: AbortSignal.timeout(2000) }
      const answer = await got(both.duo, '/items/7?role=admin', init)
      expect(answer.status).toBe(200)
      expect(Object.fromEntries(answer.headers)).toMatchObject({ 'x-role': 'admin' })
    }))
})
