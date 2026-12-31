/** An app with options of the config that hold for some of its addresses, for `e2e/duoryn-around.test.ts`. */
const SERVER = "import { type EndpointHandler, error, json } from 'fyrqo/server'\n"

export const AROUND_FILES = {
  'src/routes/docs/+server.ts': `${SERVER}
export const GET: EndpointHandler = () => json({ at: 'docs' }, { headers: { 'x-own': 'endpoint', 'x-secret': '1' } })
export const POST: EndpointHandler = () => { throw error(409, 'taken') }\n`,
  'src/routes/docs/[name]/+server.ts': `${SERVER}
export const GET: EndpointHandler = (ctx) => json({ name: ctx.params.name })\n`,
  'src/routes/docs/deep/page/+page.tsx': 'export default () => <p>deep</p>\n',
  'src/routes/other/[id]/+server.ts': `${SERVER}
export const GET: EndpointHandler = (ctx) => json({ id: ctx.params.id }, { headers: { 'x-secret': '2' } })\n`,
  'src/routes/kept/+server.ts': `${SERVER}export const GET: EndpointHandler = () => json({ kept: true })\n`,
}

/** The last rule that names a header has the say, and an answer's own header comes before that of a rule. */
export const HEADER_RULES = `headers: {
  '/*': { 'x-all': 'yes', 'x-turn': 'first' },
  '/docs': { 'x-docs': 'one, two', 'x-own': 'config', 'x-secret': null },
  '/docs/*': { 'x-turn': 'second' },
  '/other/one': { 'x-one': 'only' },
  '/kept': { 'cache-control': 'public, max-age=5' },
}`

export const HEADER_ASKS: readonly (readonly [string, RequestInit?])[] = [
  ['/docs'],
  ['/docs', { method: 'HEAD' }],
  ['/docs', { method: 'POST' }],
  ['/docs', { method: 'PUT' }],
  ['/docs/'],
  ['/d%6fcs'],
  ['/docs/a%20b'],
  ['/docs/%C3%A9'],
  ['/docs/deep/page'],
  ['/docs/deep/none'],
  ['/other/one'],
  ['/other/two'],
  ['/kept'],
  ['/'],
]

/** An app whose `init` waits for a file, or fails. */
export const INIT_FILES = {
  'src/hooks.ts': `import { existsSync } from 'node:fs'
import type { Init } from 'fyrqo/server'
export const init: Init = async ({ env }) => {
  if (env.INIT_FAILS) throw new Error('no database')
  while (!existsSync(String(env.INIT_GATE))) await new Promise((next) => setTimeout(next, 20))
}\n`,
  'src/routes/plain/+server.ts': `${SERVER}export const GET: EndpointHandler = () => json({ plain: true })\n`,
}

/** An app with rules at every level. */
export const RULE_FILES = {
  'src/hooks.ts': `import type { Before } from 'fyrqo/server'
const mark: Before = (ctx) => { if (ctx.url.searchParams.has('mark')) ctx.setHeader('cache-control', 'private, max-age=1') }
export const before = [mark]\n`,
  'src/routes/api/+layout.ts': `export const rules = { headers: { 'x-layout': 'api', 'x-all': 'layout' } }\n`,
  'src/routes/kept/+page.tsx': `import type { RequestContext } from 'fyrqo/server'
export const cache = { public: true, maxAge: 60 }
export const loader = (ctx: RequestContext) => {
  if (ctx.url.searchParams.get('own') === '1') ctx.setHeader('cache-control', 'no-store')
  return { name: ctx.url.searchParams.get('cookie') === '1' ? (ctx.cookies.get('who') ?? 'nobody') : 'all' }
}
export default (props: { data: { name: string } }) => <p>{props.data.name}</p>\n`,
  // The last one has a pattern that no Duoryn program has.
  'src/routes/members/+server.ts': `import { json } from 'fyrqo/server'
import { route, s } from 'fyrqo/openapi'
const member = s.object({ email: s.string().email(), slug: s.string().pattern('^[a-z\\\\d-]+$').max(8), since: s.string().format('date').optional() })
export const POST = route({ body: member }, (_ctx, { body }) => json({ email: body.email, slug: body.slug, since: body.since ?? null }))
export const GET = route({ query: s.object({ id: s.string().uuid() }) }, (_ctx, { query }) => json(query.id))
`,
  'src/routes/ahead/+server.ts': `import { json } from 'fyrqo/server'
import { route, s } from 'fyrqo/openapi'
export const POST = route({ body: s.object({ code: s.string().pattern('^(?=[A-Z])[A-Za-z]+$') }) }, (_ctx, { body }) => json(body.code))
`,
  'src/routes/api/things/+server.ts': `import { type EndpointHandler, error, json } from 'fyrqo/server'
import { route, s } from 'fyrqo/openapi'
export const cache = { public: true, maxAge: 60 }
export const rules = { bodyLimit: 40 }
export const GET: EndpointHandler = (ctx) => {
  const how = ctx.url.searchParams.get('how')
  if (how === 'own') return json({ how }, { headers: { 'cache-control': 'no-store', vary: 'accept-language' } })
  if (how === 'origin') return json({ how }, { headers: { vary: 'Origin', 'access-control-allow-origin': 'https://mine.example' } })
  if (how === 'throws') throw error(404, 'gone')
  if (how === 'cookie') return json({ how, who: ctx.cookies.get('who') ?? null })
  return json({ how })
}
export const POST = route({
  body: s.object({ name: s.string().max(20) }),
  rules: { cors: { origins: ['*'], exposeHeaders: ['x-all', 'x-layout'] }, headers: { 'x-all': 'post' }, cache: null },
}, (_ctx, { body }) => json({ name: body.name }))
export const DELETE = route({ rules: { cors: false, bodyLimit: null } }, () => json({ done: true }))\n`,
  'src/routes/api/plain/+server.ts': `${SERVER}export const GET: EndpointHandler = () => json({ plain: true })\n`,
  // No cache keeps any answer of it, and the host names the sites that may read them.
  'src/routes/closed/+server.ts': `import { type EndpointHandler, error, json } from 'fyrqo/server'
export const rules = { cache: false, cors: { origins: ['https://a.example'], originsEnv: 'TRIAL_ORIGINS' } }
export const GET: EndpointHandler = (ctx) => {
  const status = Number(ctx.url.searchParams.get('status') ?? '0')
  if (status !== 0) throw error(status, 'no')
  return json({ who: ctx.cookies.get('who') ?? null })
}\n`,
  'src/routes/shown/+page.tsx': `export const rules = { headers: { 'x-page': 'shown' } }
export default () => <p>shown</p>\n`,
  'src/routes/counted/+server.ts': `${SERVER}export const rateLimit = { limit: 1000, window: 60 }
export const GET: EndpointHandler = () => json({ counted: true })\n`,
}

