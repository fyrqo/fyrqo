/** An app in four languages whose texts, plurals, links and addresses a server in Duoryn gives itself. */

/** A catalog: each text with its translation, or with the forms of a plural. */
const catalog = (language: string, texts: Readonly<Record<string, string | string[]>>): string =>
  [
    `msgid ""\nmsgstr ""\n"Content-Type: text/plain; charset=UTF-8\\n"\n"Language: ${language}\\n"\n`,
    ...Object.entries(texts).map(([id, said]) => {
      const [one = '', other = ''] = id.split('|')
      return typeof said === 'string'
        ? `msgid ${JSON.stringify(id)}\nmsgstr ${JSON.stringify(said)}\n`
        : `msgid ${JSON.stringify(one)}\nmsgid_plural ${JSON.stringify(other)}\n${said
            .map((form, i) => `msgstr[${i}] ${JSON.stringify(form)}`)
            .join('\n')}\n`
    }),
  ].join('\n')

export const I18N_FILES: Readonly<Record<string, string>> = {
  'src/locales/es.po': catalog('es', {
    'Our <b>shop</b>': 'x',
    Shop: 'Tienda',
    'All that we sell': 'Todo lo que "vendemos" & más',
    'Welcome, {name}. You have <0>{count} points</0>.':
      'Tienes <0>{count} puntos</0>, {name} \\{así\\}.',
    'Read <0>all of <1>our</1> terms</0><2/> first.': '<2/>Lee <0><1>nuestras</1> condiciones</0>.',
    'A red box': 'Una caja "roja"',
    'Hello {name}': '¡Hola, {name}!',
    '# item in {place}|# items in {place}': [
      '# artículo en {place}',
      '# de artículos en {place}',
      '# artículos en {place}',
    ],
    'She wrote': 'Ella escribió',
    'They wrote': 'Escribieron',
    Bread: 'Pan',
    Milk: 'Leche',
    Open: 'Abierto',
    'Add one': 'Sumar uno',
    'Our terms': 'Nuestras condiciones',
    'Saved <now>': 'Guardado <ya>',
  }),
  'src/locales/ar.po': catalog('ar', {
    Shop: 'متجر',
    'Hello {name}': 'مرحبا {name}',
    '# item in {place}|# items in {place}': [
      'لا عناصر في {place}',
      'عنصر واحد في {place}',
      'عنصران في {place}',
      '# عناصر في {place}',
      '# عنصرًا في {place}',
      '# عنصر في {place}',
    ],
    Bread: 'خبز',
    'Add one': 'أضف واحدا',
  }),
  'src/locales/ru.po': catalog('ru', {
    Shop: 'Магазин',
    '# item in {place}|# items in {place}': [
      '# товар в {place}',
      '# товара в {place}',
      '# товаров в {place}',
      '# товара в {place}',
    ],
    Milk: 'Молоко',
    Open: 'Открыто',
  }),
  'src/lib/goods.ts': `import { type DeferredMessage, locale, message, resolveMessage } from 'fyrqo/i18n'
export interface Good { readonly id: string; readonly name: DeferredMessage; readonly left: number }
export const GOODS: readonly Good[] = [
  { id: 'bread', name: message('Bread'), left: 3 },
  { id: 'milk', name: message('Milk'), left: 0 },
]
export const nameOf = (id: string): string => {
  const good = GOODS.find((one) => one.id === id)
  return good ? resolveMessage(good.name) : '?'
}
export const here = (): string => \`[\${locale()}]\`
`,
  'src/components/Row.tsx': `import { plural } from 'fyrqo/i18n'
import type { JSX } from 'fyrqo'
const STATES = { open: /* @i18n */ 'Open', shut: 'x' }
export function Row(props: { name: string; count: number; children?: JSX.Element }) {
  return (
    <li title="A red box">
      {props.name}: {plural(props.count, { one: \`# item in \${props.name}\`, other: \`# items in \${props.name}\` })}
      <i>{STATES.open}</i>
      {props.children}
    </li>
  )
}
`,
  'src/components/Adds.tsx': `import { signal } from 'fyrqo'
export function Adds(props: { start: number }) {
  const count = signal(props.start)
  return (
    <button type="button" onClick={() => count.value++}>
      Add one <b>{count.value}</b>
    </button>
  )
}
`,
  'src/routes/+layout.tsx': `import type { LayoutProps } from 'fyrqo'
import { locale, locales } from 'fyrqo/i18n'
export default (props: LayoutProps<'/'>) => (
  <>
    <nav>
      <a href="/">Shop</a> <a href="/terms?a=1#top">Our terms</a> <a href="https://example.com/x">x</a>
      <a href="/feed.xml">feed</a>
      {locales.map((one) => (
        <a href="/terms" hreflang={one.code} aria-current={one.code === locale()} dir={one.dir}>{one.name}</a>
      ))}
    </nav>
    {props.children}
  </>
)
`,
  'src/routes/+page.tsx': `import type { HeadData, PageProps } from 'fyrqo'
import { formatLocale, locale, localeRoute, localesFor, select } from 'fyrqo/i18n'
import { Adds } from '../components/Adds.tsx'
import { Row } from '../components/Row.tsx'
import { GOODS, here, nameOf } from '../lib/goods.ts'
export const head: HeadData = {
  title: 'Shop',
  description: 'All that we sell',
  meta: [{ property: 'og:title', content: 'Shop' }, { name: 'robots', content: 'all' }],
}
export const loader = () => ({ name: 'Ada <3', count: 1234, who: 'she', none: null as string | null })
export default (props: PageProps<'/'>) => (
  <main>
    <h1>Shop</h1>
    <p>Welcome, {props.data.name}. You have <strong class="n">{props.data.count} points</strong>.</p>
    <p>Read <a href="/terms">all of <em>our</em> terms</a><br /> first.</p>
    <p title={select(props.data.who, { she: 'She wrote', other: 'They wrote' })}>
      {select(props.data.name, { she: 'She wrote', other: 'They wrote' })}
    </p>
    <ul>
      {[0, 1, 2, 3, 5, 11, 21, 100, 1000000, 1.5, -1].map((n) => <Row name="A & B" count={n} />)}
      {GOODS.map((good) => <Row name={nameOf(good.id)} count={good.left}>{here()}</Row>)}
    </ul>
    <p>{locale()} {formatLocale()} {formatLocale('es')} {localeRoute('/es/terminos?a=1#b').path} {localeRoute('/terms').id}</p>
    <p>{localesFor('/only/x').map((one) => one.code).join('+')} {localesFor('/terms').length}</p>
    <Adds start={2} client:load />
    <Adds start={3} />
  </main>
)
`,
  'src/routes/terms/+page.tsx': `import type { PageProps } from 'fyrqo'
import type { RequestContext } from 'fyrqo/server'
export const head = ({ url }: PageProps<'/terms'>) => ({
  title: url.searchParams.has('long') ? 'All that we sell' : 'Our terms',
  meta: [{ name: 'description', content: 'All that we sell' }],
  links: url.searchParams.has('own') ? [{ rel: 'canonical', href: 'https://example.com/terms' }] : [],
})
export const loader = (ctx: RequestContext<'/terms'>) => ({ at: ctx.path })
export default (props: PageProps<'/terms'>) => <main>Our terms <code>{props.url.pathname}|{props.url.search}|{props.data.at}</code></main>
`,
  'src/routes/goods/[id]/+page.tsx': `import type { PageProps } from 'fyrqo'
import { nameOf } from '../../../lib/goods.ts'
export default (props: PageProps<'/goods/[id]'>) => (
  <main>
    <h1>{nameOf(props.params.id)}</h1>
    <a href={\`/goods/\${props.params.id}/more\`}>Open</a>
  </main>
)
`,
  'src/routes/only/[id]/+page.tsx': `import type { PageProps } from 'fyrqo'
export default (props: PageProps<'/only/[id]'>) => <main>Open {props.params.id}</main>
`,
  'src/routes/made/+page.tsx': `export const prerender = true
export default () => <main>Our terms <a href="/">Shop</a></main>
`,
  'src/routes/api/hello/+server.ts': `import type { EndpointHandler } from 'fyrqo/server'
import { json } from 'fyrqo/server'
import { locale, message, plural, resolveMessage } from 'fyrqo/i18n'
export const GET: EndpointHandler = (ctx) =>
  json({
    in: ctx.locale,
    same: locale() === ctx.locale,
    said: resolveMessage(message('Saved <now>')),
    count: plural(Number(ctx.url.searchParams.get('n') ?? 1), { one: '# thing', other: '# things' }),
  })
export const POST: EndpointHandler = (ctx) => json({ in: ctx.locale }, { status: 201 })
`,
  'src/routes/go/+server.ts': `import type { EndpointHandler } from 'fyrqo/server'
import { redirect } from 'fyrqo/server'
export const GET: EndpointHandler = (ctx) => redirect(ctx.url.searchParams.get('to') ?? '/terms?b=2', 303)
`,
  'src/routes/text/+server.ts': `export const GET = () => new Response('<b>1</b>'.repeat(200), { headers: { 'content-type': 'text/html; charset=utf-8' } })
`,
}

