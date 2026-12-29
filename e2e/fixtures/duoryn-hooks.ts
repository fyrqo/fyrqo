/** An app whose `src/hooks.ts` runs before every route, for `e2e/duoryn-hooks.test.ts`. */

/** The files of the app. */
export const HOOK_FILES: Readonly<Record<string, string>> = {
  'src/lib/user.ts': `import type { RequestContext } from 'fyrqo/server'
export interface User { name: string; admin: boolean }
/** From another file. */
export async function user({ request, cookies }: RequestContext) {
  const name = request.headers.get('x-user')
  const found: User | null = name ? { name, admin: name === 'ada' } : null
  return { locals: { user: found, theme: cookies.get('theme') } }
}
`,
  'src/hooks.ts': `import { error, json, notFound, redirect, sequence } from 'fyrqo/server'
import type { After, HookRequestContext, RequestContext } from 'fyrqo/server'
import { user } from './lib/user.ts'

function identify(ctx: HookRequestContext) {
  return { locals: { requestId: ctx.requestId, route: ctx.route.id, count: 1 } }
}

const mark = ({ setHeader, url }: RequestContext) => {
  setHeader('x-hook', 'first')
  const mark = url.searchParams.get('mark')
  if (mark !== null) setHeader('x-mark', mark)
}

/** Each way in which a hook can answer. */
function gate({ url }: RequestContext) {
  switch (url.searchParams.get('stop')) {
    case 'answer':
      return json({ stopped: true }, { status: 403, headers: { 'x-own': 'gate', 'x-hook': 'gate' } })
    case 'text':
      return new Response('stopped')
    case 'return':
      return error(409, 'returned')
    case 'throw':
      throw error(418, 'thrown')
    case 'none':
      throw notFound('nothing here')
    case 'crash':
      throw new Error('a secret')
    case 'away':
      throw redirect('/plain?from=gate', 307)
  }
  return
}

/** It reads what one before it gave, so its own type has to be written out. */
const late = (ctx: HookRequestContext): { locals: { late: number } } | undefined =>
  ctx.url.searchParams.has('late') ? { locals: { late: ctx.locals.count + 1 } } : undefined

/** An answer on one side of a condition only. */
const early = ({ url }: RequestContext) =>
  url.searchParams.has('early') ? (url.searchParams.get('early') === 'away' ? redirect('/plain', 303) : error(409, 'early')) : undefined

export const before = [identify, sequence(mark, user), gate, early, late, (ctx: RequestContext) => ctx.setHeader('x-last', ctx.url.pathname)] as const

/** The last word: it sees what the others have done. */
const seen: After = ({ ctx, response }) => {
  const { headers } = response
  // Bun does not tell the type of a text, which the standard has as \`text/plain\`.
  const type = headers.get('content-type') ?? 'text/plain'
  const names = [type.startsWith('text/plain') ? 'text' : type, headers.get('cache-control'), headers.get('vary'), headers.get('x-hook'), headers.get('x-stamp')]
  headers.set('x-seen', names.map((name) => name ?? '-').join('|'))
  if (!response.ok) headers.set('x-status', String(response.status))
  if (ctx.url.searchParams.has('gone')) {
    headers.delete('x-hook')
    headers.delete('x-not-there')
  }
}

const stamp = async ({ ctx, response }: { ctx: HookRequestContext; response: Response }) => {
  response.headers.set('x-stamp', ctx.locals.route + ' by ' + (ctx.locals.user?.name ?? 'nobody'))
  response.headers.append('vary', 'x-user')
  response.headers.append('x-stamp', 'twice')
  return response
}

/** Another answer in the place of the route's. */
const replaced: After = ({ ctx: { url }, response }) => {
  const how = url.searchParams.get('after')
  if (how === 'json') return json({ was: response.status, late: true }, { status: 202, headers: { 'x-own': 'after' } })
  if (how === 'text') return new Response('after')
  if (how === 'away') return redirect('/plain')
  if (how === 'type') response.headers.set('content-type', 'text/x-own')
  if (how === 'bad') response.headers.set('x-bad', url.searchParams.get('value') ?? '')
  return
}

export const after = [seen, stamp, replaced]
`,
  'src/routes/plain/+server.ts': `import type { RequestContext } from 'fyrqo/server'
import { json } from 'fyrqo/server'
export const GET = (ctx: RequestContext<'/plain'>) => json({ id: ctx.locals.requestId, route: ctx.locals.route, own: ctx.route.id, late: ctx.locals.late ?? 0 })
export const POST = ({ locals: { user, theme } }: RequestContext<'/plain'>) => json({ user, theme: theme ?? null, admin: user?.admin === true })
`,
  'src/routes/users/[id]/+server.ts': `import type { RequestContext } from 'fyrqo/server'
import { error, json } from 'fyrqo/server'
export const GET = (ctx: RequestContext<'/users/[id]'>) => {
  const { user, requestId } = ctx.locals
  if (!user) throw error(401, 'who are you?')
  ctx.setHeader('x-hook', 'endpoint')
  if (ctx.params.id === 'crash') throw new Error('a secret')
  return json({ id: ctx.params.id, by: user.name, requestId }, { headers: { 'x-mark': 'answer' } })
}
`,
  'src/contract.ts': `import { contract, s } from 'fyrqo/openapi'
export const order = contract({ method: 'POST', path: '/orders', summary: 'Order', body: s.object({ item: s.string(), count: s.number() }), responses: { 201: { description: 'Made', body: s.object({ item: s.string(), count: s.number(), by: s.string() }) } } })
`,
  'src/routes/orders/+server.ts': `import { implement } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'
import { order } from '../../contract.ts'
export const POST = implement(order, async (ctx, { body }) => json({ item: body.item, count: body.count, by: ctx.requestId }, { status: 201 }))
`,
  'src/routes/page/+page.tsx': `import type { RequestContext } from 'fyrqo/server'
export const loader = ({ locals, setHeader }: RequestContext<'/page'>) => {
  setHeader('x-page', 'loader')
  return { name: locals.user?.name ?? 'nobody', theme: locals.theme ?? 'light' }
}
export default ({ data }: { data: { name: string; theme: string } }) => <h1 class={data.theme}>{data.name}</h1>
`,
}

