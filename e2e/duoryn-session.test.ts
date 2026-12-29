/**
 * End-to-end: `ctx.session` in a server in Duoryn (`fixtures/duoryn-session.ts`) gives the answers of Bun for each cookie
 * that a browser may send. Skipped without the compiler (`FYRQO_DUORYN`) and where Duoryn has no program for the system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type Both, bothServers, got, hasDuoryn } from './fixtures/duoryn-both.ts'
import {
  COOKIE,
  cookies,
  SECRETS,
  SESSION_ASKS,
  SESSION_FILES,
  SESSION_PLUGINS,
} from './fixtures/duoryn-session.ts'

const { mine, others } = await cookies()

/** An answer to compare: a cookie that is written now has another value each time. */
async function answer(url: string, path: string, method: string, cookie: string) {
  const { headers, ...rest } = await got(url, path, {
    method,
    headers: cookie ? { cookie } : {},
    redirect: 'manual',
  })
  // The length of an answer without a body: the program says it, Bun does not, and one that is passed on is `chunked`.
  const ofBody = ['content-length', 'transfer-encoding']
  const same = headers.filter(([name]) => method !== 'HEAD' || !ofBody.includes(name))
  return {
    ...rest,
    headers: same.map(([name, value]) => [name, value.replace(/=v1\.[^;]+/, '=v1')]),
  }
}

describe.skipIf(!hasDuoryn)('sessions in a server in Duoryn', () => {
  let app: ReturnType<typeof bothServers>
  let both: Both
  beforeAll(async () => {
    app = bothServers('duoryn-session', SESSION_FILES)
    both = await app.serve('session', SESSION_PLUGINS, { SESSION_SECRET: SECRETS })
  }, 600_000)
  afterAll(() => app?.end())

  test('only what changes the session, or has no type, stays in the JavaScript', () => {
    const kept = both.log.split('\n').filter((line) => / {2}\S*\/\S*: /.test(line))
    expect(kept.map((line) => line.trim().replace(/: .*/, '')).sort()).toEqual([
      '/in',
      '/other',
      '/out',
    ])
  })

  for (const [what, cookie] of [...mine, ...others])
    test(`${what}: the same answers`, async () => {
      for (const [path, method = 'GET'] of SESSION_ASKS)
        expect([path, await answer(both.duo, path, method, cookie)]).toEqual([
          path,
          await answer(both.alone, path, method, cookie),
        ])
    })

  test('an id is that of the session, and a new one for each visitor without', async () => {
    const [, session = ''] = mine.find(([what]) => what === 'a session') ?? []
    for (const url of [both.duo, both.alone]) {
      expect((await answer(url, '/id', 'GET', session)).body).toBe('{"id":"id-1"}')
      const [one, two] = [await answer(url, '/id', 'GET', ''), await answer(url, '/id', 'GET', '')]
      expect(one.body).toMatch(/^\{"id":"[\w-]{22}"\}$/)
      expect(one.body).not.toBe(two.body)
    }
  })

  test('the program reads a session that the JavaScript began', async () => {
    const made = await got(both.duo, '/in', { method: 'POST' })
    const line = made.headers.find(([name]) => name === 'set-cookie')?.[1] ?? ''
    expect(line).toStartWith(`${COOKIE}=v1.`)
    await both.withoutJavaScript(async () => {
      const init = {
        headers: { cookie: line.replace(/;.*/, '') },
        signal: AbortSignal.timeout(2000),
      }
      expect((await got(both.duo, '/app', init)).body).toBe('{"user":"ada"}')
    })
  })

  test('the program answers whoever has a good session or none', () =>
    both.withoutJavaScript(async () => {
      for (const [what, cookie] of mine) {
        const init = { headers: cookie ? { cookie } : {}, signal: AbortSignal.timeout(2000) }
        for (const path of ['/', '/plain', '/me', '/public'])
          expect([what, path, (await got(both.duo, path, init)).status]).toEqual([what, path, 200])
      }
    }))
})

describe.skipIf(!hasDuoryn)(
  'sessions without a key that can be used, in a server in Duoryn',
  () => {
    test('every answer is that of the JavaScript', async () => {
      const app = bothServers('duoryn-keyless', SESSION_FILES)
      try {
        for (const [i, secret] of ['', 'too short', `${SECRETS},short`].entries()) {
          const both = await app.serve(`keys-${i}`, SESSION_PLUGINS, { SESSION_SECRET: secret })
          for (const [path, method = 'GET'] of SESSION_ASKS)
            for (const [, cookie] of mine.slice(0, 4)) {
              const [duo, alone] = [
                await answer(both.duo, path, method, cookie),
                await answer(both.alone, path, method, cookie),
              ]
              expect([path, duo.status]).toEqual([path, alone.status])
            }
        }
      } finally {
        app.end()
      }
    }, 600_000)
  },
)
