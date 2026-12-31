/** Run page actions and layout loaders, render the document and recover through the nearest boundary. */

import { LANG, RENDER_TIMEOUT } from '#config/defaults'
import { errorJson, isBodyless } from '#config/http'
import { I18N_KEY, PREFS_KEY, PROMISES_KEY, STATE_KEY, URL_KEY } from '#config/keys'
import { type Maybe, whenHere } from '#config/maybe'
import { slashHref, type TrailingSlash } from '#config/paths'
import { readLate } from '#config/read-late'
import { currentScope, isThenable, type JSX, Suspense, type SuspenseProps } from '#core'
import {
  type Boundary,
  type ErrorProps,
  type Fallback,
  type HeadData,
  type HookRequestContext,
  type LayoutModule,
  type LoadingModule,
  type PageModule,
  type RequestContext,
  type RouteDef,
  routed,
} from '#router'
import { dataOf, wrongStatus } from '#router/answers'
import type { FolderParams } from '#router/match'
import { type Access, admission, admitted } from './access.ts'
import { outcomeBefore } from './acted.ts'
import type { App, AppOptions } from './app-types.ts'
import { platformOf } from './context-parts.ts'
import { clientGone, goneResponse } from './disconnect.ts'
import {
  clientNavigation,
  document,
  type PageExtras,
  pageElements,
  resolveHead,
  streamResponse,
} from './document.ts'
import {
  htmlLang,
  type I18nRuntime,
  localeState,
  pageMark,
  preferenceAttrs,
  readPreferences,
  seoTags,
  translateHead,
} from './i18n.ts'
import { isAsync, Late } from './late.ts'
import { timed } from './observe.ts'
import { prerenders } from './platform.ts'
import { PagePromises } from './promises.ts'
import { crossSite, type requestObservers, wantsHtml } from './request-context.ts'
import {
  defaulted,
  HttpError,
  htmlResponse,
  plainError,
  refusal,
  varyOn,
  withHeaders,
} from './responses.ts'
import {
  c,
  collectState,
  escapeHtml,
  type RenderContext,
  RenderTimeoutError,
  renderShell,
  renderToStringAsync,
  SSRNode,
} from './runtime.ts'
import { pageCache } from './visitor.ts'

export interface PageContext {
  resolvedPaths?: WeakMap<Request, string>
  app: App
  dev: boolean
  report: ReturnType<typeof requestObservers>['report']
  pagesServed: (platform: unknown) => boolean
  slashes: TrailingSlash
  csrf: boolean
  /** Origins of other sites that may post forms and open channels here, on this host. */
  trusted: (platform: unknown) => string[]
  i18n: { o: NonNullable<AppOptions['i18n']>; rt: I18nRuntime } | null
  prefs: AppOptions['preferences'] | null
  fallbacks: (Fallback & { id: string; params: FolderParams })[]
}

