/**
 * End-to-end: addresses without a route at a server in Duoryn, in an app with languages. Whatever says the language, the
 * answer is that of the app on Bun alone. Skipped without the compiler (`FYRQO_DUORYN`) and where Duoryn has no program
 * for the system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type Both, bothServers, got, hasDuoryn } from './fixtures/duoryn-both.ts'
import { languages, WAYS } from './fixtures/duoryn-i18n.ts'

const page = (title: string): string => `import type { ErrorProps } from 'fyrqo/router'
import { locale } from 'fyrqo/i18n'
export const head = { title: 'Nothing here' }
export default ({ status, message, url }: ErrorProps) => (
  <section title="${title}"><h1>Nothing here</h1><p>{locale()} {status} {message} {url.pathname}</p><a href="/about">Go on</a></section>
)
`
const catalog = (code: string, nothing: string, on: string): string =>
  `msgid ""\nmsgstr ""\n"Content-Type: text/plain; charset=UTF-8\\n"\n"Language: ${code}\\n"\n\nmsgid "Nothing here"\nmsgstr "${nothing}"\n\nmsgid "Go on"\nmsgstr "${on}"\n`
const FILES = {
  'src/locales/es.po': catalog('es', 'Nada aquí', 'Seguir'),
  'src/locales/ar.po': catalog('ar', 'لا شيء هنا', 'تابع'),
  'src/locales/ru.po': catalog('ru', 'Здесь ничего нет', 'Дальше'),
  'src/routes/+layout.tsx': `import type { JSX } from 'fyrqo'
import type { RequestContext } from 'fyrqo/server'
export const loader = ({ locale, path }: RequestContext) => ({ locale, path })
export default ({ data, children }: { data: { locale: string; path: string }; children?: JSX.Element }) => (
  <main lang={data.locale} title={data.path}>{children}</main>
)
`,
  'src/routes/+404.tsx': page('all'),
  'src/routes/docs/+page.tsx': 'export default () => <h1>Docs</h1>\n',
  'src/routes/docs/+404.tsx': page('docs'),
  'src/routes/about/+page.tsx': 'export default () => <h1>About</h1>\n',
  'src/routes/only/one/+page.tsx': 'export default () => <h1>One</h1>\n',
  'src/routes/api/hello/+server.ts':
    "import { json } from 'fyrqo/server'\nexport const GET = () => json('hello')\n",
  'public/notes.txt': 'notes\n',
}
const PATHS = ['/none', '/docs/none', '/docsnone', '/none?q=1', '/api/none', '/a.txt', '/only/two']
/** Written in a form or under a language that the JavaScript looks at. */
const ODD = ['/es-xx/none', '/es-xx/about', '/xx/docs/none', '/es/es/none', '/none/', '/no%20ne']
const SPEAKS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  nothing: {},
  Russian: { 'accept-language': 'ru,en;q=0.5' },
  'Spanish by cookie': { cookie: 'locale=es', 'accept-language': 'ar' },
}

describe.skipIf(!hasDuoryn)('addresses without a route in Duoryn, with languages', () => {
  for (const [way, { more, at, host, plugins = '' }] of Object.entries(WAYS))
    describe(way, () => {
      let app: ReturnType<typeof bothServers>
      let both: Both
      beforeAll(async () => {
        app = bothServers('duoryn-nowhere-languages', FILES)
        both = await app.serve('nowhere', `${languages(more)}, plugins: [${plugins}]`, {})
      }, 600_000)
      afterAll(() => app?.end())

      /** What a visitor of the page in the language `to` sends. */
      const init = (to: string, accept: string, more = {}): RequestInit => ({
        headers: {
          accept,
          'accept-encoding': 'identity',
          ...(host && { host: host(to) }),
          ...more,
        },
      })
      test('all of it is compiled', () => expect(both.log).not.toContain('JavaScript answers'))
      for (const path of [...PATHS, ...ODD])
        test(path, async () => {
          for (const to of ['en', 'es', 'ar', 'xx'])
            for (const [who, more] of Object.entries(SPEAKS))
              for (const accept of ['text/html', '*/*']) {
                const asked = init(to, accept, more)
                const [duo, right] = [
                  await got(both.duo, at(path, to), asked),
                  await got(both.alone, at(path, to), asked),
                ]
                expect(duo, `${at(path, to)}, ${who}, ${accept}`).toEqual(right)
              }
        })
      test('the program says so without the JavaScript', async () => {
        const waits: string[] = []
        await both.withoutJavaScript(async () => {
          for (const path of PATHS)
            for (const to of ['en', 'es', 'ar'])
              for (const accept of ['text/html', '*/*']) {
                const signal = AbortSignal.timeout(1500)
                await fetch(both.duo + at(path, to), { ...init(to, accept), signal }).catch(() =>
                  waits.push(at(path, to)),
                )
              }
        })
        expect(waits).toEqual([])
      })
    })
})