/** `handle` around the hooks above: each way in which it can answer, and what it keeps from before the route. */
const HANDLE = `
declare module 'fyrqo/router' {
  interface Locals { asked?: string; visit?: { path: string; tries: number } }
}

export const handle: Handle = async ({ ctx, resolve }) => {
  const started = performance.now()
  const { searchParams } = ctx.url
  const how = searchParams.get('handle')
  ctx.locals.asked = ctx.url.pathname
  ctx.locals.visit = { path: ctx.url.pathname, tries: 1 }
  if (how === 'pass') return resolve(ctx)
  if (how === 'answer') return json({ early: ctx.locals.asked }, { status: 403, headers: { 'x-early': 'yes' } })
  if (how === 'set') ctx.setHeader('x-hook', 'handle')
  if (how === 'set-answer') {
    ctx.setHeader('x-hook', 'handle')
    return new Response('early')
  }
  if (how === 'cookie-answer') {
    ctx.setHeader('x-hook', 'handle')
    return json({ theme: ctx.cookies.get('theme') ?? null })
  }
  if (how === 'login') ctx.setHeader('x-hook', 'login')
  if (how === 'login') throw redirect('/plain?from=handle', 303)
  if (how === 'throw') throw error(401, 'who?')
  if (how === 'return') return error(409, 'returned')
  if (how === 'crash') throw new Error('a secret')
  let steps = 1
  for (const name of ['user', 'late']) if (name === how) steps += 1
  const cookie = ctx.cookies.get('theme')
  const response = await resolve(ctx)
  steps += 1
  response.headers.set('x-handle', [how ?? 'none', String(steps), cookie ?? '-', response.headers.get('x-stamp') ?? '-', response.headers.get('content-type')?.split(';')[0] ?? 'text/plain'].join('|'))
  if (ctx.route.id) response.headers.set('x-route', ctx.route.id)
  if (how === 'user') response.headers.set('x-by', ctx.locals.user?.name ?? 'nobody')
  if (how === 'replace') return json({ was: response.status })
  if (how === 'late') response.headers.set('x-late', searchParams.get('value') ?? '')
  const took = performance.now() - started
  response.headers.set('x-took', took >= 0 && took < 60_000 ? 'yes' : 'no')
  return response
}
`

/** The same app with `handle` too. */
export const HANDLE_FILES: Readonly<Record<string, string>> = {
  ...HOOK_FILES,
  'src/hooks.ts':
    (HOOK_FILES['src/hooks.ts'] ?? '').replace('{ After, ', '{ After, Handle, ') + HANDLE,
  'src/routes/asked/+server.ts': `import type { RequestContext } from 'fyrqo/server'
import { json } from 'fyrqo/server'
export const GET = ({ locals }: RequestContext<'/asked'>) => {
  const at = Date.now()
  return json({ asked: locals.asked ?? null, tries: locals.visit?.tries ?? 0, recent: at > 1_700_000_000_000 && [1, 2].every((n) => Date.now() + n > at) })
}
`,
}

