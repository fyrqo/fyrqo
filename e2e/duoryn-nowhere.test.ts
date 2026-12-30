/**
 * End-to-end: addresses without a route at a server in Duoryn. Whatever is asked, the answer is that of the app on Bun
 * alone. Skipped without the compiler (`FYRQO_DUORYN`) and where Duoryn has no program for the system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type Both, bothServers, got, hasDuoryn } from './fixtures/duoryn-both.ts'

/** Addresses that only the program knows to be nobody's. */
const PLAIN = [
  '/none',
  '/none/of/these',
  '/none?q=a%20b&q=%3Cb%3E',
  '/wp-login.php',
  '/a.b.c',
  '/About',
  '/api',
  '/files/none.txt',
  '/_next/data.json',
  '/x~y_z-1',
]
/** Those that the JavaScript looks at, as they may be somebody's or are written in an unusual form. */
const ODD = [
  '/_fyrqo/none',
  '/_fyrqo/assets/none.js',
  '/.env',
  '/.well-known/none',
  '/none/',
  '//none',
  '/none//x',
  '/no%20ne',
  '/%E0',
  '/%2e%2e/none',
  '/none/%2F',
  '/z%C3%BCrich',
  '/a.',
  '/a:b',
  '/a@b',
  '/notes.txt',
  '/robots',
  '/docs/none',
  '/docs',
  '/item/a/b',
]
const HTML = {
  headers: { accept: 'text/html,application/xhtml+xml', 'accept-encoding': 'identity' },
}
const ANY = { headers: { accept: '*/*', 'accept-encoding': 'identity' } }

const PAGES = {
  'src/routes/+page.tsx': 'export default () => <h1>Shop</h1>\n',
  'src/routes/about/+page.tsx': 'export default () => <h1>About</h1>\n',
  'src/routes/item/[id]/+page.tsx':
    'export default ({ params }: { params: { id: string } }) => <h1>{params.id}</h1>\n',
  'src/routes/api/hello/+server.ts':
    "import { json } from 'fyrqo/server'\nexport const GET = () => json('hello')\n",
  'public/notes.txt': 'notes\n',
}
const LAYOUT = `import type { JSX } from 'fyrqo'
import type { RequestContext } from 'fyrqo/server'
export const head = { title: 'Shop', links: [{ rel: 'icon', href: '/icon.svg' }] }
export const loader = ({ url, cookies }: RequestContext) => ({ path: url.pathname, seen: cookies.get('seen') ?? 'no' })
export default function Layout({ data, children }: { data: { path: string; seen: string }; children?: JSX.Element }) {
  return <main title={data.path} class={data.seen}><nav><a href="/">Shop</a></nav>{children}</main>
}
`
const MISSING = `import type { ErrorProps } from 'fyrqo/router'
export const head = { title: 'Nothing here', meta: [{ name: 'robots', content: 'noindex' }] }
export default function Missing({ status, message, url, stack }: ErrorProps) {
  return <section><h1>{status}: {message}</h1><p>{url.pathname}{url.search}</p>{stack && <pre>{stack}</pre>}</section>
}
`

