/**
 * End-to-end: `app.trailingSlash` (`fixtures/duoryn-slashes.ts`), in a server in Duoryn. Each address is asked of the same
 * app on Bun alone too, and the answers are the same. Skipped without the compiler (`FYRQO_DUORYN`) and where Duoryn has no
 * program for the system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type Both, bothServers, got, hasDuoryn } from './fixtures/duoryn-both.ts'
import { ADDRESSES, SLASH_APPS, SLASH_FILES } from './fixtures/duoryn-slashes.ts'

/** What a visitor gets as text, of servers with one name. */
async function seen(url: string, path: string, init: RequestInit): Promise<string> {
  const named = new Headers(init.headers)
  named.set('host', 'shop.example')
  const { status, body, headers } = await got(url, path, { ...init, headers: named })
  // Two compressors make the same text of another length.
  const packed = headers.some(([key]) => key === 'content-encoding')
  const own = headers.filter(([key]) => !(packed && key === 'content-length'))
  const said = own.map(([key, value]) => `${key}: ${value}`)
  return [status, ...said, body.replaceAll(/( still)+/g, '')].join('\n')
}

for (const [name, config] of Object.entries(SLASH_APPS))
  describe.skipIf(!hasDuoryn)(`trailingSlash in a server in Duoryn: ${name}`, () => {
    let app: ReturnType<typeof bothServers>
    let both: Both
    beforeAll(async () => {
      app = bothServers('duoryn-slashes', SLASH_FILES)
      both = await app.serve('slashes', config)
    }, 600_000)
    afterAll(() => app?.end())

    const all = name.includes('languages')
      ? [...ADDRESSES, ...ADDRESSES.filter((one) => /^\/[^/]/.test(one)).map((one) => `/fr${one}`)]
      : ADDRESSES
    const same = async (init: RequestInit): Promise<void> => {
      const wrong: unknown[] = []
      for (const path of all) {
        const [duo, alone] = [await seen(both.duo, path, init), await seen(both.alone, path, init)]
        if (duo !== alone) wrong.push({ path, duo, alone })
      }
      expect(wrong).toEqual([])
    }

    test('the program answers all routes', () =>
      expect(both.log).not.toContain('JavaScript answers'))
    test('GET', () => same({}))
    test('HEAD', () => same({ method: 'HEAD' }))
    test('GET of a browser that takes compressed answers, in French', () =>
      same({
        headers: { accept: 'text/html', 'accept-encoding': 'br', 'accept-language': 'fr,en;q=0.5' },
      }))
    test('POST', () =>
      same({ method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } }))
    if (name.includes('versions'))
      test('with a version', () => same({ headers: { 'x-version': '1' } }))

    test('the program does it itself', () =>
      both.withoutJavaScript(async () => {
        const end = name.startsWith('never') ? '' : '/'
        const root = name.endsWith('languages and a site') ? '/en' : ''
        for (const path of ['/about', '/still', '/items/7']) {
          const init = { signal: AbortSignal.timeout(2000) }
          expect((await got(both.duo, root + path + end, init)).status, path).toBe(200)
        }
        // A canonical link made of the address names the page, and not a redirect to it.
        const { body } = await got(both.duo, `${root}/linked${end}`, {})
        const slash = name.startsWith('always') ? '/' : ''
        expect(body).toContain(`/linked${slash}">`)
        expect(body).toContain(`<title>At ${root}/linked${slash}</title>`)
        // With `app.site`, the program writes the link of a page that has none.
        if (name.endsWith(', with a site')) {
          const about = await got(both.duo, `/about${end}?a=1`, {})
          const of = `https://shop.example/about${slash}?a=1`
          expect(about.body).toContain(`<link rel="canonical" href="${of}">`)
        }
      }))
  })