function pageScope(
  pages: PageContext,
  ctx: RequestContext,
  renderCtx: RenderContext,
  head: HeadData,
  status: number,
  prerender: boolean,
): PageExtras | undefined {
  const { app, i18n, prefs } = pages
  let extras: PageExtras | undefined
  // The render's scope: the request's (its URL, stores and session), the state this render hands to the browser,
  // and translation and preferences.
  // The request's map itself, not a copy: a request renders one page at a time (an error page only after the
  // page's render has ended), and each render starts its own state.
  const data = currentScope()?.data ?? new Map<unknown, unknown>([[URL_KEY, ctx.url]])
  if (!data.has(I18N_KEY)) data.set(I18N_KEY, localeState(app, ctx))
  data.set(STATE_KEY, new Map())
  renderCtx.scope = { data }
  if (i18n || prefs) {
    extras = { html: '', scripts: '', seo: '' }
    if (i18n) {
      const { o, rt } = i18n
      const locale = ctx.locale
      renderCtx.resolveCatalog = (id) => app.manifest.i18n?.[id]?.[locale]
      if (head.title !== undefined) head.title = translateHead(o, locale, head.title)
      if (head.description !== undefined)
        head.description = translateHead(o, locale, head.description)
      if (head.meta)
        head.meta = head.meta.map((m) =>
          m.content === undefined ? m : { ...m, content: translateHead(o, locale, m.content) },
        )
      extras.html = ` ${htmlLang(o, locale)}`
      const path = rt.splitPrefix(rt.linkOptions(o), ctx.url.pathname)[1]
      if (status < 400)
        extras.seo = seoTags(
          o,
          {
            locale,
            path: o.routing.startsWith('prefix') ? path : ctx.url.pathname,
            search: ctx.url.search,
            origin: prerender ? null : ctx.url.origin,
            protocol: ctx.url.protocol,
            slashes: pages.slashes,
          },
          (head.links ?? []).some((l) => l.rel === 'canonical'),
        )
      if (prerender && status === 200 && o.script) {
        extras.scripts += `<script>${o.script}</script>`
        extras.html += pageMark(ctx.url.pathname, pages.slashes)
      }
    } else extras.html = ` lang="${escapeHtml(app.options?.lang ?? LANG)}"`
    if (prefs) {
      const values = readPreferences(prefs, ctx.request.headers.get('cookie'))
      data.set(PREFS_KEY, values)
      extras.html += preferenceAttrs(prefs, values)
      if (prerender) extras.scripts = `<script>${prefs.script}</script>${extras.scripts}`
    }
  }

  return extras
}

/**
 * Runs the loaders at once and waits for their data. The first that fails or answers, thrown or returned, ends the
 * wait. A loader that returns a plain value adds no promise.
 */
function loadAll(loaders: readonly (() => unknown)[], promises: PagePromises): Maybe<unknown[]> {
  const running: unknown[] = []
  let waits = false
  const data = (out: unknown): unknown => promises.hear(dataOf(out))
  try {
    for (const load of loaders) {
      const out = load()
      const later = isThenable(out)
      waits ||= later
      running.push(later ? out.then(data) : data(out))
    }
  } catch (e) {
    // Answered at once: nobody waits for the loaders already running, so a failure of theirs has no other handler.
    void Promise.allSettled(running)
    throw e
  }
  return waits ? Promise.all(running) : running
}

/**
 * Runs layout loaders (and the leaf's) in parallel, then renders the document. `leafLoads`: the leaf has a loader
 * of its own (an error page's data is its props), so that `load` is timed only when a loader ran.
 */
function renderTree(
  pages: PageContext,
  leaf: { head?: unknown },
  layouts: LayoutModule[],
  ctx: RequestContext,
  headers: Headers,
  status: number,
  loadLeaf: () => unknown,
  leafLoads: boolean,
  view: (data: unknown) => unknown,
  promises: PagePromises,
): Maybe<Response> {
  const loading = () => loadAll([...layouts.map((l) => () => l.loader?.(ctx)), loadLeaf], promises)
  const loads = leafLoads || layouts.some((l) => l.loader !== undefined)
  return whenHere(loads ? timed(ctx.request, 'load', loading) : loading(), (results) =>
    timed(ctx.request, 'render', () =>
      renderDocument(pages, leaf, layouts, ctx, headers, status, view, results, promises),
    ),
  )
}

/** Listens to the promises that the loaders of `page` hand out: a failure it does not show goes to `handleError`. */
function withPromises(
  pages: PageContext,
  ctx: RequestContext,
  status: number,
  page: (promises: PagePromises) => Maybe<Response>,
): Maybe<Response> {
  const promises = new PagePromises((e) => {
    // `error(404)` or a redirect is an answer, not a failure, and nobody is left to give it to.
    if (e instanceof HttpError || e instanceof Response) return
    pages.report(e, ctx, 'stream', status, 'a promise failed that the page did not show')
  })
  currentScope()?.data.set(PROMISES_KEY, promises)
  return promises.during(() => page(promises))
}