export const RULES = `plugins: [cors({ origins: ['https://a.example', 'https://b.example'], credentials: true })],
rules: {
  '/api/**': { headers: { 'x-all': 'config', 'x-path': 'api' } },
  '/api/plain': { cors: { origins: ['https://c.example'], exposeHeaders: ['x-path'] }, cache: 'public, max-age=9' },
}`

/** What the host says in the variable of `originsEnv`. */
export const TRIAL = { TRIAL_ORIGINS: 'https://c.example, https://d.example' }

export const ORIGINS = ['https://a.example', 'https://c.example', 'null', '']

const send = (body: string, method = 'POST'): RequestInit => ({
  method,
  body,
  headers: { 'content-type': 'application/json' },
})

export const RULE_ASKS: readonly (readonly [string, RequestInit?])[] = [
  ...[
    '',
    '?how=own',
    '?how=origin',
    '?how=throws',
    '?how=cookie',
    '?mark=1',
    '?mark=1&how=own',
  ].map((query) => [`/api/things${query}`] as const),
  ['/api/things?how=cookie', { headers: { cookie: 'who=me' } }],
  ['/api/things', { method: 'HEAD' }],
  ...['', '?status=401', '?status=404', '?status=429', '?status=500'].map(
    (query) => [`/closed${query}`] as const,
  ),
  ['/closed?status=404', { headers: { cookie: 'who=me' } }],
  ['/closed', { headers: { cookie: 'who=me' } }],
  ['/kept'],
  ['/kept?own=1'],
  ['/kept?mark=1'],
  ['/kept?cookie=1', { headers: { cookie: 'who=me' } }],
  ...[
    '{"email":"a@b.co","slug":"a-1"}',
    '{"email":"a@b","slug":"A 1","since":"2023-02-29"}',
    '{"email":"a@b.co","slug":"a","since":"2024-02-29"}',
    '{"slug":"a-long-slug"}',
  ].map((body) => ['/members', send(body)] as const),
  ['/members?id=123e4567-e89b-12d3-a456-426614174000'],
  ['/members?id=123'],
  ['/ahead', send('{"code":"a"}')],
  ['/api/things', send('{"name":"tea"}')],
  ['/api/things', send('{"name":7}')],
  ['/api/things', send(`{"name":"${'x'.repeat(40)}"}`)],
  ['/api/things', { method: 'DELETE' }],
  ['/api/things', send(`{"name":"${'x'.repeat(40)}"}`, 'DELETE')],
  ['/api/things', { method: 'PUT' }],
  ['/api/plain'],
  ['/shown'],
  ['/counted'],
  ['/none'],
  ...['GET', 'POST', 'DELETE'].map(
    (method) =>
      [
        '/api/things',
        { method: 'OPTIONS', headers: { 'access-control-request-method': method } },
      ] as const,
  ),
]

const HOOKED = `import type { Guard } from 'fyrqo/router'
import type { After, Before } from 'fyrqo/server'\n`

