/** An app whose addresses end with a slash, or may, for `e2e/duoryn-slashes.test.ts`. */

const LOCALES = "i18n: { source: 'en', locales: ['en', 'fr'], routing: 'prefix-except-source' }"
const PACKED = 'plugins: [compression(), etag()]'

/** Options of the config, and whether the app has languages. */
export const SLASH_APPS: Readonly<Record<string, string>> = {
  never: `app: { trailingSlash: 'never' }, ${PACKED}`,
  ignore: `app: { trailingSlash: 'ignore' }, ${PACKED}`,
  always: `app: { trailingSlash: 'always' }, ${PACKED}`,
  'never, with a site': `app: { trailingSlash: 'never', site: 'https://shop.example' }, ${PACKED}`,
  'ignore, with a site': `app: { trailingSlash: 'ignore', site: 'https://shop.example' }`,
  'always, with a site': `app: { trailingSlash: 'always', site: 'https://shop.example' }`,
  'ignore, with languages': `app: { trailingSlash: 'ignore' }, ${LOCALES}`,
  'always, with languages': `app: { trailingSlash: 'always' }, ${LOCALES}`,
  'always, with languages and a site': `app: { trailingSlash: 'always' }, i18n: { source: 'en', locales: ['en', 'fr'], routing: 'prefix', site: 'https://shop.example' }`,
  'ignore, with versions':
    "app: { trailingSlash: 'ignore' }, api: { version: { header: 'x-version', path: '/api/v{version}' } }",
  'always, with versions':
    "app: { trailingSlash: 'always' }, api: { version: { header: 'x-version', path: '/api/v{version}' } }",
}

const page = (title: string): string =>
  `import type { PageProps } from 'fyrqo'\nexport default ({ url }: PageProps) => <main><h1>${title}</h1><p>{url.pathname}</p><a href="/about">About</a></main>\n`

/** The files of the app. */
export const SLASH_FILES: Readonly<Record<string, string>> = {
  'src/routes/+page.tsx': page('Shop'),
  'src/routes/about/+page.tsx': page('About'),
  // The page says itself which address counts, always or for some requests.
  'src/routes/own/+page.tsx': `export const head = { links: [{ rel: 'canonical', href: 'https://shop.example/own' }] }
export default () => <p>own</p>
`,
  'src/routes/some/+page.tsx': `import type { HeadContext } from 'fyrqo'
export const head = ({ url }: HeadContext) => ({
  links: url.searchParams.has('own') ? [{ rel: 'canonical', href: '/other' }] : [{ rel: 'next', href: '/some?p=2' }],
})
export default () => <p>some</p>
`,
  // A link made of the address, by the page and by a function that it calls.
  'src/routes/linked/+page.tsx': `import type { HeadContext } from 'fyrqo'
const shared = (url: URL): string => 'https://shop.example' + url.pathname + '?of=' + url.href
export const head = ({ url }: HeadContext) => ({
  title: 'At ' + url.pathname,
  meta: [{ property: 'og:url', content: shared(url) }],
  links: [{ rel: 'canonical', href: url.origin + url.pathname }],
})
export default ({ url }: { url: URL }) => <p>{url.pathname}</p>
`,
  'src/routes/items/[id]/+page.tsx': `import type { PageProps } from 'fyrqo'
export default ({ params }: PageProps<'/items/[id]'>) => <p>{params.id}</p>
`,
  'src/routes/still/+page.tsx': `export const prerender = true
export default () => <p>${'still '.repeat(400)}</p>
`,
  'src/routes/files/[...rest]/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
export const GET: EndpointHandler<'/files/[...rest]'> = (ctx) => json({ rest: ctx.params.rest, path: ctx.url.pathname, at: ctx.path, href: ctx.url.href })
`,
  'src/routes/api/echo/+server.ts': `import { type EndpointHandler, json, redirect } from 'fyrqo/server'
export const GET: EndpointHandler = (ctx) => {
  if (ctx.url.searchParams.has('go')) throw redirect('/about')
  return json({ path: ctx.url.pathname, at: ctx.path, search: ctx.url.search })
}
export const POST: EndpointHandler = (ctx) => json({ path: ctx.url.pathname, method: ctx.request.method })
`,
  'src/routes/api/v1/echo/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
export const GET: EndpointHandler = (ctx) => json({ version: 1, path: ctx.url.pathname, at: ctx.path })
`,
  'public/notes.txt': 'notes\n',
  'public/deep/read.me': 'read\n',
}

const BARE = [
  '/',
  '/about',
  '/own',
  '/some',
  '/some?own',
  '/linked',
  '/linked?p=2',
  '/items/a%2Fb',
  '/items/a.b',
  '/still',
  '/files/a/b',
  '/files/feed.xml',
  '/api/echo',
  '/api/echo?go',
  '/notes.txt',
  '/deep/read.me',
  '/deep',
  '/none',
  '/none.txt',
  '/still.html',
  '/_fyrqo/ch/none',
]

/** `path` with `end` before its query. */
const ended = (path: string, end: string): string => path.replace(/(?=\?|$)/, end)

/** Every form of the addresses. */
export const ADDRESSES: readonly string[] = [
  ...BARE,
  ...BARE.map((path) => ended(path, '/')),
  ...['/about', '/still', '/api/echo'].flatMap((path) => [
    ended(path, '//'),
    `/${path}/`,
    `/${path}`,
    ended(path, '/?a=1&b=%20x'),
    ended(path, '?'),
    ended(path, '/?'),
    ended(path, '/.'),
    ended(path, '/x/..'),
    ended(path, '%2F'),
  ]),
  '/%61bout/',
  '/%61bout',
  '/st%69ll/',
  '/st%69ll',
  '//evil.example/a/',
  '/about/?q=<b>"',
]
