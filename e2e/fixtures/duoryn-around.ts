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
export const POST = route({ body: s.object({ code: s.string().pattern('^[A-Z]{100}[a-z]{100}$') }) }, (_ctx, { body }) => json(body.code))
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

const LONG = "'a long text, '.repeat(60)"

/** An app with `compression()` and `etag()`. */
export const PACK_FILES = {
  'public/long.txt': 'a line of a file\n'.repeat(100),
  'public/short.txt': 'short\n',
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
