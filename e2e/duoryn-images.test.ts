/**
 * End-to-end: `<Image>` in the pages of a server in Duoryn (`fixtures/duoryn-images.ts`). Each page is asked of the same app
 * on Bun alone too, and the answers are the same. Skipped without the compiler (`FYRQO_DUORYN`) and where Duoryn has no
 * program for the system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type Both, bothServers, got, hasDuoryn } from './fixtures/duoryn-both.ts'
import { IMAGE_APPS, IMAGE_FILES, IMAGE_LIKE, IMAGE_PATHS } from './fixtures/duoryn-images.ts'

for (const [name, config] of Object.entries(IMAGE_APPS))
  describe.skipIf(!hasDuoryn)(`<Image> in a server in Duoryn: ${name}`, () => {
    let app: ReturnType<typeof bothServers>
    let both: Both
    beforeAll(async () => {
      app = bothServers('duoryn-images', IMAGE_FILES)
      both = await app.serve('images', config)
    }, 600_000)
    afterAll(() => app?.end())

    test('the program answers all routes', () =>
      expect(both.log).not.toContain('JavaScript answers'))

    for (const path of [...IMAGE_PATHS, ...IMAGE_LIKE])
      test(path, async () => {
        const [duo, alone] = [await got(both.duo, path), await got(both.alone, path)]
        expect(duo.body.replaceAll('<', '\n<')).toBe(alone.body.replaceAll('<', '\n<'))
        expect(duo).toEqual(alone)
        expect(duo.status).toBe(200)
      })

    test('the program does it itself', () =>
      both.withoutJavaScript(async () => {
        for (const path of IMAGE_PATHS) {
          const { body } = await got(both.duo, path, { signal: AbortSignal.timeout(2000) })
          expect(body, path).not.toContain('fyrqo-image')
        }
      }))
  })
