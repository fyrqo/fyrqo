/** Type assertions over the generated `routes.d.ts`; `route-types.test.ts` runs tsc on this app. */
import {
  type ActionData,
  type HookLocals,
  type EndpointId,
  type Guard,
  href,
  type LayoutProps,
  type LoaderData,
  type PageId,
  type PageProps,
  type RequestContext,
  type RouteId,
} from 'fyrqo'
import {
  type Body,
  createClient,
  type Params,
  type Query,
  type RequestOf,
  type ResponseOf,
} from 'fyrqo/client'
import { connect } from 'fyrqo/realtime'
import type { JobContext } from 'fyrqo/jobs'
import { error, type HookRequestContext, sequence } from 'fyrqo/server'
// Not `fyrqo/test`: its plugin check has a route of its own, which no app's types know.
import { createContext } from '../../../../../src/cli/testing/context.ts'
import { before, type User } from './hooks.ts'
import { loader, type Post } from './routes/blog/[slug]/+page.tsx'

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
type Expect<T extends true> = T
type Blog = PageProps<'/blog/[slug]'>

export type Checks = [
  Expect<Equal<PageId, '/about' | '/blog/[slug]' | '/docs/[...path]' | '/[[lang]]/pricing'>>,
  Expect<Equal<EndpointId, '/api/items' | '/api/users/[id]' | '/files/[name].txt'>>,
  // Pages: data from the loader, form from the action (minus Response), params, search.
  Expect<Equal<Blog['data'], { post: Post; page: number }>>,
  Expect<Equal<Blog['params'], { slug: string }>>,
  Expect<Equal<Blog['search'], { page: number; q?: string | undefined }>>,
  Expect<Equal<Blog['form'], { saved: true } | undefined>>,
  Expect<Equal<PageProps<'/docs/[...path]'>['data'], number>>,
  Expect<Equal<PageProps<'/docs/[...path]'>['params'], { path: string }>>,
  Expect<Equal<PageProps<'/[[lang]]/pricing'>['params'], { lang?: string }>>,
  Expect<Equal<PageProps<'/about'>['data'], undefined>>,
  Expect<Equal<PageProps<'/about'>['search'], undefined>>,
  // Layouts: their own loader's data; ids keep route groups.
  Expect<Equal<LayoutProps<'/'>['data'], { user: string }>>,
  Expect<Equal<LayoutProps<'/(marketing)'>['data'], undefined>>,
  // Contexts.
  Expect<Equal<RequestContext<'/api/users/[id]'>['params'], { id: string }>>,
  Expect<Equal<RequestContext<'/blog/[slug]'>['search'], { page: number; q?: string | undefined }>>,
  Expect<Equal<RequestContext<'/about'>['search'], Record<string, never>>>,
  Expect<Equal<RequestContext<'/files/[name].txt'>['search'], { line?: number | undefined }>>,
  // Loader and action data by route id, as by module.
  Expect<Equal<LoaderData<'/blog/[slug]'>, { post: Post; page: number }>>,
  Expect<Equal<ActionData<'/blog/[slug]'>, { saved: true }>>,
  // Request and response types by route id: from route()'s schemas, else from the handler and json().
  Expect<Equal<Params<'/api/users/[id]'>, { id: string }>>,
  Expect<Equal<ResponseOf<'/api/users/[id]', 'GET'>, { id: string; name: string }>>,
  Expect<Equal<Body<'/api/items', 'POST'>, { name: string }>>,
  Expect<Equal<ResponseOf<'/api/items', 'POST', 201>, { id: number; name: string }>>,
  Expect<Equal<Query<'/api/items', 'GET'>, { limit: number }>>,
  Expect<Equal<RequestOf<'/api/items', 'POST'>['body'], { name: string }>>,
  // A literal that is no route: `never`, not `unknown`.
  Expect<Equal<PageProps<'/blgo'>['data'], never>>,
  // The generic forms still work.
  Expect<Equal<PageProps<{ a: 1 }>['data'], { a: 1 }>>,
  Expect<Equal<PageProps<string>['data'], string>>,
  Expect<Equal<RequestContext<{ id: string }>['params'], { id: string }>>,
  Expect<Equal<RequestContext['params'], Record<string, string>>>,
  // `ctx.route.id`: the route's id, any route's (or `null` where none matched) on a plain context.
  Expect<Equal<RequestContext<'/blog/[slug]'>['route']['id'], '/blog/[slug]'>>,
  Expect<Equal<RequestContext['route']['id'], RouteId | `/_fyrqo/ch/${string}` | null>>,
  Expect<Equal<HookRequestContext['route']['id'], RouteId | `/_fyrqo/ch/${string}`>>,
  // `locals`: what the `before` hooks that run for a route return. src/hooks.ts's everywhere.
  Expect<Equal<RequestContext['locals']['user'], User>>,
  Expect<Equal<RequestContext<'/blog/[slug]'>['locals']['user'], User>>,
  // A layout's, for the routes below it.
  Expect<Equal<RequestContext<'/about'>['locals']['campaign'], string>>,
  Expect<Equal<RequestContext<'/(marketing)'>['locals']['campaign'], string>>,
  // An endpoint has those of the layouts above it too, though it draws none of them.
  Expect<Equal<RequestContext<'/api/users/[id]'>['locals']['trace'], string>>,
  // A route's own, endpoint included; a hook that returns one of two shapes adds either.
  Expect<Equal<RequestContext<'/api/users/[id]'>['locals']['owner'], string>>,
  Expect<Equal<HookLocals<(() => { locals: { a: 1 } } | { locals: { b: 2 } }) | (() => undefined)>, { a: 1 } | { b: 2 }>>,
]

