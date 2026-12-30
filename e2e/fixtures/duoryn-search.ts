/** Pages with a `search` schema, for `e2e/duoryn-search.test.ts`. */

const page = (
  route: string,
  search: string,
  code: string,
): string => `import type { PageProps } from 'fyrqo'
import { s } from 'fyrqo/openapi'
import type { RequestContext } from 'fyrqo/server'
export const search = s.object({ ${search} })
type Props = PageProps<'${route}'>
type Ctx = RequestContext<'${route}'>
${code}
`

const endpoint = (
  route: string,
  search: string,
  code: string,
): string => `import { route, s } from 'fyrqo/openapi'
import { type EndpointHandler, json, type RequestContext } from 'fyrqo/server'
export const search = s.object({ ${search} })
type Ctx = RequestContext<'${route}'>
${code}
`

/** The files of the app. */
export const SEARCH_FILES: Readonly<Record<string, string>> = {
  // By names of its own.
  'src/routes/+page.tsx': page(
    '/',
    "page: s.integer({ minimum: 1 }).default(1), q: s.string().optional(), sort: s.enum(['name', 'price']).default('name')",
    `export const loader = ({ search }: Ctx) => ({ from: (search.page - 1) * 20, found: search.q?.toUpperCase() ?? null })
export default ({ search, data }: Props) => <p class={search.sort}>{search.page} {search.q ?? 'all'} {data.from} {data.found}</p>`,
  ),
  // Behind the properties, with a list and a flag.
  'src/routes/list/[id]/+page.tsx': page(
    '/list/[id]',
    'tag: s.array(s.string()).default([]), open: s.boolean().default(false)',
    `export default (props: Props) => <ul title={props.params.id}>{props.search.tag.map((tag) => <li>{tag}</li>)}{props.search.open && <b>open</b>}</ul>`,
  ),
  // Only the loader reads it, and the names are taken out of it.
  'src/routes/loads/+page.tsx': page(
    '/loads',
    "n: s.number(), of: s.string().default('x')",
    `export const loader = ({ search: { n, of }, setHeader }: Ctx) => { setHeader('x-of', of); return { n: n * 2 } }
export default ({ data }: Props) => <b>{data.n}</b>`,
  ),
  // A value of its own for what the schema lets out, and another name.
  'src/routes/filled/+page.tsx': page(
    '/filled',
    'a: s.string().optional(), b: s.integer().optional(), c: s.string().optional()',
    `export const loader = ({ search: { b = 9, a: first } }: Ctx) => ({ n: b + 1, first: first ?? 'none' })
export default ({ data, search: { c = 'see', a } }: Props) => <b>{data.n} {data.first} {c} {a ?? 'no'}</b>`,
  ),
  // Nobody reads it, and what does not fit is still told where `invalidSearch` says so.
  'src/routes/unread/+page.tsx': page(
    '/unread',
    'n: s.integer().default(0)',
    `export default () => <i>unread</i>`,
  ),
  // An endpoint has one too, for all its methods.
  'src/routes/api/list/+server.ts': endpoint(
    '/api/list',
    'page: s.integer({ minimum: 1 }).default(1), q: s.string().optional(), tag: s.array(s.string()).default([])',
    `export const GET = (ctx: Ctx) => json({ page: ctx.search.page, q: ctx.search.q ?? null, tags: ctx.search.tag.length })
export const DELETE = ({ search: { page }, url }: Ctx) => json({ page, at: url.pathname })
export const PUT: EndpointHandler = () => json({ put: true })`,
  ),
  // Beside the checked input of \`route()\`, which has a query of its own.
  'src/routes/api/both/[id]/+server.ts': endpoint(
    '/api/both/[id]',
    'n: s.integer().default(3)',
    `export const GET = route(
  { params: s.object({ id: s.integer() }), query: s.object({ q: s.string().default('-') }) },
  (ctx: Ctx, { params, query }) => json({ n: ctx.search.n, id: params.id, q: query.q }),
)`,
  ),
  // What a hook says comes after the check of the query.
  'src/routes/closed/+page.tsx': page(
    '/closed',
    'n: s.integer().default(3)',
    `export const guard = ({ request, setHeader }: Ctx) => {
  setHeader('x-guard', 'yes')
  if (request.headers.get('x-key') !== 'k') return new Response('closed', { status: 401 })
}
export default ({ search }: Props) => <b>{search.n}</b>`,
  ),
  'src/routes/whole/+page.tsx': page(
    '/whole',
    "b: s.string().default('b'), a: s.integer().default(1)",
    `export const loader = ({ search }: Ctx) => ({ all: JSON.stringify(search) })
export default ({ data }: Props) => <pre>{data.all}</pre>`,
  ),
}

export const SEARCH_PATHS = [
  '/',
  '/?page=3&q=shoes%20%26%20%3Cb%3E&sort=price',
  '/?page=0',
  '/?page=x&q=a',
  '/?sort=other&page=2',
  '/?q=&page=2.5',
  '/?q=a&q=b',
  '/?other=1',
  '/list/7',
  '/list/7?tag=a&tag=b%20c&open=true',
  '/list/7?tag=a&open=1',
  '/loads?n=4',
  '/loads?n=4.5&of=y',
  '/loads',
  '/filled',
  '/filled?a=x&b=2&c=y',
  '/filled?a=&b=z',
  '/api/list',
  '/api/list?page=4&q=a&tag=x&tag=y',
  '/api/list?page=0&q=a',
  '/api/both/4?n=5&q=z',
  '/api/both/4?n=x',
  '/api/both/x?n=5',
  '/closed?n=5',
  '/closed?n=x',
  '/unread',
  '/unread?n=7',
  '/unread?n=x',
  '/whole',
  '/whole?a=5&b=c',
  '/whole?a=5&more=1',
]