/** An app with guards and hooks in its layouts, pages and endpoints. The cookie-like header `x-who` says who asks. */
export const GUARD_FILES = {
  'src/locals.d.ts': `declare module 'fyrqo/router' {
  interface Locals { user?: { name: string; admin: boolean }; trail?: string; left?: string }
}
export {}\n`,
  'src/hooks.ts': `${HOOKED}const who: Before = (ctx) => {
  const name = ctx.request.headers.get('x-who')
  return { locals: { trail: 'app', ...(name ? { user: { name, admin: name === 'ada' } } : {}) } }
}
const last: After = ({ response }) => { response.headers.append('x-trail', 'app') }
export const before = [who]
export const after = [last]\n`,
  'src/lib/checks.ts': `${HOOKED}import { error, redirect } from 'fyrqo/server'
export const signedIn: Guard = (ctx) => { if (!ctx.locals.user) throw redirect('/login') }
export const isAdmin: Guard = (ctx) => ctx.locals.user?.admin === true
export const stamped: Before = (ctx) => { ctx.setHeader('x-by', 'stamped') }
export const teapot: Guard = (ctx) => ctx.url.searchParams.get('tea') === '1' ? error(418, 'tea') : undefined\n`,
  'src/routes/login/+page.tsx': 'export default () => <p>login</p>\n',
  'src/routes/open/+server.ts': `${SERVER}export const GET: EndpointHandler = (ctx) => json({ trail: ctx.locals.trail ?? null })\n`,
  // A layout with all three, one inside of it, and routes with none and with their own.
  'src/routes/members/+layout.tsx': `${HOOKED}import type { LayoutProps } from 'fyrqo'
export { signedIn as guard } from '../../lib/checks.ts'
const note: Before = (ctx) => {
  if (ctx.url.searchParams.get('stop') === 'layout') return new Response('stopped', { status: 409 })
  ctx.setHeader('x-layout', 'members')
  return { locals: { trail: (ctx.locals.trail ?? '') + '>members' } }
}
const left: After = ({ ctx, response }) => { response.headers.append('x-trail', 'members ' + (ctx.locals.trail ?? 'none')) }
export const before = [note]
export const after = [left]
export default (props: LayoutProps) => <main>{props.children}</main>\n`,
  'src/routes/members/+page.tsx': `import type { PageProps } from 'fyrqo'
import type { RequestContext } from 'fyrqo/server'
export const loader = (ctx: RequestContext) => ({ name: ctx.locals.user?.name ?? 'nobody', trail: ctx.locals.trail ?? '' })
export default (props: PageProps<'/members'>) => <h1>{props.data.name} {props.data.trail}</h1>\n`,
  'src/routes/members/list/+server.ts': `${SERVER}export const GET: EndpointHandler = (ctx) => {
  if (ctx.url.searchParams.get('fail') === '1') throw error(409, 'taken')
  return json({ trail: ctx.locals.trail ?? null, user: ctx.locals.user ?? null })
}
export const POST: EndpointHandler = (ctx) => json({ to: ctx.locals.user?.name ?? 'nobody' }, { status: 201 })\n`,
  'src/routes/members/admin/+layout.ts': `${HOOKED}import { stamped } from '../../../lib/checks.ts'
export { isAdmin as guard } from '../../../lib/checks.ts'
const deeper: Before = (ctx) => ({ locals: { trail: (ctx.locals.trail ?? '') + '>admin' } })
export const before = [stamped, deeper]\n`,
  'src/routes/members/admin/+server.ts': `${SERVER}import type { After, Before } from 'fyrqo/server'
const mine: Before = (ctx) => {
  if (ctx.url.searchParams.get('stop') === 'route') throw error(423, 'locked')
  return { locals: { trail: (ctx.locals.trail ?? '') + '>route' } }
}
const first: After = ({ response }) => { response.headers.append('x-trail', 'route one') }
const second: After = ({ ctx, response }) =>
  ctx.url.searchParams.get('swap') === '1' ? json({ swapped: response.status }, { status: 202 }) : undefined
export const before = [mine]
export const after = [first, second]
export const GET: EndpointHandler = (ctx) => json({ trail: ctx.locals.trail ?? null })\n`,
  'src/routes/tea/+server.ts': `${SERVER}export { teapot as guard } from '../../lib/checks.ts'
export const GET: EndpointHandler = () => json({ tea: false }, { headers: { 'cache-control': 'public, max-age=9' } })\n`,
  'src/routes/waits/+server.ts': `${SERVER}import type { Guard } from 'fyrqo/router'
export const guard: Guard = async (ctx) => ctx.request.headers.get('x-who') !== null
export const GET: EndpointHandler = () => json({ waited: true })\n`,
  // Its guard has no form, so the JavaScript has this route, and only this one.
  'src/routes/session/+server.ts': `${SERVER}import type { Guard } from 'fyrqo/router'
export const guard: Guard = (ctx) => Reflect.has(ctx.locals, 'user')
export const GET: EndpointHandler = () => json({ session: true })\n`,
}

const PATHS = [
  '/open',
  '/login',
  '/members',
  '/members?stop=layout',
  '/members/list',
  '/members/list?fail=1',
  '/members/list?stop=layout',
  '/members/admin',
  '/members/admin?stop=route',
  '/members/admin?swap=1',
  '/members/admin?stop=layout',
  '/members/none',
  '/tea',
  '/tea?tea=1',
  '/waits',
  '/session',
]

export const GUARD_ASKS: readonly (readonly [string, RequestInit])[] = [
  ...[
    {},
    { 'x-who': 'bob' },
    { 'x-who': 'ada' },
    { 'x-who': 'ada', cookie: 'a=1' },
    { 'x-who': 'ada', authorization: 'Bearer x' },
  ].flatMap((headers: Record<string, string>) => PATHS.map((path) => [path, { headers }] as const)),
  ['/members/list', { method: 'HEAD', headers: { 'x-who': 'bob' } }],
  ...[{}, { 'x-who': 'bob' }].flatMap((headers: Record<string, string>) =>
    ['{"a":1}', '{'].map((body) => {
      const type = { 'content-type': 'application/json' }
      return ['/members/list', { method: 'POST', body, headers: { ...headers, ...type } }] as const
    }),
  ),
  ['/members/list', { method: 'DELETE', headers: { 'x-who': 'bob' } }],
]

/** An app with `etag()`. */
export const TAG_FILES = {
  'src/routes/words/[word]/+server.ts': `${SERVER}export const GET: EndpointHandler = (ctx) => json({ word: ctx.params.word ?? '' })
export const POST: EndpointHandler = () => json({ sent: true })\n`,
  'src/routes/pages/[word]/+page.tsx': `import type { PageProps } from 'fyrqo'
export default (props: PageProps<'/pages/[word]'>) => <p title={props.params.word}>{props.params.word} é€🦊</p>\n`,
  'src/routes/text/+server.ts': `${SERVER}export const GET: EndpointHandler = () => new Response('a text', { headers: { 'content-type': 'text/plain' } })\n`,
  'src/routes/never/+server.ts': `${SERVER}export const GET: EndpointHandler = () => json({ kept: false }, { headers: { 'cache-control': 'private, no-store' } })\n`,
  'src/routes/public/+server.ts': `${SERVER}export const GET: EndpointHandler = () => json({ kept: true }, { headers: { 'cache-control': 'public, max-age=5' } })\n`,
  'src/routes/own/+server.ts': `${SERVER}export const GET: EndpointHandler = () => json({ own: true }, { headers: { etag: '"mine"' } })\n`,
  'src/routes/made/+server.ts': `${SERVER}export const GET: EndpointHandler = () => json({ made: true }, { status: 201 })\n`,
  'src/routes/empty/+server.ts': `${SERVER}export const GET: EndpointHandler = () => new Response(null, { status: 204 })\n`,
}

export const TAG_PATHS = [
  '/',
  ...['tea', 'caf%C3%A9', '%E2%82%AC5', '%F0%9F%A6%8A', '%E1%80%85%F0%9F%8D%B5x'].flatMap(
    (word) => [`/words/${word}`, `/pages/${word}`],
  ),
  '/text',
  '/never',
  '/public',
  '/own',
  '/made',
  '/empty',
]