/** The document of a page whose loaders have run (`results`: the layouts' data, then the leaf's). */
/**
 * What the parts of a page say in their `head`, from the outermost layout to the page. With `trailingSlash: 'always'`
 * the `url` that they get has its slash: a canonical link made of it names the page, not a redirect to it.
 */
function headOf(
  parts: readonly { head?: unknown }[],
  ctx: RequestContext,
  results: readonly unknown[],
  slashes: TrailingSlash,
): HeadData {
  const head: HeadData = {}
  const resolve = (): void => {
    for (const [i, part] of parts.entries()) resolveHead(part, ctx, results[i], head)
  }
  const own = Object.getOwnPropertyDescriptor(ctx, 'url')
  if (slashes !== 'always' || !own || !parts.some((part) => typeof part.head === 'function'))
    resolve()
  else {
    // Only for them: `ctx.path` and the page itself have the path that routes are matched by.
    const value = new URL(slashHref(ctx.url.href, slashes))
    Object.defineProperty(ctx, 'url', { configurable: true, enumerable: true, value })
    try {
      resolve()
    } finally {
      Object.defineProperty(ctx, 'url', own)
    }
  }
  return head
}

function renderDocument(
  pages: PageContext,
  leaf: { head?: unknown },
  layouts: LayoutModule[],
  ctx: RequestContext,
  headers: Headers,
  status: number,
  view: (data: unknown) => unknown,
  results: unknown[],
  promises: PagePromises,
): Maybe<Response> {
  const { app, dev, slashes, report, i18n } = pages
  const leafData = results[results.length - 1]
  const head = headOf([...layouts, leaf], ctx, results, slashes)

  const propsWarn = app.options?.islands?.propsWarn
  const renderCtx: RenderContext = {
    resolveIsland: (id) => app.manifest.islands[id],
    islands: [],
    dev,
    ...(propsWarn !== undefined ? { propsWarn } : {}),
  }
  const prerender = prerenders(ctx)
  // `app.site` says where the page is. `trailingSlash: 'ignore'`: `/about/` serves the page too, so it names `/about`
  // as the one to index. With `i18n`, its own canonical link does both.
  const site = app.options?.site
  if (
    status < 400 &&
    (site || slashes === 'ignore') &&
    !i18n &&
    !(head.links ?? []).some((l) => l.rel === 'canonical')
  )
    head.links = [
      ...(head.links ?? []),
      {
        rel: 'canonical',
        href: slashHref(
          `${site ?? (prerender ? '' : ctx.url.origin)}${ctx.url.pathname}${ctx.url.search}`,
          slashes,
        ),
      },
    ]
  const extras = pageScope(pages, ctx, renderCtx, head, status, prerender)
  renderCtx.scope?.data.set(PROMISES_KEY, promises)
  const base = { params: ctx.params, url: ctx.url }
  const outlet = clientNavigation(app.options ?? {}) !== null
  const shown: unknown[] = []
  const render = (): unknown => {
    let node: unknown = view(leafData)
    // Client navigation shows `+loading` here while the next page loads.
    if (outlet) node = [new SSRNode('<fyrqo-outlet>'), node, new SSRNode('</fyrqo-outlet>')]
    for (let i = layouts.length - 1; i >= 0; i--) {
      const layout = layouts[i]
      if (!layout) continue
      shown[i] = node
      // An `async` layout is called once, and the page in it drawn in each pass.
      const children = (isAsync(layout.default) ? new Late(() => shown[i]) : node) as JSX.Element
      node = c(layout.default, { ...base, data: results[i] as never, children })
    }
    const elements = pageElements(app.manifest, ctx.route.id)
    return elements ? [node, elements()] : node
  }
  const timeout = { timeout: app.options?.renderTimeout ?? RENDER_TIMEOUT }
  // `css.split`: the route's own stylesheet (an error page under a route links it too).
  const own = ctx.route.id === null ? undefined : app.manifest.routeCss?.[ctx.route.id]
  // Prerendering (static files) waits for everything: the file must be complete HTML.
  const path = ctx.url.pathname
  const whole = (body: string): Response => {
    const state = renderCtx.scope ? collectState(renderCtx.scope) : null
    const { islands } = renderCtx
    return htmlResponse(
      document(app, head, body, islands, state, extras, path, ctx.nonce, own, prerender),
      status,
      headers,
    )
  }
  if (prerender) return renderToStringAsync(render, renderCtx, timeout).then(whole)
  const stream = renderShell(render, renderCtx, {
    ...timeout,
    onError: (e, id) => pages.report(e, ctx, 'stream', status, `streamed region ${id} failed`),
  })
  return whenHere(stream, (stream) =>
    stream.streaming
      ? streamResponse(
          app,
          head,
          { ...stream, chunks: () => promises.streaming(stream.chunks()) },
          renderCtx,
          status,
          headers,
          extras,
          path,
          ctx.nonce,
          own,
          (e) => report(e, ctx, 'stream', status, 'streaming failed'),
        )
      : whole(stream.shell),
  )
}

