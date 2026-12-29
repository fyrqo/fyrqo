/**
 * End-to-end: cookies that hooks set (`fixtures/duoryn-cookies.ts`), in a server in Duoryn. Each request is asked of the same app on Bun alone too, and the answers are the same. Skipped without the
 * compiler (`FYRQO_DUORYN`) and where Duoryn has no program for the system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type Both, bothServers, got, hasDuoryn } from './fixtures/duoryn-both.ts'
import { COOKIE_CASES, COOKIE_FILES } from './fixtures/duoryn-cookies.ts'

describe.skipIf(!hasDuoryn)('cookies of hooks, in a server in Duoryn', () => {
  let app: ReturnType<typeof bothServers>
  let both: Both
  beforeAll(async () => {
    app = bothServers('duoryn-cookies', COOKIE_FILES)
    both = await app.serve('cookies', '')
  }, 600_000)
  afterAll(() => app?.end())

  test('only the route that reads such a cookie again stays JavaScript', () => {
    expect(both.log).toContain('Duoryn answers GET /plain, POST /plain, DELETE /plain, GET /,')
    expect(both.log).toContain('/again: line 4: The cookie `theme` may be set by a hook')
  })

  for (const [path, init] of COOKIE_CASES)
    test(`${init.method ?? 'GET'} ${path} ${JSON.stringify(init.headers)}`, async () => {
      expect(await got(both.duo, path, init)).toEqual(await got(both.alone, path, init))
    })

  test('the program itself runs the hooks', () =>
    both.withoutJavaScript(async () => {
      const init = { signal: AbortSignal.timeout(2000) }
      const answer = await got(both.duo, '/plain?theme=light', init)
      expect(answer.status).toBe(200)
      expect(answer.headers.filter(([name]) => name === 'set-cookie')).toHaveLength(2)
    }))
})
