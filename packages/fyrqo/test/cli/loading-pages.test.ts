/** The `+loading` pages that the build writes for the client router. */

import { afterEach, expect, mock, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { LoadingPage } from '#router/match'
import { loadingPages } from '../../src/cli/loading-pages.ts'
import { buildApp, linkFyrqo, projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterEach(remove)

/** What each path gets of `pages`. */
const shown = (pages: LoadingPage[], paths: string[]): Record<string, string | undefined> =>
  Object.fromEntries(paths.map((path) => [path, pages.find((p) => path.match(p.test))?.html]))

/** The pages of these folders in English, Spanish and Portuguese, each with the name of its folder as its HTML. */
const pagesOf = (
  routing: 'prefix' | 'prefix-except-source' | 'domain',
  ...folders: string[]
): LoadingPage[] =>
  loadingPages(() => folders.map((pattern) => ({ pattern, html: pattern })), {
    source: 'en',
    locales: ['en', 'es', 'pt-BR'],
    routing,
    catalogs: {},
    patterns: ['/', '/about', '/about/team', '/caf%C3%A9/[id]', '/[slug]'],
    pathTranslations: {
      es: {
        '/about': '/acerca',
        '/about/team': '/acerca/equipo',
        '/caf%C3%A9/[id]': '/caf%C3%A9s/[id]',
      },
      'pt-BR': { '/about/team': '/about/equipe' },
    },
  })

test('a page is for the addresses of its folder in every language, by the names it has there', () => {
  const pages = pagesOf('prefix-except-source', '/about/team', '/caf%C3%A9', '/about', '/[slug]')
  const expected = {
    '/about': '/about',
    '/about/team/7': '/about/team',
    '/en/about/team': '/about/team',
    '/es/acerca/': '/about',
    '/es/acerca/equipo/7': '/about/team',
    '/pt-BR/about/equipe': '/about/team',
    '/caf%C3%A9/1': '/caf%C3%A9',
    '/es/caf%C3%A9s/1': '/caf%C3%A9',
    // A link that is older than the names leads there still.
    '/es/about/team': '/about/team',
    // The names of one language are none in another.
    '/acerca/equipo': '/[slug]',
    '/pt-BR/acerca': '/[slug]',
    // A language is no folder, and a folder can start as one does.
    '/es': undefined,
    '/es/': undefined,
    '/es/hola': '/[slug]',
    '/essay': '/[slug]',
  }
  expect(shown(pages, Object.keys(expected))).toEqual(expected)
  // A host names the language of a domain: any of them can be meant.
  const domains = { '/acerca/equipo': '/about/team', '/about/x': '/about', '/es/acerca': '/[slug]' }
  expect(
    shown(pagesOf('domain', '/about/team', '/about', '/[slug]'), Object.keys(domains)),
  ).toEqual(domains)
  // The page of the whole app is for its home page too, in each language.
  expect(shown(pagesOf('prefix', '/'), ['/', '/es', '/pt-BR/about/equipe'])).toEqual({
    '/': '/',
    '/es': '/',
    '/pt-BR/about/equipe': '/',
  })
})

test('a name that a language gives to another folder shows the page of that one, or none', () => {
  const folders = ['/docs', '/help', '/messages', '/news', '/shop', '/store']
  const pages = (routing: 'prefix-except-source' | 'domain'): LoadingPage[] =>
    loadingPages(() => folders.map((pattern) => ({ pattern, html: pattern })), {
      source: 'en',
      locales: ['en', 'de'],
      routing,
      catalogs: {},
      patterns: ['/docs/[id]', '/help', '/messages', '/news/[id]', '/shop/[id]', '/store/[id]'],
      pathTranslations: {
        de: {
          '/docs/[id]': '/help/[id]',
          '/messages': '/nachrichten',
          '/news/[id]': '/nachrichten/[id]',
          '/shop/[id]': '/laden/[id]',
          '/store/[id]': '/shop/[id]',
        },
      },
    })
  const expected = {
    '/shop/1': '/shop',
    '/de/shop/1': '/store',
    '/de/laden/1': '/shop',
    '/en/store/1': '/store',
    // Pages of two folders are there: the address does not say whose it is.
    '/de/nachrichten/1': undefined,
    '/de/help/1': undefined,
    '/news/1': '/news',
    // A folder that has no name left in a language is not for all of its addresses.
    '/help': '/help',
    '/de/impressum': undefined,
  }
  expect(shown(pages('prefix-except-source'), Object.keys(expected))).toEqual(expected)
  // Without a language in the address, a name that two of them use is that of the source language.
  const domains = { '/shop/1': '/shop', '/laden/1': '/shop', '/nachrichten/1': undefined }
  expect(shown(pages('domain'), Object.keys(domains))).toEqual(domains)
})

test('a page says in each language what its translation says, and is there once where that is the same', async () => {
  const root = linkFyrqo(
    create({
      'fyrqo.config.ts': `export default {
  navigation: 'client',
  i18n: { source: 'en', locales: ['en', 'es', 'fr'], translatePaths: true },
}`,
      'src/routes/guide/+loading.tsx':
        "import { locale } from 'fyrqo/i18n'\nexport default () => <p lang={locale()}>One moment</p>",
      'src/routes/guide/[page]/+page.tsx': 'export default () => <p>Guide</p>',
      'src/routes/shop/+loading.tsx': 'export default () => <hr />',
      'src/routes/shop/+page.tsx': 'export default () => <p>Shop</p>',
      'src/locales/es.po': `msgid ""
msgstr "Language: es\\n"

msgid "One moment"
msgstr "Un momento"

msgctxt "route"
msgid "guide"
msgstr "guia"
`,
    }),
  )
  const { clientDir } = await buildApp(root)
  const [file = ''] = new Bun.Glob('**/loading-*.json').scanSync({ cwd: clientDir })
  const pages: LoadingPage[] = JSON.parse(readFileSync(join(clientDir, file), 'utf8'))
  expect(pages.map(({ test, ...said }) => said)).toEqual([
    {
      html: '<p lang="en">One moment</p>',
      in: { es: '<p lang="es">Un momento</p>', fr: '<p lang="fr">One moment</p>' },
    },
    { html: '<hr>' },
  ])
  expect(shown(pages, ['/es/guia/a', '/fr/guide/a', '/es/shop'])).toEqual({
    '/es/guia/a': '<p lang="en">One moment</p>',
    '/fr/guide/a': '<p lang="en">One moment</p>',
    '/es/shop': '<hr>',
  })
}, 20_000)

test.each([
  ['one language', ''],
  ['several', "i18n: { source: 'en', locales: ['en', 'es'] },"],
])(
  'an effect of a component that waits does not run in the build (%s)',
  async (_, i18n) => {
    const ran = mock()
    Reflect.set(globalThis, 'loadingEffect', ran)
    const root = linkFyrqo(
      create({
        'fyrqo.config.ts': `export default { navigation: 'client', ${i18n} }`,
        'src/components/Later.tsx': `import { effect } from 'fyrqo'
export async function Later() {
  await null
  effect(() => globalThis.loadingEffect())
  return <p>Later</p>
}
`,
        'src/routes/+loading.tsx':
          "import { Later } from '../components/Later.tsx'\nexport default () => <Later />",
        'src/routes/+page.tsx': 'export default () => <p>Home</p>',
      }),
    )
    await buildApp(root)
    expect(ran).not.toHaveBeenCalled()
  },
  20_000,
)