export function renderPage(
  pages: PageContext,
  page: PageModule,
  layouts: LayoutModule[],
  ctx: RequestContext,
  headers: Headers,
  loading: LoadingModule | undefined,
  /** `Cache-Control` from the route's rules, else the framework's default for pages. */
  cache: string | undefined,
): Maybe<Response> {
  return withPromises(pages, ctx, 200, (promises) =>
    answerPage(pages, page, layouts, ctx, headers, loading, cache, promises),
  )
}

/** What the page's action makes of a post: the page's `form`, and its status. */
async function runAction(
  { csrf, trusted }: PageContext,
  page: PageModule,
  ctx: RequestContext,
  headers: Headers,
  promises: PagePromises,
): Promise<{ form: unknown; status: number }> {
  if (!page.action) throw refusal(headers, 405, 'Method Not Allowed', { allow: 'GET, HEAD' })
  if (csrf && crossSite(ctx, trusted(platformOf(ctx)))) {
    ctx.audit('csrf.refused', { path: ctx.url.pathname })
    throw refusal(headers, 403, 'Cross-site form submission')
  }
  // An action made with `implement()` or `route()` validates the post: invalid input renders the page again,
  // with the values and field errors as `form`, and a 400 (RFC 0019).
  const before = await outcomeBefore(ctx)
  if (before) return { form: before.value, status: 200 }
  const submit = page.action['~submit']
  const outcome = submit ? await submit(ctx) : { value: await page.action(ctx) }
  if ('invalid' in outcome) return { form: outcome.invalid, status: 400 }
  return { form: promises.hear(dataOf(outcome.value)), status: 200 }
}

/** The `+loading` page is rendered only if the page actually waits. */
const whileLoading = readLate<
  { loading: LoadingModule; shown: () => unknown },
  Required<SuspenseProps>
>({
  fallback: ({ loading }) => loading.default() as JSX.Element,
  children: ({ shown }) => shown as JSX.Element,
})

