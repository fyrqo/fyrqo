/**
 * End-to-end: an app in four languages (`fixtures/duoryn-i18n.ts`) on a server in Duoryn gives the answers of Bun, for each
 * way to tell the language of a request. Skipped without the compiler (`FYRQO_DUORYN`) and where Duoryn has no program
 * for the system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type Both, bothServers, got, hasDuoryn } from './fixtures/duoryn-both.ts'
import { I18N_FILES, I18N_HOOKS, languages, WAYS } from './fixtures/duoryn-i18n.ts'

const PATHS = [
  '/',
  '/terms',
  '/terms?long&a=1#x',
  '/terms?own',
  '/goods/bread',
  '/goods/milk?a=%22b%22',
  '/goods/none',
  '/only/1',
  '/made',
  '/go',
  '/go?to=/terms',
  '/go?to=https://example.com/',
  '/go?to=//example.com/x',
  '/text',
  '/api/hello',
  '/api/hello?n=3',
  '/nothing',
  '/terms/',
  '/?login',
]

/** What a browser says of its reader. */
const READERS: Readonly<Record<string, Record<string, string>>> = {
  nobody: {},
  'a header': { 'accept-language': 'ar;q=0.9, es;q=0.8, de' },
  'a cookie': { cookie: 'fyrqo-locale=ru', 'accept-language': 'es' },
  'a wrong cookie': { cookie: 'fyrqo-locale=xx' },
  'a robot': { 'accept-language': 'es', 'user-agent': 'Googlebot/2.1' },
}

async function answer(url: string, path: string, init: RequestInit) {
  const { headers, ...rest } = await got(url, path, init)
  const ofBody = ['content-length', 'transfer-encoding']
  // The time of a file is that of its build.
  const skip = init.method === 'HEAD' ? [...ofBody, 'last-modified'] : ['last-modified', ...ofBody]
  return { ...rest, headers: headers.filter(([name]) => !skip.includes(name)) }
}

for (const hooks of [false, true])
  describe.skipIf(!hasDuoryn)(
    `languages in a server in Duoryn${hooks ? ', with a hook' : ''}`,
    () => {
      let app: ReturnType<typeof bothServers>
      beforeAll(() => {
        app = bothServers('duoryn-languages', {
          ...I18N_FILES,
          ...(hooks ? { 'src/hooks.ts': I18N_HOOKS } : {}),
        })
      })
      afterAll(() => app?.end())

      for (const [i, [way, { more, at, host, plugins }]] of Object.entries(WAYS).entries())
        describe(way, () => {
          let both: Both
          beforeAll(async () => {
            both = await app.serve(`way${i}`, `${languages(more)}, plugins: [${plugins ?? ''}]`)
          }, 600_000)

          test('no route is left to the JavaScript', () => {
            // A file of a page can't tell by itself for which domain it is.
            const kept = host ? ['/made'] : []
            const said = both.log.split('JavaScript answers\n')[1] ?? ''
            expect([...said.matchAll(/^ {2}(\/\S*): /gm)].map(([, path]) => path)).toEqual(kept)
          })

          for (const [reader, headers] of Object.entries(READERS))
            test(`${reader}: the same answers`, async () => {
              for (const path of PATHS)
                for (const to of ['en', 'es', 'ar', 'ru', 'xx'])
                  for (const method of ['GET', 'HEAD', 'POST']) {
                    const init = {
                      method,
                      headers: { ...headers, ...(host ? { host: host(to) } : {}) },
                    }
                    const asked = `${method} ${at(path, to)}`
                    expect(await answer(both.duo, at(path, to), init), asked).toEqual(
                      await answer(both.alone, at(path, to), init),
                    )
                  }
            }, 60_000)

          test('the program alone answers', () =>
            both.withoutJavaScript(async () => {
              const paths = [
                '/',
                '/terms',
                '/goods/bread',
                '/api/hello',
                ...(host ? [] : ['/made']),
              ]
              for (const path of paths)
                for (const to of ['es', 'ru']) {
                  const address = path === '/api/hello' ? path : at(path, to)
                  const ask = {
                    headers: {
                      // The JavaScript makes the first compressed copy of a file.
                      'accept-encoding': 'identity',
                      cookie: `fyrqo-locale=${to}`,
                      ...(host ? { host: host(to) } : {}),
                    },
                    signal: AbortSignal.timeout(3000),
                  }
                  expect([address, (await got(both.duo, address, ask)).status]).toEqual([
                    address,
                    200,
                  ])
                }
            }))
        })
    },
  )