/** An app of which the build makes pages and answers. */
export const MADE_FILES = {
  'public/about.txt': 'a file\n',
  'src/routes/+layout.tsx': `import type { LayoutProps } from 'fyrqo'
export default (props: LayoutProps) => <main>{props.children}</main>\n`,
  'src/routes/about/+page.tsx': `export const prerender = true
export const head = { title: 'About' }
export default () => <h1>About é€🦊</h1>\n`,
  'src/routes/docs/[...slug]/+page.tsx': `import type { PageProps } from 'fyrqo'
export const prerender = { entries: () => [{ slug: 'start' }, { slug: 'guide/first' }, { slug: 'v1.2' }, { slug: 'café' }] }
export default (props: PageProps<'/docs/[...slug]'>) => <h1>{props.params.slug}</h1>\n`,
  'src/routes/list.json/+server.ts': `${SERVER}export const prerender = true
export const GET: EndpointHandler = () => json([1, 2], { headers: { 'x-made': 'ahead', 'cache-control': 'public, max-age=60' } })\n`,
  'src/routes/plain/+server.ts': `${SERVER}export const prerender = true
export const GET: EndpointHandler = () => new Response('no ending', { headers: { 'content-type': 'text/x-own' } })\n`,
  'src/routes/now/[id]/+page.tsx': `import type { PageProps } from 'fyrqo'
export default (props: PageProps<'/now/[id]'>) => <p>{props.params.id}</p>\n`,
}

/** What the program sends itself of it. */
export const MADE = ['/about', '/docs/start', '/docs/guide/first', '/list.json', '/about.txt']

export const MADE_PATHS = [
  '/',
  ...MADE,
  '/about?a=1',
  '/about.html',
  '/about/',
  '/About',
  '//about',
  '/%61bout',
  '/docs',
  '/docs/v1.2',
  '/docs/v1.2.html',
  '/docs/caf%C3%A9',
  '/docs/other',
  '/docs/guide',
  '/docs/guide/first/',
  '/plain',
  '/now/1',
  '/index',
  '/index.html',
]

const LONG = "'a long text, '.repeat(60)"

/** An app with `compression()` and `etag()`. */
export const PACK_FILES = {
  'public/long.txt': 'a line of a file\n'.repeat(100),
  'public/short.txt': 'short\n',
  'src/routes/made/+page.tsx': `export const prerender = true
export default () => <p>{${LONG}} é€🦊</p>\n`,
  'public/long.bin': 'no text at all'.repeat(100),
  'src/routes/long/+server.ts': `${SERVER}export const GET: EndpointHandler = () => json({ long: ${LONG} })
export const POST: EndpointHandler = () => json({ sent: ${LONG} }, { status: 201 })\n`,
  'src/routes/short/+server.ts': `${SERVER}export const GET: EndpointHandler = () => json({ short: true })\n`,
  'src/routes/words/+page.tsx': `export default () => <p>{${LONG}} é€🦊</p>\n`,
  'src/routes/text/+server.ts': `${SERVER}export const GET: EndpointHandler = () => new Response(${LONG}, { headers: { 'content-type': 'text/plain' } })\n`,
  'src/routes/picture/+server.ts': `${SERVER}export const GET: EndpointHandler = () => new Response(${LONG}, { headers: { 'content-type': 'image/png' } })\n`,
  'src/routes/drawing/+server.ts': `${SERVER}export const GET: EndpointHandler = () => new Response(${LONG}, { headers: { 'content-type': 'image/svg+xml' } })\n`,
  'src/routes/kept/+server.ts': `${SERVER}export const GET: EndpointHandler = () => json({ kept: ${LONG} }, { headers: { 'cache-control': 'public, no-transform' } })\n`,
  'src/routes/coded/+server.ts': `${SERVER}export const GET: EndpointHandler = () => json({ coded: ${LONG} }, { headers: { 'content-encoding': 'identity' } })\n`,
  'src/routes/varies/+server.ts': `${SERVER}export const GET: EndpointHandler = () => json({ varies: ${LONG} }, { headers: { vary: 'accept-language' } })\n`,
  'src/routes/all/+server.ts': `${SERVER}export const GET: EndpointHandler = () => json({ all: ${LONG} }, { headers: { vary: '*' } })\n`,
  'src/routes/strong/+server.ts': `${SERVER}export const GET: EndpointHandler = () => json({ strong: ${LONG} }, { headers: { etag: '"mine"' } })\n`,
  'src/routes/empty/+server.ts': `${SERVER}export const GET: EndpointHandler = () => new Response(null, { status: 204 })\n`,
}

export const PACK_PATHS = [
  ...Object.keys(PACK_FILES).map((file) =>
    file.replace(/^public|^src\/routes|\/\+(?:server|page)\.tsx?$/g, ''),
  ),
  '/nowhere',
]

/** What a visitor may say of the codings that it takes. */
export const CODINGS = [
  'br',
  'gzip',
  'gzip, deflate, br, zstd',
  'br;q=0.5, gzip',
  'gzip;q=0, br;q=0',
  'identity',
  '*',
  '*;q=0',
  'GZIP',
  'zstd',
  '',
]

