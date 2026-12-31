/**
 * End-to-end: an app that uses all that a server in Duoryn has a form for, at once. The parts of the program are written by
 * themselves, so this shows that they fit into one. Each request is asked of the same app on Bun alone too. Skipped
 * without the compiler (`FYRQO_DUORYN`) and where Duoryn has no program for the system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { bothServers, got, hasDuoryn } from './fixtures/duoryn-both.ts'

const FILES = {
  'public/robots.txt': 'User-agent: *\n',
  'src/hooks.ts': `import type { After, HookRequestContext } from 'fyrqo/server'
const known = ({ url, cookies }: HookRequestContext) => ({ locals: { long: url.pathname.length, name: cookies.get('name') ?? 'nobody' } })
const say: After = ({ ctx, response }) => {
  response.headers.set('x-long', ctx.locals.long > 9 ? 'yes' : 'no')
  return response
}
export const before = [known]
export const after = [say]
`,
  'src/routes/+layout.tsx': `import type { Guard, LayoutProps } from 'fyrqo/router'
import { redirect } from 'fyrqo/server'
export const guard: Guard = ({ url }) => {
  if (url.searchParams.has('away')) throw redirect('/about')
}
export default ({ children }: LayoutProps) => <main>{children}</main>
`,
  'src/routes/about/+page.tsx': `import type { PageProps, RequestContext } from 'fyrqo/router'
export const head = { title: 'About', description: 'What this is' }
export const loader = ({ requestId, locals, url }: RequestContext<'/about'>) => ({ id: requestId.length, name: locals.name, at: url.href })
export const action = async ({ request }: RequestContext<'/about'>) => {
  const form = await request.formData()
  return { said: String(form.get('said') ?? '') }
}
export default ({ data, form }: PageProps<'/about'>) => <h1>{data.id} {data.name} {data.at} {form?.said ?? ''}</h1>
`,
  'src/routes/items/[id]/+server.ts': `import { type EndpointHandler, error, json } from 'fyrqo/server'
export const rateLimit = { limit: 1000, window: 60 }
export const GET: EndpointHandler<'/items/[id]'> = ({ params, requestId }) => {
  if (params.id === 'none') throw error(404, 'No such item')
  return json({ id: params.id, long: requestId.length })
}
export const POST: EndpointHandler<'/items/[id]'> = ({ params, cookies }) => {
  cookies.set('name', params.id)
  return json({ made: params.id }, { status: 201 })
}
`,
}

const PLUGINS =
  "plugins: [cors({ origins: ['https://a.example'] }), etag(), compression(), securityHeaders(), sessions(), requestId(), logs(), metrics(), telemetry({ endpoint: 'http://127.0.0.1:9' }), profile({ slow: 500 })]"

const APPS = {
  'one language': `app: { trailingSlash: 'ignore' }, server: { trustProxy: 1 }, ${PLUGINS}`,
  'several languages': `i18n: { source: 'en', locales: ['en', 'de'], routing: 'prefix-except-source' }, server: { trustProxy: 1, forwardedHost: true }, ${PLUGINS}`,
}

const ASKED: readonly (readonly [string, RequestInit?])[] = [
  ['/robots.txt'],
  ['/about'],
  ['/about?away'],
  ['/about', { headers: { 'accept-encoding': 'gzip', cookie: 'name=ada' } }],
  ['/about', { headers: { 'x-forwarded-proto': 'https' } }],
  ['/about', { method: 'POST', body: new URLSearchParams({ said: '<hi>' }) }],
  ['/items/7', { headers: { origin: 'https://a.example' } }],
  ['/items/none'],
  ['/items/8', { method: 'POST' }],
  ['/nothing'],
  ['/de/about'],
  ['/about', { headers: { 'accept-language': 'de' } }],
]

for (const [name, config] of Object.entries(APPS))
  describe.skipIf(!hasDuoryn)(`all of it in one program: ${name}`, () => {
    let app: ReturnType<typeof bothServers>
    let both: Awaited<ReturnType<typeof app.serve>>
    beforeAll(async () => {
      app = bothServers('duoryn-whole', FILES)
      both = await app.serve('whole', config, { SESSION_SECRET: 'x'.repeat(40) })
    }, 600_000)
    afterAll(() => app?.end())

    test('the program answers the routes itself', () => {
      expect(both.log).toMatch(/Duoryn answers .*\/items\/\[id\]/)
      expect(both.log).toMatch(/Duoryn answers .*GET \/about/)
      expect(both.log).not.toContain('answers all routes')
    })
    test('one process has the JavaScript, and as many as the start asks for', async () => {
      expect(await both.processes({ FYRQO_WORKERS: 'auto' })).toBe(1)
      expect(await both.processes({ FYRQO_WORKERS: '3' })).toBe(3)
    }, 60_000)
    for (const [path, init = {}] of ASKED)
      test(`${init.method ?? 'GET'} ${path} ${JSON.stringify(init.headers ?? {})}`, async () => {
        const headers = { host: 'shop.example', 'accept-encoding': 'identity', ...init.headers }
        const [alone, duo] = await Promise.all(
          [both.alone, both.duo].map(async (url) => {
            const answer = await got(url, path, { ...init, headers })
            // Two compressors make bodies of different lengths.
            const own = [
              'x-request-id',
              ...('accept-encoding' in { ...init.headers } ? ['content-length'] : []),
            ]
            return { ...answer, headers: answer.headers.filter(([one]) => !own.includes(one)) }
          }),
        )
        expect(duo).toEqual(alone)
      })
  })

describe.skipIf(!hasDuoryn)("`backend.javascript: 'refuse'`", () => {
  const REFUSE = "backend: { javascript: 'refuse' }"
  const built = async (files: Readonly<Record<string, string>>): Promise<string> => {
    const app = bothServers('duoryn-refuse', files)
    try {
      return (await app.serve('refuse', REFUSE)).log
    } finally {
      await app.end()
    }
  }

  test('an app that Duoryn has a form for is built', async () => {
    const { 'src/routes/items/[id]/+server.ts': endpoint } = FILES
    expect(await built({ 'src/routes/items/[id]/+server.ts': endpoint })).toMatch(
      /Duoryn answers .*\/items\/\[id\]/,
    )
  }, 120_000)
  test('the build stops where JavaScript would answer, and names each place', async () => {
    const settled = `import { type EndpointHandler, json } from 'fyrqo/server'
export const GET: EndpointHandler = async () => json(await Promise.allSettled([Promise.resolve(1)]))
`
    const reason = built({ 'src/routes/settled/+server.ts': settled })
    await expect(reason).rejects.toThrow(
      /'refuse'` keeps all JavaScript out[\s\S]*\/settled: line 2: /,
    )
  }, 120_000)
})