const id = { 'x-request-id': 'r-1' }
const ada = { ...id, 'x-user': 'ada' }

/** Requests whose answers have to be the same from both servers. */
export const HOOK_CASES: readonly (readonly [path: string, init: RequestInit])[] = [
  ...[
    '',
    '?late',
    '?early',
    '?early=away',
    '?mark=a',
    '?mark=caf%C3%A9',
    '?mark=%F0%9F%98%80',
    '?mark=',
  ].map((query) => [`/plain${query}`, { headers: id }] as const),
  ...['answer', 'text', 'return', 'throw', 'none', 'crash', 'away', 'other'].flatMap((stop) => [
    [`/plain?stop=${stop}&mark=1`, { headers: id }] as const,
    [`/page?stop=${stop}`, { headers: { ...id, accept: 'text/html' } }] as const,
  ]),
  ['/plain', { method: 'PUT', headers: id }],
  [
    '/plain',
    { method: 'POST', headers: { ...ada, 'content-type': 'application/json' }, body: '{}' },
  ],
  ['/plain', { method: 'POST', headers: { ...id, cookie: 'theme=dark' } }],
  ['/plain', { headers: { ...id, cookie: 'theme=dark' } }],
  [
    '/plain',
    { headers: { 'x-request-id': '', traceparent: `00-${'ab'.repeat(16)}-${'1'.repeat(16)}-01` } },
  ],
  [
    '/plain',
    {
      headers: {
        'x-request-id': 'not/valid',
        traceparent: `01-${'cd'.repeat(16)}-${'2'.repeat(16)}-00-more`,
      },
    },
  ],
  ['/users/7', { headers: ada }],
  ['/users/7?mark=1', { headers: ada }],
  ['/users/crash', { headers: ada }],
  ['/users/7', { headers: id }],
  [
    '/orders',
    {
      method: 'POST',
      headers: { ...id, 'content-type': 'application/json' },
      body: '{"item":"a","count":2}',
    },
  ],
  [
    '/orders',
    { method: 'POST', headers: { ...id, 'content-type': 'application/json' }, body: '{"item":1}' },
  ],
  ['/page', { headers: { accept: 'text/html' } }],
  ['/page', { headers: { ...ada, accept: 'text/html', cookie: 'theme=dark' } }],
  ['/nothing', { headers: id }],
  ...['json', 'text', 'away', 'type', 'bad', 'bad&value=%E2%82%AC', 'bad&value=caf%C3%A9'].flatMap(
    (how) => [
      [`/plain?after=${how}`, { headers: id }] as const,
      [`/users/7?after=${how}`, { headers: ada }] as const,
      [`/users/7?after=${how}`, { headers: id }] as const,
      [`/plain?stop=throw&after=${how}`, { headers: id }] as const,
      [`/plain?stop=answer&after=${how}&gone`, { headers: id }] as const,
      [`/page?after=${how}`, { headers: { ...ada, accept: 'text/html' } }] as const,
    ],
  ),
]

/** The cases of the hooks, and what `handle` does around them. */
export const HANDLE_CASES: typeof HOOK_CASES = [
  ...HOOK_CASES,
  ['/asked', { headers: id }],
  ['/nothing?handle=answer', { headers: id }],
  ...[
    ...[
      'pass',
      'answer',
      'set',
      'set-answer',
      'cookie-answer',
      'login',
      'throw',
      'return',
      'crash',
      'user',
    ],
    ...['replace', 'late', 'late&value=%E2%82%AC', 'late&value=caf%C3%A9'],
  ].flatMap((how) => [
    [`/plain?handle=${how}`, { headers: { ...id, cookie: 'theme=dark' } }] as const,
    [`/plain?handle=${how}&stop=throw`, { headers: id }] as const,
    [`/plain?handle=${how}&stop=answer&after=json`, { headers: id }] as const,
    [`/plain?handle=${how}&after=bad&value=%E2%82%AC`, { headers: id }] as const,
    [`/users/7?handle=${how}`, { headers: ada }] as const,
    [`/users/crash?handle=${how}`, { headers: ada }] as const,
    [`/page?handle=${how}`, { headers: { ...ada, accept: 'text/html' } }] as const,
    [
      `/orders?handle=${how}`,
      {
        method: 'POST',
        headers: { ...id, 'content-type': 'application/json' },
        body: '{"item":"a","count":2}',
      },
    ] as const,
  ]),
]
