/** An app whose methods have hooks of their own (`route({ before, after })`), for `e2e/duoryn-methods.test.ts`. */

/** The files of the app. */
export const METHOD_FILES: Readonly<Record<string, string>> = {
  'src/lib/hooks.ts': `import { error, json, redirect } from 'fyrqo/server'
import type { After, HookRequestContext } from 'fyrqo/server'

/** It keeps some out, and tells the others who they are. */
export const member = ({ request, setHeader }: HookRequestContext) => {
  const name = request.headers.get('x-user')
  setHeader('x-asked', 'member')
  if (name === 'crash') throw new Error('a secret')
  if (name === 'gone') throw error(410, 'gone')
  if (name === 'away') throw redirect('/plain', 303)
  if (!name) return json({ why: 'nobody' }, { status: 401, headers: { 'x-own': 'member' } })
  return { locals: { member: { name, admin: name === 'ada' } } }
}

export const seen: After = ({ response }) => {
  response.headers.set('x-seen', String(response.status))
  response.headers.append('x-order', 'seen')
}
`,
  'src/hooks.ts': `import type { After, HookRequestContext } from 'fyrqo/server'
export const before = [
  ({ setHeader }: HookRequestContext) => {
    setHeader('x-asked', 'app')
    setHeader('x-app', '1')
    return { locals: { from: 'app' } }
  },
]
const last: After = ({ response }) => {
  response.headers.append('x-order', 'app')
  response.headers.set('x-had', response.headers.get('x-seen') ?? 'none')
}
export const after = [last]
`,
  'src/routes/plain/+server.ts': `import { json } from 'fyrqo/server'
export const GET = () => json({ plain: true })
`,
  // Hooks of the file around those of the method, and one without them beside it.
  'src/routes/items/[id]/+server.ts': `import { route, s } from 'fyrqo/openapi'
import { error, json } from 'fyrqo/server'
import type { After } from 'fyrqo/server'
import { member, seen } from '../../../lib/hooks.ts'
export const before = [() => ({ locals: { list: ['file'] } })]
const own: After = ({ response }) => { response.headers.append('x-order', 'file') }
export const after = [own]
export const GET = route(
  {
    params: s.object({ id: s.integer() }),
    query: s.object({ most: s.integer({ minimum: 1 }).optional() }),
    before: [
      member,
      ({ locals, setHeader }, { params, query }) => {
        setHeader('x-id', String(params.id))
        if (query.most !== undefined && params.id > query.most) return error(409, 'too much for ' + locals.from)
        return { locals: { double: params.id * 2 } }
      },
    ],
    after: [
      seen,
      ({ response }) => {
        response.headers.append('x-order', 'inline')
      },
    ],
  },
  ({ locals, cookies }, { params }) => {
    if (params.id === 13) throw error(404, 'no thirteen')
    if (params.id === 14) throw new Error('a secret')
    cookies.set('item', String(params.id), { path: '/' })
    return json({ id: params.id, member: locals.member, double: locals.double, from: locals.from, list: locals.list })
  },
)
export const DELETE = () => json({ deleted: true })
`,
  // They get the body, and the answer of one passes those behind it.
  'src/routes/orders/+server.ts': `import { route, s } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'
import { member, seen } from '../../lib/hooks.ts'
const Order = s.object({ name: s.string({ minLength: 1 }), count: s.integer() })
export const POST = route(
  {
    body: Order,
    before: [member, (_ctx, { body }) => (body.count > 9 ? json({ most: 9, name: body.name }, { status: 422 }) : { locals: { size: body.count + 1 } })],
    after: [seen, ({ response }) => (response.status === 422 ? new Response('replaced', { status: 400 }) : undefined)],
  },
  ({ locals }, { body }) => json({ order: body, size: locals.size, by: locals.member.name }, { status: 201 }),
)
`,
  // Only one that runs after it, and a list that has a name.
  'src/routes/after/+server.ts': `import { route } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'
import { seen } from '../../lib/hooks.ts'
const all = [seen] as const
export const GET = route({ after: all, rules: { cache: 'public, max-age=5' } }, () => json({ after: true }))
export const PUT = route(
  { before: [({ setHeader }) => setHeader('cache-control', 'no-store')], rules: { cache: 'public, max-age=5' } },
  () => json({ put: true }),
)
`,
}

const as = (name: string, more: RequestInit = {}): RequestInit => ({
  ...more,
  headers: { 'x-user': name, 'content-type': 'application/json' },
})
const order = (body: unknown, name = 'ada'): RequestInit =>
  as(name, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) })

/** What the tests ask both servers. */
export const METHOD_CASES: readonly (readonly [string, RequestInit])[] = [
  ['/plain', {}],
  ['/items/7', {}],
  ['/items/7', as('ada')],
  ['/items/7', as('bob')],
  ['/items/7', as('bob', { method: 'HEAD' })],
  ['/items/7?most=5', as('ada')],
  ['/items/7?most=0', as('ada')],
  ['/items/x', {}],
  ['/items/13', as('ada')],
  ['/items/14', as('ada')],
  ['/items/7', as('crash')],
  ['/items/7', as('gone')],
  ['/items/7', as('away')],
  ['/items/7', { method: 'DELETE' }],
  ['/items/7', { method: 'PUT' }],
  ['/orders', order({ name: 'tea', count: 3 })],
  ['/orders', order({ name: 'tea', count: 30 })],
  ['/orders', order({ name: 'tea', count: 3 }, '')],
  ['/orders', order({ name: '', count: 3 })],
  ['/orders', order({ name: 'tea', count: 3, more: true })],
  ['/orders', order('{')],
  ['/after', {}],
  ['/after', { method: 'PUT' }],
]