/** An app that compares its answers with their schemas (`api.validateResponses`). */
export const SOUND_FILES = {
  'src/routes/api/things/[id]/+server.ts': `import { route, s } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'
const Thing = s.object({ id: s.integer().min(1), name: s.string().min(2).optional() })
export const GET = route({
  params: s.object({ id: s.integer() }),
  responses: { 200: Thing, 201: { description: 'Made', schema: s.object({ made: s.boolean() }) }, default: s.object({ detail: s.string().max(30) }) },
}, (_ctx, { params }) => {
  if (params.id === 2) return json({ id: 2, name: 'x' })
  if (params.id === 3) return json({ made: true }, { status: 201 })
  if (params.id === 4) return json({ made: 'yes', more: [1] }, { status: 201 })
  if (params.id === 5) return json({ detail: 'short' }, { status: 409 })
  if (params.id === 6) return json({ detail: 'a detail with more signs than its schema allows' }, { status: 409 })
  if (params.id === 7) return new Response('{"id":', { headers: { 'content-type': 'application/json' } })
  if (params.id === 8) return new Response('{"id":0}', { headers: { 'content-type': 'Application/Own+JSON; charset=utf-8' } })
  if (params.id === 9) return new Response('no json', { headers: { 'content-type': 'text/plain' } })
  if (params.id === 10) return new Response('', { headers: { 'content-type': 'application/json' } })
  return json({ id: params.id, name: 'a thing' })
})
export const POST = route({
  body: s.object({ name: s.string() }),
  responses: { 201: s.object({ name: s.string().max(5) }) },
}, (_ctx, { body }) => json({ name: body.name }, { status: 201, headers: { 'x-sent': body.name } }))
`,
  'src/routes/api/free/+server.ts': `${SERVER}export const GET: EndpointHandler = () => json({ free: true })\n`,
  'src/routes/api/rule/+server.ts': `import { route, s } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'
const rule = { '~standard': { version: 1 as const, vendor: 'own', validate: (value: unknown) => ({ value: value as { a: number } }) } }
export const GET = route({ responses: { 200: rule } }, () => json({ a: s ? 1 : 2 }))
`,
}

/** What is asked of it. */
export const SOUND_ASKS: readonly [string, RequestInit][] = [
  ...['1', '0', '-3', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'x'].flatMap(
    (id): [string, RequestInit][] => [
      [`/api/things/${id}`, {}],
      [`/api/things/${id}`, { method: 'HEAD' }],
    ],
  ),
  ...['tea', 'a long name', ''].map((name): [string, RequestInit] => [
    '/api/things/1',
    {
      method: 'POST',
      body: JSON.stringify({ name }),
      headers: { 'content-type': 'application/json' },
    },
  ]),
  ['/api/things/1', { method: 'POST', body: '{', headers: { 'content-type': 'application/json' } }],
  ['/api/free', {}],
  ['/api/rule', {}],
]

/** An app that is built with public variables: some have a value, and some have none. */
export const PUBLIC_FILES = {
  '.env.test':
    'FYRQO_PUBLIC_MODE=rehearsal\nFYRQO_PUBLIC_CHAIN="97"\nFYRQO_PUBLIC_EMPTY=\nFYRQO_PUBLIC_TEXT="a \\"<b>\\" & é"\n',
  'src/lib/config.ts': `export const MODE = import.meta.env.FYRQO_PUBLIC_MODE
export const ABSENT = import.meta.env.FYRQO_PUBLIC_ABSENT
export const CHAIN = Number(import.meta.env.FYRQO_PUBLIC_CHAIN ?? 31337)
export const OTHER: string = import.meta.env.FYRQO_PUBLIC_ABSENT ?? 'none'
export const EMPTY: string = import.meta.env['FYRQO_PUBLIC_EMPTY'] || 'empty'
export const LOUD = import.meta.env.DEV ? 'loud' : 'quiet'
`,
  'src/routes/+layout.tsx': `import type { LayoutProps } from 'fyrqo'
import { ABSENT, CHAIN, MODE } from '../lib/config.ts'
export default function Layout(props: LayoutProps<'/'>) {
  return (
    <div>
      <a href={ABSENT ? '/' : '/start'} data-mode={MODE} title={ABSENT}>{MODE === 'rehearsal' ? 'Rehearsal' : CHAIN === 97 ? 'Test' : 'Local'}</a>
      {ABSENT && <b>never</b>}
      {!ABSENT && <i>always</i>}
      <p>{MODE}{ABSENT}</p>
      {props.children}
    </div>
  )
}
`,
  'src/routes/+page.tsx': `export default () => <h1>{import.meta.env.FYRQO_PUBLIC_TEXT} {import.meta.env.DEV ? 'dev' : 'built'} {process.env.NODE_ENV}</h1>\n`,
  'src/routes/api/config/+server.ts': `${SERVER}import { ABSENT, CHAIN, EMPTY, LOUD, MODE, OTHER } from '../../../lib/config.ts'
const own = import.meta.env.FYRQO_PUBLIC_MODE === 'rehearsal'
export const GET: EndpointHandler = () => json({ MODE, ABSENT, CHAIN, OTHER, EMPTY, LOUD, own, text: import.meta.env.FYRQO_PUBLIC_TEXT, none: import.meta.env.FYRQO_PUBLIC_ABSENT ?? null })
`,
  'src/routes/api/secret/+server.ts': `${SERVER}export const GET: EndpointHandler = () => json({ home: process.env.SHOP_SECRET ?? 'none' })\n`,
}

/** An app with custom elements: on a page with an island, on one without, and on one that has none. */
export const ELEMENT_FILES = {
  'src/elements.ts': `class Note extends HTMLElement {}
customElements.define('x-note', Note)
`,
  'src/components/Count.tsx': `'use island'
import { signal } from 'fyrqo'
export function Count(props: { from: number }) {
  const n = signal(props.from)
  return <button type="button" onClick={() => n.value++}>{n.value}</button>
}
`,
  'src/routes/+layout.tsx': `import type { LayoutProps } from 'fyrqo'
export const head = { title: 'Notes' }
export default (props: LayoutProps<'/'>) => <main>{props.children}</main>
`,
  'src/routes/+page.tsx': `import type { PageProps } from 'fyrqo'
export default (props: PageProps<'/'>) => <x-note title={props.url.searchParams.get('q') ?? 'none'}>A note</x-note>
`,
  'src/routes/both/+page.tsx': `import { Count } from '../../components/Count.tsx'
export default () => <x-note><Count client:load from={2} /><Count from={3} /></x-note>
`,
  'src/routes/plain/+page.tsx': 'export default () => <p>No element</p>\n',
  'src/routes/(shop)/things/[id]/thing.css': '.thing { color: teal }\n',
  'src/routes/(shop)/things/[id]/+page.tsx': `import './thing.css'
export default () => <x-note class="thing">One thing</x-note>
`,
}