/** Hooks that see the language, know their page without it, and lead elsewhere. */
export const I18N_HOOKS = `import type { Handle } from 'fyrqo/server'
import { redirect } from 'fyrqo/server'
export const handle: Handle = ({ ctx, resolve }) => {
  if (ctx.url.searchParams.has('login')) return redirect('/terms?login')
  return resolve(ctx)
}
`

/** The languages of the app. `more`: other options of `i18n`. */
export const languages = (more: string): string =>
  `i18n: { source: 'en', locales: ['en', 'es', 'ar', 'ru'], scripts: ['src/lib/*.ts', 'src/routes/**/*.ts'], pages: { '/only/**': { locales: ['en', 'es'], index: false } }, ${more} }`

/** The ways to tell the language of a request, and how a page is asked for in each of them. */
export const WAYS: Readonly<
  Record<
    string,
    {
      more: string
      at: (path: string, to: string) => string
      host?: (to: string) => string
      plugins?: string
    }
  >
> = {
  'a prefix, but not for the source': {
    more: "routing: 'prefix-except-source'",
    at: (path, to) => (to === 'en' ? path : `/${to}${path === '/' ? '' : path}`),
  },
  'a prefix, also found by what the reader speaks': {
    more: "routing: 'prefix-except-source', detect: ['url', 'cookie', 'header'], site: 'https://shop.example'",
    at: (path, to) => (to === 'en' ? path : `/${to}${path === '/' ? '' : path}`),
  },
  'a prefix for each': {
    more: "routing: 'prefix'",
    at: (path, to) => `/${to}${path === '/' ? '' : path}`,
  },
  'a parameter': {
    more: "routing: 'query', queryParam: 'lang'",
    at: (path, to) => `${path}${path.includes('?') ? '&' : '?'}lang=${to}`,
  },
  'a domain for each': {
    more: "routing: 'domain', domains: { 'shop.example': 'en', 'es.shop.example': 'es', 'shop.example.eg': 'ar', 'shop.example.ru': 'ru' }",
    at: (path) => path,
    host: (to) =>
      ({
        es: 'es.shop.example',
        ar: 'shop.example.eg',
        ru: 'shop.example.ru:8080',
        xx: 'other.example',
      })[to] ?? 'shop.example',
  },
  'a prefix, compressed and with tags': {
    more: "routing: 'prefix-except-source', detect: ['url', 'cookie', 'header'], site: 'https://shop.example'",
    at: (path, to) => (to === 'en' ? path : `/${to}${path === '/' ? '' : path}`),
    plugins: 'compression(), etag()',
  },
  'nothing in the address, compressed and with tags': {
    more: "routing: 'none', detect: ['cookie', 'header'], site: 'https://shop.example'",
    at: (path) => path,
    plugins: 'compression(), etag()',
  },
  'nothing in the address': {
    more: "routing: 'none', detect: ['cookie', 'header']",
    at: (path) => path,
  },
}