/** Locals that are not added where a context is used do not type-check as anything but `unknown`. */
export function locals(blog: RequestContext<'/blog/[slug]'>, about: RequestContext<'/about'>): void {
  const name: string = about.locals.user.name
  const campaign: string = about.locals.campaign
  void [name, campaign]
  // @ts-expect-error: the (marketing) layout's hook does not run for /blog/[slug]
  blog.locals.campaign.toUpperCase()
  // @ts-expect-error: a misspelled local is `unknown`
  blog.locals.usr.name
  // @ts-expect-error: a route's own hook adds to that route only
  blog.locals.owner.toUpperCase()
}

/** A helper for any route takes the context of each, and one for some params that of each route with them. */
export function helped(blog: RequestContext<'/blog/[slug]'>, user: RequestContext<'/api/users/[id]'>): string[] {
  const host = (ctx: RequestContext) => ctx.url.hostname + ctx.locals.user.name
  const slug = (ctx: RequestContext<{ slug: string }>) => ctx.params.slug
  // @ts-expect-error: this route has no `slug`
  slug(user)
  return [host(blog), host(user), slug(blog)]
}

/** `ctx.channels` has the app's channels, each with the events that its contract sends. */
export function shipped(ctx: RequestContext, job: JobContext): void {
  for (const { channels } of [ctx, job]) {
    channels.chat.to('room').emit('message', { from: 'shop', text: 'Shipped' })
    channels.chat.to('room').close(error(401, 'Signed out'))
    // @ts-expect-error: no such channel
    channels.chta.broadcast('message', { from: 'shop', text: 'Shipped' })
    // @ts-expect-error: no such event
    channels.chat.broadcast('mesage', { from: 'shop', text: 'Shipped' })
    // @ts-expect-error: not what the event carries
    channels.chat.broadcast('message', 'Shipped')
  }
}

/** A guard has what the hooks of src/hooks.ts add, and nothing of those that run after it. */
export const memberOnly: Guard = (ctx) => {
  const name: string = ctx.locals.user.name
  // @ts-expect-error: the (marketing) layout's hook runs after its guard
  ctx.locals.campaign.toUpperCase()
  return name !== ''
}

/** `sequence()` keeps what its hooks add. */
export async function sequenced(ctx: HookRequestContext): Promise<void> {
  const both = sequence(
    () => ({ locals: { a: 1 } }),
    async () => ({ locals: { b: 'two' } }),
  )
  const out = await both(ctx)
  if (out instanceof Response) return
  const sum: [number, string] = [out.locals.a, out.locals.b]
  void sum
}