/** What apps do beside their own logic: variables of the server, data for search engines, styles, and lists that grow. */
export const USUAL_FILES = {
  'src/lib/site.ts': `export interface Page { title: string; section: string; url?: string }
export const PAGES: Page[] = [{ title: 'Tea </script><b>', section: 'one', url: '/tea' }, { title: 'Té & "co"', section: 'two' }, { title: 'Cups', section: 'one' }]
const NAME = process.env.SHOP_NAME ?? 'no name'
export const nameOf = (): string => \`\${NAME} \${process.env.SHOP_PLACE || 'nowhere'}\`
export function indexOf(pages: Page[], sections: string[]): string {
  const parts = ['# All']
  for (const section of sections) {
    const links = pages.filter((p) => p.section === section).map((p) => \`- \${p.title}\${p.url ? \`: \${p.url}\` : ''}\`)
    if (links.length) parts.push(\`## \${section}\\n\${links.join('\\n')}\`)
  }
  parts.push('end', String(parts.length))
  return parts.join('\\n')
}
`,
  'src/routes/+page.tsx': `import { nameOf, PAGES } from '../lib/site.ts'
const DATA = JSON.stringify({ name: '</script>', list: ['<b>', '&'] })
const CSS = 'a::after { content: "</style>" }'
export default () => (
  <main>
    <script type="application/ld+json">{DATA}</script>
    <script type="application/json" id="pages">{JSON.stringify(PAGES)} </script>
    <script type="application/ld+json">{'{"a":"<"}'}</script>
    <style>{CSS}</style>
    <style>{'b { color: red }'}</style>
    <style media="print">.x &gt; .y</style>
    <style></style>
    <p>{nameOf()}</p>
  </main>
)
`,
  'src/lib/shop.json':
    '{"name":"Tea </b> & \\u00e9","open":true,"team":{"mail":"a@example.com","zip":10115},"tags":["a","b"],"rows":[{"z":1,"a":"x"},{"z":2.5,"a":"y"}]}',
  'src/lib/lists.ts': `interface Row { id: number; tags: string[] }
interface Group { name: string; rows: Row[] }
export const rowsOf = (n: number): Row[] => {
  const rows: Row[] = []
  for (let id = 0; id < n; id++) {
    const tags: string[] = []
    if (id % 2) tags.push('odd')
    tags.push(\`t\${id}\`, 'last')
    rows.push({ id, tags })
  }
  return rows
}
export function groupsOf(rows: Row[]): Group[] {
  const groups: Group[] = []
  for (const name of ['odd', 'even']) {
    const own: Row[] = []
    rows.forEach((row) => { if (row.tags.includes('odd') === (name === 'odd')) own.push(row) })
    if (own.length === 0) continue
    groups.push({ name, rows: own })
  }
  return groups
}
export function mixed(n: number): (number | null)[] {
  const list: (number | null)[] = [n]
  list.unshift(0)
  list.push(list.length)
  list.push(...list)
  list.push(...[1, 2], null)
  for (let i = 0; i < 2; i++) list.push(list.length, list.filter((x) => x === null).length)
  list.unshift(8, ...[9])
  if (list.length > 100) return list
  return [...list, list.length]
}
export function nested(n: number): { all: number[][]; copy: number[]; text: string } {
  const all: number[][] = []
  const row: number[] = []
  for (let i = 0; i < n; i++) row.push(i * i)
  all.push(row)
  all.push(row)
  const copy = row.slice(0, 2)
  copy.push(-1)
  return { all, copy, text: \`\${row.length} \${copy.join('-')}\` }
}
export function caught(n: number): string[] {
  const seen: string[] = ['start']
  try {
    for (let i = 0; ; i++) {
      seen.push(String(i))
      if (i >= n) throw new Error('full')
    }
  } catch {
    seen.push('caught')
  }
  return seen
}
`,
  'src/routes/api/lists/+server.ts': `${SERVER}import { caught, groupsOf, mixed, nested, rowsOf } from '../../../lib/lists.ts'
import shop from '../../../lib/shop.json'
export const GET: EndpointHandler = (ctx) => {
  const n = Number(ctx.url.searchParams.get('n') ?? '3')
  return json({ lang: ctx.locale, mail: shop.team.mail, tags: shop.tags, rows: shop.rows.map((r) => r.a + r.z), shop, groups: groupsOf(rowsOf(n)), mixed: mixed(n), nested: nested(n), caught: caught(n) })
}
`,
  'src/routes/api/index/+server.ts': `${SERVER}import { indexOf, nameOf, PAGES } from '../../../lib/site.ts'
export const GET: EndpointHandler = () => json({ all: indexOf(PAGES, ['one', 'none', 'two']), name: nameOf(), none: process.env.SHOP_NONE ?? null, empty: process.env.SHOP_EMPTY ?? null })
`,
}

