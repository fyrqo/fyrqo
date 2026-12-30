/**
 * End-to-end: a page and an endpoint at one address, in a server in Duoryn. Each request is asked of the same app on Bun
 * alone too, and both answer alike. Skipped without the compiler (`FYRQO_DUORYN`) and where Duoryn has no program for the
 * system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { bothServers, got, hasDuoryn } from './fixtures/duoryn-both.ts'

const page = (
  name: string,
  more = '',
  loader = `({ say: '${name}' })`,
): string => `import type { PageProps, RequestContext } from 'fyrqo/server'
export const loader = (ctx: RequestContext) => (${loader})
${more}
export default ({ data }: { data: { say: string } }) => <p>page {data.say}</p>
`
const plain = (
  more: string,
): string => `import { error, json, redirect, type RequestContext } from 'fyrqo/server'
${more}
`

const FILES = {
  // An endpoint without GET: the page is the one answer to a reader.
  'src/routes/orders/+page.tsx': page('orders'),
  'src/routes/orders/+server.ts':
    plain(`export const POST = (ctx: RequestContext) => json({ made: ctx.url.search }, { status: 201 })
export const DELETE = () => new Response(null, { status: 204 })`),
  // Both answer GET.
  'src/routes/both/[id]/+page.tsx': page(
    'both',
    '',
    `{ say: ctx.params.id ?? '' }`.replace(/^/, '(') + ')',
  ),
  'src/routes/both/[id]/+server.ts': plain(`export function GET(ctx: RequestContext<'/both/[id]'>) {
  const { id } = ctx.params
  if (id === 'gone') throw error(410, 'Gone')
  if (id === 'away') throw redirect('/orders')
  return json({ id }, { headers: { vary: 'x-shop' } })
}
export const PUT = (ctx: RequestContext<'/both/[id]'>) => json(ctx.params.id)`),
  // A form goes to the page's action, or to the endpoint where that has a POST.
  'src/routes/form/+page.tsx': `export const action = async (ctx: { request: Request }) => ({ name: String((await ctx.request.formData()).get('name')) })
export default ({ form }: { form?: { name: string } }) => <p>sent {form?.name}</p>
`,
  'src/routes/form/+server.ts': plain(`export const DELETE = () => json('deleted')`),
  // One half has no form in Duoryn.
  'src/routes/half/page/+page.tsx': page(
    'js',
    '',
    `{ say: String(new Map(Object.entries(globalThis)).size > 1) }`.replace(/^/, '(') + ')',
  ),
  'src/routes/half/page/+server.ts': plain(`export const GET = () => json('compiled')`),
  'src/routes/half/api/+page.tsx': page('compiled'),
  'src/routes/half/api/+server.ts': plain(
    `export const GET = () => json(new Map(Object.entries(globalThis)).size > 1)`,
  ),
  // The guard of a layout stands before both.
  'src/routes/in/+layout.tsx': `import { redirect, type RequestContext } from 'fyrqo/server'
import type { JSX } from 'fyrqo'
export const guard = (ctx: RequestContext) => { if (ctx.url.searchParams.has('out')) throw redirect('/orders') }
export default ({ children }: { children: JSX.Element }) => <main>{children}</main>
`,
  'src/routes/in/+page.tsx': page('in'),
  'src/routes/in/+server.ts':
    plain(`export const before = [(ctx: RequestContext) => { if (ctx.url.searchParams.has('early')) return json('early') }]
export const GET = () => json('in')`),
}
const HOOKS = `import type { After, HookRequestContext } from 'fyrqo/server'
export const before = [(ctx: HookRequestContext) => { ctx.setHeader('x-before', ctx.path) }]
const say: After = ({ response }) => { response.headers.set('x-vary', response.headers.get('vary') ?? 'none'); return response }
export const after = [say]
`

/** Copies, limits, tags, notes and answers in codings: each says for itself what it has of an address with two answers. */
const SETTLED = {
  ...FILES,
  'src/routes/kept/+page.tsx': page('kept', 'export const revalidate = 60'),
  'src/routes/kept/+server.ts': plain(`export const POST = () => json('kept')`),
  'src/routes/kept/both/+page.tsx': page('kept too', 'export const revalidate = 60'),
  'src/routes/kept/both/+server.ts': plain(`export const revalidate = 60
export const GET = () => json('kept')`),
  'src/routes/search/+page.tsx': page(
    'search',
    `export const search = s.object({ n: s.integer() })`,
  ).replace('\n', "\nimport { s } from 'fyrqo/openapi'\n"),
  'src/routes/search/+server.ts': plain(
    'export const GET = (ctx: RequestContext) => json(ctx.url.search)',
  ),
  'src/routes/both/alone/away/+server.ts': plain(
    `export const GET = () => { throw redirect('/orders') }`,
  ),
  'src/routes/alone/+page.tsx': page(
    'search',
    `export const search = s.object({ n: s.integer() })`,
  ).replace('\n', "\nimport { s } from 'fyrqo/openapi'\n"),
  'src/routes/checked/+page.tsx': page('checked'),
  'src/routes/checked/+server.ts': `import { route, s } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'
export const POST = route({ body: s.object({ n: s.integer() }) }, (_ctx, { body }) => json(body.n + 1))
`,
}

