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

export const before = [identify, sequence(mark, user), gate, late, (ctx: RequestContext) => ctx.setHeader('x-last', ctx.url.pathname)] as const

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

const id = { 'x-request-id': 'r-1' }
const ada = { ...id, 'x-user': 'ada' }

/** Requests whose answers have to be the same from both servers. */
export const HOOK_CASES: readonly (readonly [path: string, init: RequestInit])[] = [
  ...['', '?late', '?mark=a', '?mark=caf%C3%A9', '?mark=%F0%9F%98%80', '?mark='].map(
    (query) => [`/plain${query}`, { headers: id }] as const,
  ),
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
