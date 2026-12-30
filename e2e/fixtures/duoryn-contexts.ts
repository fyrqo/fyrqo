/** An app whose functions take the context of a request, for `e2e/duoryn-contexts.test.ts`. */

/** The files of the app. */
export const CONTEXT_FILES: Readonly<Record<string, string>> = {
  'src/lib/visitor.ts': `import { error, json, redirect } from 'fyrqo/server'
import type { RequestContext } from 'fyrqo/server'
export interface Visitor { name: string; admin: boolean }

/** It reads a cookie, which makes the answer the visitor's own when there is one. */
export function visitor(ctx: RequestContext): Visitor | null {
  const name = ctx.cookies.get('name')
  return name ? { name, admin: name === 'ada' } : null
}

type Ctx = RequestContext<{ id: string }>
export const idOf = ({ params }: Ctx) => params.id
/** From one to the other, with a header and an answer that it throws. */
export const needed = async (ctx: RequestContext, role: string): Promise<Visitor> => {
  const found = visitor(ctx)
  ctx.setHeader('x-role', role)
  if (!found) throw redirect('/login?to=' + encodeURIComponent(ctx.url.pathname), 303)
  if (role === 'admin' && !found.admin) throw error(403, 'Admins only')
  return found
}

/** It gives nothing, and sets cookies: every one counts. */
export function keep(ctx: RequestContext, value: string): void {
  ctx.cookies.set('last', value, { path: '/', maxAge: 60 })
  ctx.setHeader('x-kept', value)
}

/** An answer or nothing. */
export const refused = (ctx: RequestContext, most: number): Response | undefined => {
  const asked = Number(ctx.url.searchParams.get('n') ?? '0')
  ctx.setHeader('x-most', String(most))
  return asked > most ? json({ error: 'too many', most }, { status: 429, headers: { 'x-own': 'refused' } }) : undefined
}

/** It says nothing of the answer. */
export const agent = (ctx: RequestContext) => ctx.request.headers.get('x-agent') ?? 'none'
/** It calls itself. */
export function depth(ctx: RequestContext, n: number): number {
  if (n === 0) return ctx.url.searchParams.getAll('d').length
  return depth(ctx, n - 1) + 1
}
/** What a hook has added. */
export const added = (ctx: RequestContext): string => ctx.locals.team
export const same = <T>(ctx: RequestContext, value: T): T => {
  ctx.setHeader('x-same', 'yes')
  return value
}
`,
  'src/hooks.ts': `import type { HookRequestContext, RequestContext } from 'fyrqo/server'
import { visitor } from './lib/visitor.ts'
const team = (ctx: HookRequestContext) => ({ locals: { team: ctx.url.searchParams.get('team') ?? 'none' } })
const who = (ctx: RequestContext) => ({ locals: { who: visitor(ctx)?.name ?? 'nobody' } })
export const before = [team, who] as const
`,
  'src/routes/who/+server.ts': `import { json } from 'fyrqo/server'
import type { RequestContext } from 'fyrqo/server'
import { added, agent, depth, visitor } from '../../lib/visitor.ts'
export const GET = (ctx: RequestContext) =>
  json({ who: visitor(ctx), agent: agent(ctx), depth: depth(ctx, 3), team: added(ctx), hook: ctx.locals.who })
`,
  'src/routes/items/[id]/+server.ts': `import { json } from 'fyrqo/server'
import type { RequestContext } from 'fyrqo/server'
import { idOf, needed, same } from '../../../lib/visitor.ts'
export const GET = async (ctx: RequestContext<{ id: string }>) => {
  ctx.setHeader('x-role', 'before')
  ctx.setHeader('x-first', idOf(ctx))
  const user = await needed(ctx, ctx.url.searchParams.get('role') ?? 'any')
  return json({ id: same(ctx, idOf(ctx)), n: same(ctx, 2), user })
}
`,
  'src/routes/tried/+server.ts': `import { json } from 'fyrqo/server'
import type { RequestContext } from 'fyrqo/server'
import { needed } from '../../lib/visitor.ts'
const strict = (ctx: RequestContext): number => {
  ctx.setHeader('x-strict', 'yes')
  if (!ctx.url.searchParams.has('ok')) throw new Error('not ok')
  return 1
}
export const GET = async (ctx: RequestContext) => {
  let says = 'fine'
  try {
    strict(ctx)
  } catch (e) {
    says = e instanceof Error ? e.message : 'other'
  }
  if (ctx.url.searchParams.has('user')) await needed(ctx, 'admin')
  if (ctx.url.searchParams.has('caught'))
    try {
      says = (await needed(ctx, 'admin')).name
    } catch (e) {
      says = e instanceof Error ? e.message : 'an answer'
    }
  return json({ says })
}
`,
  'src/routes/keep/+server.ts': `import { json } from 'fyrqo/server'
import type { RequestContext } from 'fyrqo/server'
import { keep, refused } from '../../lib/visitor.ts'
export const POST = (ctx: RequestContext) => {
  keep(ctx, 'one')
  if (ctx.url.searchParams.has('twice')) keep(ctx, 'two; three')
  const no = refused(ctx, 5)
  if (no) return no
  return json({ kept: true })
}
export const GET = (ctx: RequestContext) => refused(ctx, 2) ?? json([1, 2].map((n) => n + ctx.url.pathname.length))
`,
  'src/routes/page/+page.tsx': `import type { PageProps } from 'fyrqo'
import type { RequestContext } from 'fyrqo/server'
import { needed, visitor } from '../../lib/visitor.ts'
export const loader = async (ctx: RequestContext) => {
  const user = ctx.url.searchParams.has('need') ? await needed(ctx, 'admin') : visitor(ctx)
  return { name: user?.name ?? 'nobody' }
}
export default function Page({ data }: PageProps<'/page'>) {
  return <main><h1>{data.name}</h1></main>
}
`,
}

const AS = (name: string) => ({ headers: { cookie: `name=${name}` } })

/** What each request of the tests asks. */
export const CONTEXT_CASES: readonly (readonly [string, RequestInit])[] = [
  ['/who', {}],
  ['/who?team=red&d=1&d=2', { headers: { 'x-agent': 'test', cookie: 'name=ada; other=1' } }],
  ['/items/7', {}],
  ['/items/7', AS('ada')],
  ['/items/a%20b?role=admin', AS('ada')],
  ['/items/7?role=admin', AS('bob')],
  ['/tried', {}],
  ['/tried?ok', {}],
  ['/tried?user', {}],
  ['/tried?user&ok', AS('bob')],
  ['/tried?user', AS('ada')],
  ['/tried?caught', {}],
  ['/tried?caught', AS('bob')],
  ['/tried?caught', AS('ada')],
  ['/keep', { method: 'POST' }],
  ['/keep?twice&n=9', { method: 'POST' }],
  ['/keep', {}],
  ['/keep?n=3', {}],
  ['/page', {}],
  ['/page', AS('bob')],
  ['/page?need', AS('ada')],
  ['/page?need', {}],
]
