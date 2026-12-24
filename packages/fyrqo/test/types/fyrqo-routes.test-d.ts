// Type tests of `fyrqo`: the route module types and `href` (RFC 0020). Type-checked by `bun run typecheck`, never
// run. Here no app's routes are declared (`fyrqo sync` writes them into `Routes`), so the ids are `never` and the
// hand-typed forms are what is tested; `test/cli/fixtures/typed-app` checks the generated ones.
import { expectTypeOf } from 'bun:test'
import {
  type ActionData,
  type AuditEvent,
  type CookieOptions,
  type Cookies,
  type EndpointHandler,
  type EndpointId,
  type ErrorProps,
  type Guard,
  type HeadData,
  type HookLocals,
  type HrefArgs,
  type HrefOptions,
  href,
  type JSX,
  type LayoutId,
  type LayoutProps,
  type LoaderData,
  type Locals,
  type PageId,
  type PageProps,
  type Params,
  type Platform,
  type RequestContext,
  type RouteId,
  type RouteInfo,
  type RouteLocals,
  type RouteParams,
  type SearchInput,
  type SearchParams,
  type Session,
  type SessionData,
} from 'fyrqo'
import type * as router from 'fyrqo/router'
import { error, type HttpError, notFound, redirect } from 'fyrqo/server'

// Ids: no routes declared, so none is valid.
expectTypeOf<RouteId>().toBeNever()
expectTypeOf<PageId>().toBeNever()
expectTypeOf<EndpointId>().toBeNever()
expectTypeOf<LayoutId>().toBeNever()
expectTypeOf<RouteParams<'/blog/[slug]'>>().toBeNever()

// href: only a declared page or endpoint id, so a typo fails to compile.
expectTypeOf(href).toEqualTypeOf<
  <R extends PageId | EndpointId>(route: R, ...args: HrefArgs<R>) => string
>()
expectTypeOf(href).parameter(0).toBeNever()
// @ts-expect-error '/nope' is no route of this app
href('/nope')
expectTypeOf<HrefOptions>().toEqualTypeOf<{ search?: SearchInput<string>; hash?: string }>()
// An id with no params takes no params, then the options.
expectTypeOf<HrefArgs<'/x'>>().toEqualTypeOf<[params?: never, options?: HrefOptions<'/x'>]>()
// Without a `search` schema, any value that fits in a query string.
type QueryValue = string | number | boolean
expectTypeOf<SearchInput<'/x'>>().toEqualTypeOf<
  Record<string, QueryValue | readonly QueryValue[] | undefined>
>()
expectTypeOf<SearchParams<'/x'>>().toEqualTypeOf<Record<string, never>>()

// Params and RouteParams: the matcher's strings.
expectTypeOf<Params>().toEqualTypeOf<Record<string, string>>()

// RequestContext: params typed by hand, or the plain one.
type Ctx = RequestContext<{ slug: string }>
expectTypeOf<Ctx['params']>().toEqualTypeOf<{ slug: string }>()
expectTypeOf<RequestContext['params']>().toEqualTypeOf<Params>()
expectTypeOf<Ctx['search']>().toEqualTypeOf<Record<string, unknown>>()
expectTypeOf<Ctx['request']>().toEqualTypeOf<Request>()
expectTypeOf<Ctx['url']>().toEqualTypeOf<URL>()
expectTypeOf<Ctx['cookies']>().toEqualTypeOf<Cookies>()
expectTypeOf<Ctx['session']>().toEqualTypeOf<Session>()
expectTypeOf<Ctx['locals']>().toEqualTypeOf<Locals>()
expectTypeOf<Ctx['platform']>().toEqualTypeOf<Platform>()
expectTypeOf<Ctx['audit']>().toEqualTypeOf<
  (event: string, details?: Record<string, unknown>) => void
>()
// A literal that names no route is marked, and has no params.
expectTypeOf<RequestContext<'/nope'>>().toHaveProperty('unknown route').toEqualTypeOf<'/nope'>()
expectTypeOf<RequestContext<'/nope'>['params']>().toBeNever()

// EndpointHandler: a context in, a response out.
expectTypeOf<EndpointHandler>().toEqualTypeOf<
  (ctx: RequestContext) => Response | Promise<Response>
>()
expectTypeOf<EndpointHandler<{ id: string }>>()
  .parameter(0)
  .toEqualTypeOf<RequestContext<{ id: string }>>()
// @ts-expect-error an endpoint answers with a Response
export const noResponse: EndpointHandler = () => 'text'

// Guard: any answer; `false` means 403.
expectTypeOf<Guard>().toEqualTypeOf<(ctx: RequestContext) => unknown>()

