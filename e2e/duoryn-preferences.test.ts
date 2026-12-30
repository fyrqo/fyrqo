/**
 * End-to-end: pages of an app with reader preferences (`fixtures/duoryn-preferences.ts`), in a server in Duoryn. Each
 * request is asked of the same app on Bun alone too, and the answers are the same. Skipped without the compiler
 * (`FYRQO_DUORYN`) and where Duoryn has no program for the system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type Both, bothServers, got, hasDuoryn } from './fixtures/duoryn-both.ts'
import {
  EARLY_FILE,
  PREFERENCE_APPS,
  PREFERENCE_FILES,
  SAVED,
} from './fixtures/duoryn-preferences.ts'

for (const [name, config] of Object.entries(PREFERENCE_APPS))
  describe.skipIf(!hasDuoryn)(`reader preferences, in a server in Duoryn: ${name}`, () => {
    let app: ReturnType<typeof bothServers>
    let both: Both
    beforeAll(async () => {
      app = bothServers('duoryn-preferences', PREFERENCE_FILES)
      both = await app.serve('preferences', config)
    }, 600_000)
    afterAll(() => app?.end())

    const cookie = name === 'its own cookie' ? 'mine' : 'fyrqo-prefs'
    const paths = ['/', '/live', '/still', '/api/size', '/none']

    test('the program answers all routes', () =>
      expect(both.log).not.toContain('JavaScript answers'))

    for (const [which, value] of Object.entries(SAVED))
      test(`a reader who has saved: ${which}`, async () => {
        const init = { headers: { cookie: `a=b; ${cookie}=${value}` } }
        for (const path of name === 'languages' ? [...paths, '/fr', '/fr/live'] : paths)
          expect(await got(both.duo, path, init), path).toEqual(await got(both.alone, path, init))
      })

    test('without a cookie', async () => {
      for (const path of paths)
        expect(await got(both.duo, path), path).toEqual(await got(both.alone, path))
    })

    test('the program does it itself', () =>
      both.withoutJavaScript(async () => {
        const init = {
          headers: { cookie: `${cookie}=${SAVED.both}` },
          signal: AbortSignal.timeout(2000),
        }
        const { status, body } = await got(both.duo, '/live', init)
        expect(status).toBe(200)
        expect(body).toContain(' data-text-size="large" data-look="c d"')
      }))
  })

describe.skipIf(!hasDuoryn)('a preference that is read before the page is drawn', () => {
  let app: ReturnType<typeof bothServers>
  let both: Both
  beforeAll(async () => {
    app = bothServers('duoryn-early', { ...PREFERENCE_FILES, ...EARLY_FILE })
    both = await app.serve('early', '')
  }, 600_000)
  afterAll(() => app?.end())

  test('stays JavaScript, with the reason', () => {
    expect(both.log).toContain('Only what a page draws knows what the reader has chosen')
    expect(both.log).toContain('/early')
  })

  test('has the same answer', async () => {
    const init = { headers: { cookie: `fyrqo-prefs=${SAVED.both}` } }
    expect(await got(both.duo, '/early', init)).toEqual(await got(both.alone, '/early', init))
  })
})