/** `createContext({ route })` of a test: what it gives fits the code that names the same route, and a hook. */
export async function tested(): Promise<void> {
  const ctx = createContext({
    route: '/blog/[slug]',
    params: { slug: 'x' },
    search: { page: 2 },
    locals: { user: { id: 'u1', name: 'Ann' }, more: 1 },
  })
  const types: [
    Expect<Equal<typeof ctx.params, { slug: string }>>,
    Expect<Equal<typeof ctx.search, { page: number; q?: string | undefined }>>,
    Expect<Equal<typeof ctx.locals.user, User>>,
    Expect<Equal<typeof ctx.route.id, '/blog/[slug]'>>,
  ] = [true, true, true, true]
  void types
  await loader(ctx)
  for (const hook of before) await hook(ctx)
  // A route without params needs none.
  const about: RequestContext<'/about'> = createContext({ route: '/about' })
  void about
  // @ts-expect-error: the route has a param
  await loader(createContext({ route: '/blog/[slug]' }))
  // @ts-expect-error: the context of another route
  await loader(createContext({ route: '/docs/[...path]', params: { path: 'x' } }))
  // @ts-expect-error: a context that names no route
  await loader(createContext({ params: { slug: 'x' } }))
}

export const links: string[] = [
  href('/blog/[slug]', { slug: 'x' }, { search: { page: 2 }, hash: 'top' }),
  href('/about'),
  href('/about', {}),
  href('/docs/[...path]', { path: 'a/b' }),
  href('/[[lang]]/pricing'),
  href('/[[lang]]/pricing', { lang: 'fr' }),
  href('/api/users/[id]', { id: '1' }),
  href('/files/[name].txt'),
  // An endpoint's `search`; a page or an endpoint without one takes any query.
  href('/files/[name].txt', {}, { search: { line: 3 } }),
  href('/about', {}, { search: { from: 'news', tag: ['a', 'b'] } }),
  href('/api/users/[id]', { id: '1' }, { search: { fields: 'name' } }),
  // @ts-expect-error: not a route
  href('/blgo'),
  // @ts-expect-error: missing param
  href('/blog/[slug]'),
  // @ts-expect-error: extra param
  href('/about', { x: '1' }),
  // @ts-expect-error: wrong param name
  href('/blog/[slug]', { id: 'x' }),
  // @ts-expect-error: search that does not match the page's schema
  href('/blog/[slug]', { slug: 'x' }, { search: { page: 'two' } }),
  // @ts-expect-error: nor the endpoint's
  href('/files/[name].txt', {}, { search: { line: 'three' } }),
]

const api = createClient()

export async function client(): Promise<void> {
  const user = await api.get('/api/users/[id]', { params: { id: '1' }, query: { fields: 'name' } })
  const item = await api.post('/api/items', { body: { name: 'x' } })
  const list = await api.get('/api/items', { query: { limit: 5 } })
  // `limit` has a default.
  await api.get('/api/items')
  // A contract's endpoint, which can also answer `problem()`; `days` has a default.
  const invited = await api.post('/api/users/[id]', { params: { id: '1' }, body: { email: 'a@b.c' } })
  // Its `route()` has no `params` schema.
  const renamed = await api.patch('/api/users/[id]', { params: { id: '1' }, body: { name: 'x' } })
  const types: [
    Expect<Equal<typeof user, { id: string; name: string }>>,
    Expect<Equal<typeof item, { id: number; name: string }>>,
    Expect<Equal<typeof list, { limit: number }>>,
    Expect<Equal<typeof renamed, { renamed: string }>>,
    Expect<Equal<typeof invited, { until: number }>>,
  ] = [true, true, true, true, true]
  void types
  // @ts-expect-error: not an endpoint
  await api.get('/api/nope')
  // @ts-expect-error: the endpoint has no PUT
  await api.put('/api/users/[id]', { params: { id: '1' } })
  // @ts-expect-error: params are required
  await api.get('/api/users/[id]')
  // @ts-expect-error: there too
  await api.patch('/api/users/[id]', { body: { name: 'x' } })
}

export function realtime(): void {
  const chat = connect('chat')
  chat.emit('send', { text: 'hi' })
  chat.on('message', (m) => {
    const from: string = m.from
    void from
  })
  // @ts-expect-error: not a client event of the contract
  chat.emit('nope', {})
  // @ts-expect-error: no such channel
  connect('chta')
}