interface App {
  readonly name: string
  readonly files: Readonly<Record<string, string>>
  readonly options: string
  /** What the build says that stays JavaScript of these addresses. */
  readonly stays?: string
  /** What the program answers without the JavaScript, if not all of `PLAIN`. */
  readonly asked?: readonly string[]
  /** The program draws the page itself. */
  readonly draws: boolean
}
const APPS: readonly App[] = [
  { name: 'no page of its own', files: PAGES, options: '', draws: true },
  {
    name: 'a page in a layout',
    files: { ...PAGES, 'src/routes/+layout.tsx': LAYOUT, 'src/routes/+404.tsx': MISSING },
    options: `app: { trailingSlash: 'ignore' }, plugins: [etag(), compression(), requestId()]`,
    draws: true,
  },
  {
    name: 'the page of all errors, sessions and header rules',
    files: {
      ...PAGES,
      'src/routes/+error.tsx': MISSING,
      'src/hooks.ts': `import type { Before } from 'fyrqo/server'
const user: Before = ({ setHeader }) => { setHeader('x-hook', 'ran'); return { locals: { user: 'Ada' } } }
export const before = [user]
`,
    },
    options: `plugins: [sessions()], headers: { '/**': { 'x-all': '1' } }`,
    draws: true,
  },
  {
    name: 'a folder with a page of its own',
    files: {
      ...PAGES,
      'src/routes/+404.tsx': MISSING,
      'src/routes/docs/+page.tsx': 'export default () => <h1>Docs</h1>\n',
      'src/routes/docs/+404.tsx': 'export default () => <h1>No such page of the docs</h1>\n',
    },
    options: '',
    draws: true,
  },
  {
    name: 'a page behind a guard',
    files: {
      ...PAGES,
      'src/routes/+layout.tsx': `import type { JSX } from 'fyrqo'
import { redirect } from 'fyrqo/server'
export const guard = ({ url }: { url: URL }) => { if (url.searchParams.has('q')) throw redirect('/about') }
export default ({ children }: { children?: JSX.Element }) => <main>{children}</main>
`,
      'src/routes/+404.tsx': MISSING,
    },
    options: '',
    stays: 'a layout around its page has a guard or hooks',
    draws: false,
  },
  {
    name: 'layouts that can fail, sessions and a slash at the end',
    files: {
      ...PAGES,
      'src/routes/+layout.tsx': LAYOUT.replace(
        '({ path:',
        "{ if (url.search) throw new Error('no data'); return { path:",
      ).replace("?? 'no' })", "?? 'no' } }"),
      'src/routes/+404.tsx': MISSING.replace(
        "{ title: 'Nothing here', meta:",
        "{ title: 'Nothing here', lang: 'fr', meta:",
      ),
    },
    options: `app: { trailingSlash: 'always' }, plugins: [sessions(), compression(), logs(), metrics()]`,
    asked: ['/none/', '/none/of/these/', '/wp-login.php/'],
    draws: true,
  },
  {
    name: 'a head that asks for the request',
    files: {
      ...PAGES,
      'src/routes/+404.tsx': MISSING.replace(
        "head = { title: 'Nothing here', meta: [{ name: 'robots', content: 'noindex' }] }",
        'head = ({ url }: { url: URL }) => ({ title: url.pathname })',
      ),
    },
    options: '',
    stays: 'the `head` of its page is a function',
    draws: false,
  },
  {
    name: 'only endpoints',
    files: {
      'src/routes/+page.tsx': '',
      'src/routes/api/hello/+server.ts': PAGES['src/routes/api/hello/+server.ts'],
    },
    options: '',
    draws: true,
  },
]

describe.skipIf(!hasDuoryn)('addresses without a route in Duoryn', () => {
  for (const { name, files, options, stays = '', asked = PLAIN, draws } of APPS)
    describe(name, () => {
      let app: ReturnType<typeof bothServers>
      let both: Both
      beforeAll(async () => {
        app = bothServers('duoryn-nowhere', files)
        both = await app.serve('nowhere', options, {
          SESSION_SECRET: 'a secret of thirty-two letters!!',
        })
      }, 600_000)
      afterAll(() => app?.end())

      test('what stays JavaScript is told', () => {
        const told = both.log.split('JavaScript answers')[1]?.split('packaging')[0] ?? ''
        expect(told.replace(/\[.*ms\]/, '').trim()).toBe(
          stays && `addresses without a route: ${stays}`,
        )
      })
      for (const path of [...PLAIN, ...ODD])
        test(path, async () => {
          for (const init of [HTML, ANY, { ...HTML, method: 'HEAD' }, { ...ANY, method: 'DELETE' }])
            for (const cookie of ['', 'seen=yes']) {
              const request = { ...init, headers: { ...init.headers, ...(cookie && { cookie }) } }
              const [duo, right] = [
                await got(both.duo, path, request),
                await got(both.alone, path, request),
              ]
              // Each request has an id of its own.
              for (const { headers } of [duo, right])
                for (const one of headers) if (one[0] === 'x-request-id') one[1] = 'id'
              expect(duo, `${JSON.stringify(request)}`).toEqual(right)
            }
        })
      test('the program says so without the JavaScript', async () => {
        await both.withoutJavaScript(async () => {
          for (const path of asked)
            for (const init of draws ? [HTML, ANY] : [ANY]) {
              const signal = AbortSignal.timeout(3000)
              const { status } = await fetch(both.duo + path, { ...init, signal }).catch(() => ({
                status: 0,
              }))
              expect(status, path).toBe(404)
            }
        })
      })
    })
})