/** Stores of the browser, which the server draws with their first values. */
export const STORE_FILES = {
  'src/lib/clock.ts': `import { computed, signal } from 'fyrqo'
import { defineStore, useStore } from 'fyrqo/store'
export type Kind = 'one' | 'two'
export interface Meta { name: string; kind: Kind; icon?: string | undefined }
const FIRST: Meta = { name: 'Tea & co', kind: 'two' }
export const shopStore = defineStore('shop', () => {
  const count = signal(2)
  const twice = computed(() => count.value * 2 + limit)
  const limit = 5
  const hidden = signal('h')
  return {
    count,
    twice,
    limit,
    who: signal<string | null>(null),
    meta: signal<Meta | null>(FIRST),
    list: signal<Meta[]>([]),
    kind: signal<Kind>('one'),
    open: signal(false),
    text: signal('a <b> & "c"'),
    add(n: number) { count.value += n },
    get label() { return \`\${hidden.value}-\${count.value}\` },
    size: computed(() => hidden.peek().length),
  }
}, { scope: 'browser', persist: true })
export const clockStore = defineStore('clock', () => ({ now: signal(Math.floor(Date.now() / 1e9)), tick: signal(0) }), { scope: 'browser' })
export const shop = () => useStore(shopStore)
export const isOpen = () => shop().open.value
export const cartStore = defineStore('cart', () => ({ items: signal(0) }))
`,
  'src/components/Later.tsx': `export const Later = () => <dialog open>later</dialog>
`,
  'src/components/Shop.tsx': `'use island'
import { computed, onMount, Show, signal } from 'fyrqo'
import { useStore } from 'fyrqo/store'
import { clockStore, isOpen, shop, shopStore } from '../lib/clock.ts'
export function Shop({ name }: { name: string }) {
  const s = useStore(shopStore)
  const now = useStore(clockStore).now
  const own = signal(1)
  const all = computed(() => own.value + s.count.value)
  const dialog = signal<typeof import('./Later.tsx').Later | null>(null)
  onMount(() => { s.count.value = 9; useStore(clockStore).tick.value++ })
  const load = async () => { dialog.value = (await import('./Later.tsx')).Later }
  let box: HTMLElement, timer: ReturnType<typeof setTimeout>
  function wait() { clearTimeout(timer); timer = setTimeout(() => box.focus(), 5) }
  return (
    <section ref={(el: HTMLElement) => { box = el }} onFocus={wait} data-open={s.open.value} data-who={s.who.value} class={{ on: isOpen(), off: !isOpen() }}>
      <h2>{name} {s.count.value} {s.twice.value} {s.limit} {all.value}</h2>
      <Show when={s.who.value} fallback={<i>nobody</i>}><b>{s.who.value}</b></Show>
      <p title={s.text.value}>{s.text.value} {s.text.peek()} {s.label} {s.size.value}</p>
      {s.meta.value && <em>{s.meta.value.name} {s.meta.value.icon ?? 'none'}</em>}
      <ul>{s.list.value.map((m) => <li>{m.name}</li>)}</ul>
      <small>{now.value} {useStore(clockStore).tick.value} {shop().kind.value === 'one' ? 'first' : 'other'}</small>
      <button type="button" onClick={() => s.add(1)}>+</button>
      <button type="button" onClick={load}>{dialog.value ? 'there' : 'load'}</button>
      <Show when={!s.open.value && !dialog.value}><i>waiting</i></Show>
      <Show when={dialog.value} fallback={<i>none</i>}>{(Later) => <Later />}</Show>
      {dialog.value && <b>open</b>}
      {dialog.value || <u>closed</u>}
    </section>
  )
}
`,
  'src/routes/+page.tsx': `import { Shop } from '../components/Shop.tsx'
export default () => <main><Shop client:load name="Main" /></main>
`,
}

/** Constants that only JavaScript can work out, which it tells the program when it starts. */
export const GIVEN_FILES = {
  'node_modules/chain-data/package.json':
    '{"name":"chain-data","version":"1.0.0","type":"module","exports":{".":{"types":"./index.d.ts","default":"./index.js"}}}',
  'node_modules/chain-data/index.d.ts': `export interface Chain { id: number; name: string; urls?: readonly string[]; more: Record<string, unknown>; send(to: string): void }
export declare const main: Chain
export declare const steps: readonly { at: number; label: string | null }[]
export declare const odd: { zero: number; none: number; date: string }
export declare const empty: { label: null; hint?: undefined; more: string | null | undefined; other?: number | null; many: readonly (string | null)[] }
`,
  'node_modules/chain-data/index.js': `export const main = { id: 97, name: 'Tea <& "chain"', urls: ['a', 'b'], more: {}, send() {} }
export const steps = [{ at: 1.5, label: 'one' }, { at: 2, label: null }]
export const odd = { zero: -0, none: NaN, date: new Date(0) }
export const empty = { label: null, more: null, many: ['a', null] }
`,
  'src/lib/chain.ts': `import { main, odd, steps } from 'chain-data'
export const CHAIN = main
export const STEPS = steps
export const LABELS: readonly string[] = [...new Set(['b', 'a', 'b'])].sort()
export const TABLE: Readonly<Record<string, number>> = Object.fromEntries(LABELS.map((l, i) => [l, i]))
export const FIRST = LABELS[0] ?? 'none'
export const ODD = odd
export const HERE: string = [...new Set(['here'])].join('')
const seen: string[] = [...new Set(['x'])]
export const note = (one: string) => { seen.push(one); return seen.length }
export const title = (end: string) => CHAIN.name + end + FIRST
`,
  'src/routes/+page.tsx': `import { main as chain, steps } from 'chain-data'
import { CHAIN, LABELS, STEPS, title } from '../lib/chain.ts'
export const head = () => ({ title: title('!') })
export default () => (
  <main id={CHAIN.name}>
    <h1>{CHAIN.name} {CHAIN.id + 1}</h1>
    {LABELS.map((l) => <i>{l}</i>)}
    {STEPS.map((s) => <b data-at={s.at}>{s.label}</b>)}
    <p title={chain.name}>{chain.urls?.length ?? 0} {steps.length} {steps[0]?.label}</p>
  </main>
)
`,
  'src/routes/api/chain/+server.ts': `import { json } from 'fyrqo/server'
import { CHAIN, FIRST, HERE, LABELS, STEPS, title } from '../../../lib/chain.ts'
export const GET = () => json({ id: CHAIN.id, name: CHAIN.name, first: FIRST, here: HERE, labels: LABELS, steps: STEPS, title: title('?') })
`,
  'src/routes/api/empty/+server.ts': `import { empty } from 'chain-data'
import { json } from 'fyrqo/server'
export const GET = () => json({ label: empty.label, all: empty, more: empty.more === null, other: empty.other === undefined, hint: empty.hint === undefined, many: empty.many.map((one) => one ?? 'none') })
`,
  // What JSON can't say stays with the JavaScript, for these routes alone.
  'src/routes/api/odd/+server.ts': `import { json } from 'fyrqo/server'
import { ODD } from '../../../lib/chain.ts'
export const GET = () => json({ zero: 1 / ODD.zero < 0, none: ODD.none === ODD.none })
`,
  'src/routes/api/date/+server.ts': `import { json } from 'fyrqo/server'
import { ODD } from '../../../lib/chain.ts'
export const GET = () => json({ date: ODD.date })
`,
  // A list that the app changes is not what it was at the start.
  'src/routes/api/note/+server.ts': `import { json } from 'fyrqo/server'
import { note } from '../../../lib/chain.ts'
export const GET = () => json({ seen: note('y') })
`,
}