// LoaderData and ActionData: from a module's functions. An answer they return (a `Response`, `error()`) is not data.
interface Module {
  loader: () => Promise<{ title: string } | Response | HttpError>
  action: () => Promise<{ saved: true } | Response | HttpError>
}
expectTypeOf<LoaderData<Module>>().toEqualTypeOf<{ title: string }>()
const loader = async (ctx: RequestContext) => {
  if (!ctx.locals.user) return redirect('/login')
  if (ctx.params.id === 'x') return notFound()
  return ctx.params.id ? { title: ctx.params.id } : error(400)
}
expectTypeOf<LoaderData<{ loader: typeof loader }>>().toEqualTypeOf<{ title: string }>()
expectTypeOf<LoaderData<{ loader: () => Response }>>().toBeNever()
// Data that has an error's fields, or a response's, is data.
interface Row {
  name: string
  message: string
  status: number
}
expectTypeOf<LoaderData<{ loader: () => Row | HttpError }>>().toEqualTypeOf<Row>()
expectTypeOf<ActionData<{ action: () => Row | Response }>>().toEqualTypeOf<Row>()
expectTypeOf<LoaderData<{ other: 1 }>>().toBeUndefined()
expectTypeOf<ActionData<Module>>().toEqualTypeOf<{ saved: true }>()
expectTypeOf<ActionData<{ loader: () => 1 }>>().toBeNever()

// PageProps: typed by hand with the data; an unknown route id is marked.
type Page = PageProps<{ title: string }, { slug: string }>
expectTypeOf<Page['data']>().toEqualTypeOf<{ title: string }>()
expectTypeOf<Page['params']>().toEqualTypeOf<{ slug: string }>()
expectTypeOf<Page['url']>().toEqualTypeOf<URL>()
expectTypeOf<PageProps<'/nope'>>().toHaveProperty('unknown route').toEqualTypeOf<'/nope'>()
// @ts-expect-error params are strings
export type BadParams = PageProps<unknown, { n: number }>

// LayoutProps: page props plus children.
expectTypeOf<LayoutProps<{ user: string }>['children']>().toEqualTypeOf<JSX.Element>()
expectTypeOf<LayoutProps<{ user: string }>['data']>().toEqualTypeOf<{ user: string }>()
expectTypeOf<LayoutProps<'/nope'>>().toHaveProperty('children').toEqualTypeOf<JSX.Element>()

// ErrorProps: a status and a safe message.
expectTypeOf<ErrorProps>().toExtend<{ status: number; message: string; url: URL }>()
expectTypeOf<ErrorProps<{ id: string }>['params']>().toEqualTypeOf<{ id: string }>()

// HeadData: a page's title, description and extra tags.
expectTypeOf<HeadData>().toEqualTypeOf<{
  title?: string
  description?: string
  meta?: Record<string, string>[]
  links?: Record<string, string>[]
}>()

// Cookies and CookieOptions.
expectTypeOf<Cookies['get']>().toEqualTypeOf<(name: string) => string | undefined>()
expectTypeOf<Cookies['set']>().parameter(2).toEqualTypeOf<CookieOptions | undefined>()
expectTypeOf<CookieOptions['sameSite']>().toEqualTypeOf<'strict' | 'lax' | 'none' | undefined>()
// @ts-expect-error sameSite is one of three
export const badCookie: CookieOptions = { sameSite: 'loose' }

// Session and SessionData: keys merged into SessionData are typed; others read as unknown.
expectTypeOf<keyof SessionData>().toBeNever()
expectTypeOf<Session['id']>().toBeString()
expectTypeOf<Session['regenerate']>().returns.toEqualTypeOf<Promise<void>>()
expectTypeOf<ReturnType<Session['get']>>().toEqualTypeOf<unknown>()
expectTypeOf<Session['authAge']>().returns.toEqualTypeOf<number | undefined>()

// Locals: any key, unknown values, until the app declares its own.
expectTypeOf<Locals['user']>().toBeUnknown()
// ctx.locals of a route: Locals plus what the before hooks return (none declared here); ctx.route its id.
expectTypeOf<RouteLocals<'/x'>>().toEqualTypeOf<Locals>()
expectTypeOf<RouteLocals>().toEqualTypeOf<router.RouteLocals>()
expectTypeOf<HookLocals<() => { locals: { user: string } }>>().toEqualTypeOf<{ user: string }>()
expectTypeOf<HookLocals<() => Promise<Response>>>().toBeUnknown()
expectTypeOf<RouteInfo<'/x'>['id']>().toEqualTypeOf<'/x'>()
expectTypeOf<RouteInfo>().toEqualTypeOf<router.RouteInfo>()

// Platform: what Fyrqo's servers pass, until `fyrqo sync` or the app adds the bindings.
expectTypeOf<keyof Platform>().toEqualTypeOf<'clientAddress' | 'requestId' | 'trace'>()

// AuditEvent: what `ctx.audit` writes.
expectTypeOf<AuditEvent>().toExtend<{
  event: string
  at: string
  requestId: string
  ip: string | null
  user: string | number | null
  details: Record<string, unknown>
}>()
