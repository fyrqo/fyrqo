/**
 * End-to-end: pages with a `search` schema (`fixtures/duoryn-search.ts`), in a server in Duoryn. Each request is asked of
 * the same app on Bun alone too, and the answers are the same. Skipped without the compiler (`FYRQO_DUORYN`) and where
 * Duoryn has no program for the system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type Both, bothServers, got, hasDuoryn } from './fixtures/duoryn-both.ts'
import { SEARCH_FILES, SEARCH_PATHS } from './fixtures/duoryn-search.ts'

const APPS = { defaults: '', '400': "routes: { invalidSearch: '400' }" }

for (const [name, config] of Object.entries(APPS))
  describe.skipIf(!hasDuoryn)(`pages with a search, in a server in Duoryn: ${name}`, () => {
    let app: ReturnType<typeof bothServers>
    let both: Both
    beforeAll(async () => {
      app = bothServers(`duoryn-search-${name}`, SEARCH_FILES)
      both = await app.serve('search', config)
    }, 600_000)
    afterAll(() => app?.end())

    test('the program answers all pages', () =>
      expect(both.log).not.toContain('JavaScript answers'))

    for (const path of SEARCH_PATHS)
      test(`GET ${path}`, async () => {
        expect(await got(both.duo, path)).toEqual(await got(both.alone, path))
      })

    for (const [method = '', path = ''] of [
      ['DELETE', '/api/list?page=2'],
      ['DELETE', '/api/list?page=x'],
      ['PUT', '/api/list'],
      ['PUT', '/api/list?page=x'],
      ['HEAD', '/closed?n=x'],
    ])
      test(`${method} ${path}`, async () => {
        const asked = (url: string) => got(url, path, { method, headers: { origin: url } })
        expect(await asked(both.duo)).toEqual(await asked(both.alone))
      })

    test('behind a guard that lets it pass', async () => {
      const init = { headers: { 'x-key': 'k' } }
      for (const path of ['/closed', '/closed?n=5', '/closed?n=x'])
        expect(await got(both.duo, path, init), path).toEqual(await got(both.alone, path, init))
    })

    test('without the JavaScript, where the query fits', () =>
      both.withoutJavaScript(async () => {
        const init = { signal: AbortSignal.timeout(2000) }
        for (const path of [
          '/?page=3&q=a',
          '/list/7?tag=a&tag=b',
          '/loads?n=4',
          '/whole?a=5',
          '/api/list?page=2',
          '/api/both/4?n=5',
        ])
          expect((await got(both.duo, path, init)).status, path).toBe(200)
      }))
  })