const PATHS = [
  '/orders',
  '/orders?a=1',
  '/both/7',
  '/both/gone',
  '/both/away',
  '/form',
  '/half/page',
  '/half/api',
  '/in',
  '/in?out',
  '/in?early',
]
const MORE = [
  '/both/alone/away',
  '/alone',
  '/alone?n=1',
  '/kept',
  '/kept/both',
  '/search',
  '/search?n=1',
  '/search?n=x',
  '/checked',
]
const ACCEPTS = ['text/html,*/*;q=0.8', '*/*', 'application/json', undefined]
const APPS = {
  plain: { files: FILES, options: '' },
  hooks: { files: { ...FILES, 'src/hooks.ts': HOOKS }, options: '' },
  settled: {
    files: SETTLED,
    options: `rules: { '/both/*': { headers: { 'x-rule': 'both' }, cache: 'public, max-age=5' } },
  plugins: [etag(), logs(), metrics(), compression(), rateLimit({ '/orders': { limit: 1000, window: 60 }, '/in': { limit: 1000, window: 60 } })],`,
  },
  languages: { files: FILES, options: `i18n: { source: 'en', locales: ['en', 'de'] },` },
}

for (const [name, { files, options }] of Object.entries(APPS))
  describe.skipIf(!hasDuoryn)(`a page and an endpoint at one address, ${name}`, () => {
    let app: ReturnType<typeof bothServers>
    let both: Awaited<ReturnType<typeof app.serve>>
    beforeAll(async () => {
      app = bothServers(`duoryn-shared-${name}`, files)
      both = await app.serve('shared', options)
    }, 600_000)
    afterAll(() => app?.end())

    test('the program answers all but the halves without a form', () => {
      const said = both.log.slice(both.log.indexOf('JavaScript answers')).split('\n')
      const stays = said.flatMap(
        (line) => /^ +(\/\S+(?: \(the endpoint\))?): /.exec(line)?.[1] ?? [],
      )
      const kept = ['/kept/both', '/kept/both (the endpoint)']
      expect(stays.sort()).toEqual([
        '/half/api (the endpoint)',
        '/half/page',
        ...(name === 'settled' ? kept : []),
      ])
    })
    for (const path of [...PATHS, ...(name === 'settled' ? MORE : [])])
      for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'OPTIONS'])
        test(`${method} ${path}`, async () => {
          for (const accept of ACCEPTS)
            for (const at of name === 'languages' && method === 'GET'
              ? [path, `/de${path}`]
              : [path]) {
              const headers: Record<string, string> = {
                'accept-encoding': 'identity',
                ...(accept && { accept }),
              }
              const body = method === 'POST' ? new URLSearchParams({ name: 'ada' }) : null
              const [alone, duo] = await Promise.all(
                [both.alone, both.duo].map((url) =>
                  got(url, at, {
                    method,
                    headers: { ...headers, origin: url },
                    body,
                    redirect: 'manual',
                  }),
                ),
              )
              expect({ at, accept, ...duo }).toEqual({ at, accept, ...alone } as never)
            }
        })
  })