/** The variables of the server. */
export const USUAL_ENV = { SHOP_NAME: 'Tea & more', SHOP_PLACE: 'here', SHOP_EMPTY: '' }

/** The config that names them. */
export const ELEMENT_CONFIG = "elements: { 'x-note': { load: './src/elements.ts', when: 'load' } },"

/** The config that declares them. */
export const PUBLIC_CONFIG =
  'env: { public: { FYRQO_PUBLIC_MODE: {}, FYRQO_PUBLIC_ABSENT: {}, FYRQO_PUBLIC_CHAIN: {}, FYRQO_PUBLIC_EMPTY: {}, FYRQO_PUBLIC_TEXT: {} } },'

/** An endpoint that says which one it is. */
const named = (at: string): string =>
  `${SERVER}export const GET: EndpointHandler = (ctx) => json({ at: '${at}', path: ctx.url.pathname, id: ctx.params.id ?? '' })\n`

/** An app with endpoints in several versions. */
export const VERSION_FILES = {
  'src/routes/api/users/[id]/+server.ts': named('users'),
  'src/routes/api/v2/users/[id]/+server.ts': named('v2 users'),
  'src/routes/api/v3.1/users/[id]/+server.ts': named('v3.1 users'),
  'src/routes/api/v2/only/+server.ts': `${SERVER}import { error } from 'fyrqo/server'
export const GET: EndpointHandler = () => { throw error(409, 'Taken') }
export const POST: EndpointHandler = () => json({ sent: true }, { status: 201, headers: { vary: 'accept-language' } })\n`,
  'src/routes/api/ruled/+server.ts': named('ruled'),
  'src/routes/api/v2/ruled/+server.ts': named('v2 ruled'),
  'src/routes/api/v2/page/+page.tsx': 'export default () => <p>a page</p>\n',
  'src/routes/api/page/+server.ts': named('page'),
  'src/routes/api/v2/+server.ts': named('v2 itself'),
  'src/routes/api/+server.ts': named('itself'),
  'src/routes/other/+server.ts': named('other'),
}

export const VERSION_PATHS = [
  '/',
  '/other',
  '/api',
  '/api/',
  '/api/v2',
  '/api/page',
  '/api/only',
  '/api/only/',
  '/api/ruled',
  '/api/v2/only',
  '/api/nowhere',
  '/api/users/a%20b',
  '/api/users/%zz',
  '/api/users/7?a=1',
  '/api/v2/users/7',
]

export const VERSIONS = ['', '1', '2', '3.1', ' 2 ', '2, 2', '../v2', '2/users', '.', '9', 'é']

const SAID = `import { route } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'
`

/** An app whose methods ask for a credential, and say how long they will be there. */
export const SAID_FILES = {
  ...Object.fromEntries(
    ['bearer', 'basic', 'key', 'query', 'cookie', 'login', 'wire'].map((name) => [
      `src/routes/asks/${name}/+server.ts`,
      `${SAID}export const GET = route({ security: ['${name}'] }, () => json({ asks: '${name}' }))\n`,
    ]),
  ),
  'src/routes/asks/either/+server.ts': `${SAID}export const GET = route({ security: ['bearer', 'key'] }, () => json({ asks: 'either' }))
export const POST = route({ security: [] }, () => json({ asks: 'nothing' }))
export const PUT = route({ summary: 'as all of them' }, () => json({ asks: 'the usual' }))\n`,
  'src/routes/plain/+server.ts': `${SERVER}export const GET: EndpointHandler = () => json({ asks: 'the usual' })\n`,
  'src/routes/late/+server.ts': `${SAID}export const GET = route({ security: [], deprecated: '2026-12-01', sunset: new Date('2027-06-30T10:00:00Z') }, () => json({ late: true }))
export const POST = route({ security: [], deprecated: true, sunset: '2027-06-30' }, () => json({ late: true }, { headers: { Sunset: 'my own' } }))\n`,
  'src/routes/ruled/+server.ts': `${SAID}export const GET = route({ security: [], deprecated: '2026-12-01', sunset: '2027-06-30' }, () => json({ ruled: true }))\n`,
}

export const SAID_PATHS = Object.keys(SAID_FILES).map((file) =>
  file.replace(/^src\/routes|\/\+server\.ts$/g, ''),
)

/** What a request may bring along: the headers, and what stands behind the address. */
export const CREDENTIALS: [Record<string, string>, string][] = [
  [{}, ''],
  ...[
    'Bearer abc',
    'bearer  abc',
    'BEARER abc',
    'Bearer',
    'Bearer ',
    'Bearer\tabc',
    'Basic YTpi',
    'Basic',
    ' Basic x',
    'Digest a b',
    ' ',
  ].map((authorization): [Record<string, string>, string] => [{ authorization }, '']),
  [{ 'x-key': 'k' }, ''],
  [{ 'x-key': '' }, ''],
  [{}, '?key=k'],
  [{}, '?key='],
  [{}, '?key'],
  [{}, '?key=&key=k'],
  [{}, '?KEY=k'],
  [{ cookie: 'key=k' }, ''],
  [{ cookie: 'key=' }, ''],
  [{ cookie: 'key=""; a=b' }, ''],
  [{ cookie: 'a=b; key=k' }, ''],
]
