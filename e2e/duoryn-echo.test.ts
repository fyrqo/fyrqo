/**
 * End-to-end: endpoints of a server in Duoryn that show all of their checked input (`fixtures/duoryn-echo.ts`). A body may
 * have more fields than the type says, which JavaScript shows as well: each request gets the same answer from Bun alone.
 * Skipped without the compiler (`FYRQO_DUORYN`) and where Duoryn has no program for the system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type Both, bothServers, got, hasDuoryn } from './fixtures/duoryn-both.ts'
import { BODIES, ECHO_FILES, FINDS } from './fixtures/duoryn-echo.ts'

const POSTED = [
  'POST /hello',
  'POST /order',
  'PUT /order',
  'PATCH /order',
  'DELETE /order',
  'POST /sum',
]

const sent = (method: string, body: string): RequestInit => ({
  method,
  body,
  headers: { 'content-type': 'application/json' },
})

describe.skipIf(!hasDuoryn)('checked input that an endpoint in Duoryn shows', () => {
  let app: ReturnType<typeof bothServers>
  let both: Both
  beforeAll(async () => {
    app = bothServers('duoryn-echo', ECHO_FILES)
    both = await app.serve('echo', '')
  }, 600_000)
  afterAll(() => app?.end())

  test('the build compiles all of them', () => {
    expect(both.log).not.toContain('JavaScript answers')
  })

  for (const at of POSTED)
    test(at, async () => {
      const [method = '', path = ''] = at.split(' ')
      for (const [name, body] of Object.entries(BODIES)) {
        const [duo, alone] = [both.duo, both.alone].map((url) => got(url, path, sent(method, body)))
        expect([name, await duo]).toEqual([name, await alone])
      }
    })

  test('the parameters of an address', async () => {
    for (const path of FINDS)
      expect([path, await got(both.duo, path)]).toEqual([path, await got(both.alone, path)])
  })

  test('the program answers all that has no other names', () =>
    both.withoutJavaScript(async () => {
      const ask = async (path: string, init: RequestInit = {}): Promise<number> => {
        const answer = await fetch(both.duo + path, { ...init, signal: AbortSignal.timeout(2000) })
        await answer.arrayBuffer()
        return answer.status
      }
      expect(await ask('/hello', sent('POST', BODIES['a short one'] ?? ''))).toBe(200)
      for (const name of [
        'a whole order',
        'an order without what may be missing',
        'an order with a time in it',
      ])
        expect([name, await ask('/order', sent('POST', BODIES[name] ?? ''))]).toEqual([name, 201])
      expect(await ask('/order', sent('PUT', BODIES['a whole order'] ?? ''))).toBe(200)
      expect(await ask('/order', sent('DELETE', BODIES['a list'] ?? ''))).toBe(200)
      expect(await ask('/sum', sent('POST', BODIES['an order with more in a list'] ?? ''))).toBe(
        200,
      )
      for (const path of FINDS.slice(0, 4)) expect([path, await ask(path)]).toEqual([path, 200])
    }))
})
