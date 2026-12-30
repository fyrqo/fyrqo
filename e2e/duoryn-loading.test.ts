/**
 * End-to-end: pages with a `+loading` page (`fixtures/duoryn-loading.ts`), in a server in Duoryn. A page that waits for
 * nothing never shows it, so the program answers. Skipped without the compiler (`FYRQO_DUORYN`) and where Duoryn has no
 * program for the system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type Both, bothServers, got, hasDuoryn } from './fixtures/duoryn-both.ts'
import {
  LOADING_FILES,
  LOADING_PATHS,
  REGION_FILES,
  REGION_PATHS,
} from './fixtures/duoryn-loading.ts'

describe.skipIf(!hasDuoryn)('pages with a loading page, in a server in Duoryn', () => {
  let app: ReturnType<typeof bothServers>
  let both: Both
  beforeAll(async () => {
    app = bothServers('duoryn-loading', LOADING_FILES)
    both = await app.serve('loading', '')
  }, 600_000)
  afterAll(() => app?.end())

  test('the program answers those that wait for nothing', () => {
    expect(both.log).toContain('Duoryn answers GET /, GET /data, GET /near/[id], and sends')
    const why = 'Visitors see the `+loading` page or the `fallback` of a `<Suspense>`'
    for (const place of ['/waits: line 2', '/inner: line 6'])
      expect(both.log).toContain(`${place}: ${why}`)
  })

  for (const path of LOADING_PATHS)
    test(`GET ${path}`, async () => {
      expect(await got(both.duo, path)).toEqual(await got(both.alone, path))
    })
})

describe.skipIf(!hasDuoryn)('pages with regions, in a server in Duoryn', () => {
  let app: ReturnType<typeof bothServers>
  let both: Both
  beforeAll(async () => {
    app = bothServers('duoryn-regions', REGION_FILES)
    both = await app.serve('regions', '')
  }, 600_000)
  afterAll(() => app?.end())

  test('the program answers where nothing waits in one', () => {
    expect(both.log).toContain('Duoryn answers')
    expect(both.log).toContain(
      'the `fallback` of a `<Suspense>` while a component of this page waits',
    )
  })

  for (const path of REGION_PATHS)
    test(`GET ${path}`, async () => {
      expect(await got(both.duo, path)).toEqual(await got(both.alone, path))
    })
})