/** Runs the page's action for a post, then renders it. */
function answerPage(
  pages: PageContext,
  page: PageModule,
  layouts: LayoutModule[],
  ctx: RequestContext,
  headers: Headers,
  loading: LoadingModule | undefined,
  cache: string | undefined,
  promises: PagePromises,
): Maybe<Response> {
  const { method } = ctx.request
  const view =
    (form: unknown) =>
    (data: unknown): unknown => {
      // `search` only for pages with a schema: page islands serialize their props.
      const props = {
        params: ctx.params,
        url: ctx.url,
        data: data as never,
        form,
        ...(page.search !== undefined ? { search: ctx.search } : {}),
      }
      // Client-only page: an island the browser renders, with `+loading` in its place until then.
      if (page.ssr === false)
        return page.default({
          ...props,
          'client:only': loading ? () => loading.default() : true,
        } as never)
      // A page that is an island is the page itself, on screen from the start: it comes to life at load.
      const shown = (): unknown => c(page.default, { ...props, 'client:load': true } as never)
      // With a `+loading` page, a page that waits for data streams: layouts and the
      // loading page first, the page when its data arrives.
      return loading ? Suspense(whileLoading({}, { loading, shown })) : shown()
    }
  const render = ({ form, status }: { form: unknown; status: number }): Maybe<Response> =>
    renderTree(
      pages,
      page,
      layouts,
      ctx,
      headers,
      status,
      () => page.loader?.(ctx),
      page.loader !== undefined,
      view(form),
      promises,
    )
  const reads = method === 'GET' || method === 'HEAD'
  const answer = reads
    ? render({ form: undefined, status: 200 })
    : runAction(pages, page, ctx, headers, promises).then(render)
  return whenHere(answer, (response) => {
    if (!response.headers.has('cache-control')) {
      response.headers.set('cache-control', cache ?? pageCache(response))
      // Only the framework's default: a `headers` rule in the config may replace it (`page.cache` too).
      defaulted.set(response, new Set(['cache-control']))
    }
    return response
  })
}

/** `ctx.route` for what is asked around an error page: the pattern of its folder. */
function folderInfo(pattern: string): HookRequestContext['route']
function folderInfo(pattern: string): { id: string } {
  return { id: pattern }
}

type Folder = PageContext['fallbacks'][number]
type Pick = (b: { error?: Boundary; notFound?: Boundary }) => Boundary | undefined

/** `ctx` as a page in a folder gets it: with the folder's params, out of the route's or (`path`) of the address. */
const inFolder = (f: Folder, ctx: RequestContext, path: string | null): HookRequestContext => ({
  ...ctx,
  params: (path === null ? f.params.of(ctx.params) : f.params.at(path)) ?? {},
  route: folderInfo(f.pattern),
})

/** The folders a route is in, its own first. By their files: a group's URL is that of the folder around it. */
function foldersOf(route: RouteDef, all: readonly Folder[]): Folder[] {
  const path = `${route.id.replace(/^\//, '')}/`
  return all
    .filter((f) => f.id === '/' || path.startsWith(`${f.id}/`))
    .sort((a, b) => b.id.length - a.id.length)
}

/**
 * The error pages to draw for a request, nearest first and each once, with the folder it is in: the outermost that has
 * it. `own`: the route's, which an app without folders has alone.
 */
function pagesOf(
  own: Boundary | undefined,
  folders: readonly Folder[],
  pick: Pick,
): { boundary: Boundary; home?: Folder }[] {
  const found = new Map<Boundary['page'], { boundary: Boundary; home?: Folder }>()
  if (own) found.set(own.page, { boundary: own })
  for (const home of folders) {
    const boundary = pick(home)
    const known = boundary && found.get(boundary.page)?.home
    if (boundary && (!known || home.id.length < known.id.length))
      found.set(boundary.page, { boundary, home })
  }
  return [...found.values()]
}

/**
 * The error page for a status, the layouts it is drawn in, and the context (`at`) these get. For a request that was
 * let in, the route's nearest one. Else the nearest whose layouts would let it in to a page in that folder, with what
 * such a page would get: one of the route's own folders, or at an address without a route of those it falls under.
 */
async function boundaryFor(
  pages: PageContext,
  status: number,
  ctx: RequestContext,
  route: RouteDef | null,
  access: Access | undefined,
): Promise<(Boundary & { at: RequestContext }) | null> {
  const { app, fallbacks, report } = pages
  const pick: Pick = (b) => (status === 404 ? (b.notFound ?? b.error) : b.error)
  const mayShow = admission(app, access, ctx.route.id, (e) =>
    report(e, ctx, 'error-page', status, 'a check around the error page failed'),
  )
  // A route without an error page has none around it either.
  const own = route ? pick(route) : undefined
  if (
    route &&
    own &&
    access &&
    admitted(access) &&
    (await mayShow({ id: route.id, layouts: own.layouts }, routed(ctx)))
  )
    return { ...own, at: ctx }
  const path = pages.resolvedPaths?.get(ctx.request) ?? ctx.url.pathname
  const around = !route
    ? fallbacks.filter((f) => f.params.at(path))
    : own
      ? foldersOf(route, fallbacks)
      : []
  for (const { boundary, home } of pagesOf(own, around, pick)) {
    const folder = { id: home?.id ?? '', layouts: boundary.layouts, layoutIds: home?.layoutIds }
    const at = home ? inFolder(home, ctx, route ? null : path) : routed(ctx)
    if (await mayShow(folder, at)) return { ...boundary, at: { ...ctx, params: at.params } }
  }
  // None of them lets the request in: the page at the root, on its own.
  const root = around.find((f) => f.id === '/')
  const page = root ? pick(root)?.page : status === 404 ? app.notFound : undefined
  return page ? { page: page as never, layouts: [], at: ctx } : null
}

/** Renders the error page inside its layouts; falls back to no layouts, then to plain HTML. */
async function renderError(
  pages: PageContext,
  status: number,
  message: string,
  ctx: RequestContext,
  headers: Headers,
  route: RouteDef | null,
  access: Access | undefined,
  stack?: string,
): Promise<Response> {
  const { report } = pages
  const boundary = await boundaryFor(pages, status, ctx, route, access)
  if (!boundary) return plainError(status, message, headers)
  const { at } = boundary
  const props: ErrorProps = {
    status,
    message,
    params: route ? ctx.params : at.params,
    url: ctx.url,
    requestId: ctx.requestId,
  }
  if (stack) props.stack = stack
  const view = (): unknown => c(boundary.page.default, { ...props, 'client:load': true } as never)
  for (const layouts of [boundary.layouts, []]) {
    try {
      return await withPromises(pages, at, status, (promises) =>
        renderTree(
          pages,
          boundary.page,
          layouts,
          at,
          headers,
          status,
          () => props,
          false,
          view,
          promises,
        ),
      )
    } catch (e) {
      report(e, ctx, 'error-page', status, 'error page failed to render')
      if (layouts.length === 0) break
    }
  }
  return plainError(status, message, headers)
}

/**
 * Turns anything thrown while handling a request into a response. `access`: how far the request came through its
 * checks; `undefined` when it was refused before them.
 */
export async function fromThrown(
  pages: PageContext,
  thrown: unknown,
  ctx: RequestContext,
  headers: Headers,
  route: RouteDef | null,
  access?: Access,
): Promise<Response> {
  const { dev, report, pagesServed } = pages
  if (thrown instanceof Response) return withHeaders(thrown, headers)
  if (clientGone(thrown, ctx.request)) return goneResponse(ctx.request, dev)
  const e =
    thrown instanceof RenderTimeoutError
      ? new HttpError(504, thrown.message)
      : (thrown instanceof HttpError && wrongStatus(thrown)) || thrown
  const known = e instanceof HttpError
  const status = known ? e.status : 500
  if (!known) report(e, ctx, 'request', 500, route ? `route ${route.id}` : ctx.url.pathname)
  const message = known ? e.message : dev && e instanceof Error ? e.message : 'Something went wrong'
  const paged = Boolean(route?.page) || pagesServed(platformOf(ctx))
  if (!paged || !wantsHtml(ctx.request)) {
    const answer = withHeaders(errorJson(status, message), headers)
    // A browser gets the error page: a cache that keeps a 404 must not give it this JSON.
    return paged ? varyOn(answer, 'Accept') : answer
  }
  const stack = !known && dev && e instanceof Error ? e.stack : undefined
  const page = isBodyless(status)
    ? withHeaders(new Response(null, { status }), headers)
    : await renderError(pages, status, message, ctx, headers, route, access, stack)
  // Whatever the hooks and the loaders around the page set: nobody keeps an error page.
  page.headers.set('cache-control', 'no-store')
  return page
}
