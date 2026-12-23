/** Run page actions and layout loaders, render the document and recover through the nearest boundary. */
import { CACHE_PAGE, LANG, PRERENDER_HEADER, RENDER_TIMEOUT } from '#config/defaults'
import { I18N_KEY, PREFS_KEY, STATE_KEY, URL_KEY } from '#config/keys'
import { currentScope, isThenable, type JSX, Suspense } from '#core'
import type {
  Boundary,
  createPrefixMatcher,
  ErrorProps,
  Fallback,
  HeadData,
  LayoutModule,
  LoadingModule,
  PageModule,
  RequestContext,
  RouteDef,
} from '#router'
import { dataOf } from '#router/answers'
import type { App, AppOptions } from './app-types.ts'
import { clientGone, goneResponse } from './disconnect.ts'
import {
  clientNavigation,
  document,
  type PageExtras,
  resolveHead,
  streamResponse,
} from './document.ts'
import {
  htmlLang,
  type I18nRuntime,
  preferenceAttrs,
  readPreferences,
  seoTags,
  translateHead,
} from './i18n.ts'
import { timed } from './observe.ts'
import { crossSite, type requestObservers, wantsHtml } from './request-context.ts'
import { defaulted, HttpError, htmlResponse, json, plainError, withHeaders } from './responses.ts'
import {
  collectState,
  escapeHtml,
  island,
  type RenderContext,
  RenderTimeoutError,
  renderToStream,
  renderToStringAsync,
  SSRNode,
} from './runtime.ts'

export interface PageContext {
  resolvedPaths?: WeakMap<Request, string>
  app: App
  dev: boolean
  report: ReturnType<typeof requestObservers>['report']
  pagesServed: (platform: unknown) => boolean
  slashes: AppOptions['trailingSlash']
  csrf: boolean
  trusted: string[]
  i18n: { o: NonNullable<AppOptions['i18n']>; rt: I18nRuntime } | null
  prefs: AppOptions['preferences'] | null
  fallbacks: (Fallback & { test: ReturnType<typeof createPrefixMatcher> })[]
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
  data.set(STATE_KEY, new Map())
  renderCtx.scope = { data }
  if (i18n || prefs) {
    extras = { html: '', scripts: '', seo: '' }
    if (i18n) {
      const { o, rt } = i18n
      const locale = ctx.locale
      data.set(I18N_KEY, {
        locale,
        catalog: o.catalogs[locale],
        protocol: ctx.url.protocol,
        links: rt.linkOptions(o),
      })
      renderCtx.resolveCatalog = (id) => app.manifest.i18n?.[id]?.[locale]
      if (head.title !== undefined) head.title = translateHead(o, locale, head.title)
      if (head.description !== undefined)
        head.description = translateHead(o, locale, head.description)
      if (head.meta)
        head.meta = head.meta.map((m) =>
          m.content === undefined ? m : { ...m, content: translateHead(o, locale, m.content) },
        )
      extras.html = ` ${htmlLang(o, locale)}`
      const path = rt.splitPrefix(rt.linkOptions(o) as never, ctx.url.pathname)[1]
      if (status < 400)
        extras.seo = seoTags(
          o,
          {
            locale,
            path: o.routing.startsWith('prefix') ? path : ctx.url.pathname,
            search: ctx.url.search,
            origin: prerender ? null : ctx.url.origin,
            protocol: ctx.url.protocol,
          },
          (head.links ?? []).some((l) => l.rel === 'canonical'),
        )
      if (prerender && status === 200 && o.script) extras.scripts += `<script>${o.script}</script>`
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
async function loadAll(loaders: readonly (() => unknown)[]): Promise<unknown[]> {
  const running: unknown[] = []
  try {
    for (const load of loaders) {
      const out = load()
      running.push(isThenable(out) ? out.then(dataOf) : dataOf(out))
    }
  } catch (e) {
    // Answered at once: nobody waits for the loaders already running, so a failure of theirs has no other handler.
    void Promise.allSettled(running)
    throw e
  }
  return Promise.all(running)
}

/**
 * Runs layout loaders (and the leaf's) in parallel, then renders the document. `leafLoads`: the leaf has a loader
 * of its own (an error page's data is its props), so that `load` is timed only when a loader ran.
 */
async function renderTree(
  pages: PageContext,
  leaf: { head?: unknown },
  layouts: LayoutModule[],
  ctx: RequestContext,
  headers: Headers,
  status: number,
  loadLeaf: () => unknown,
  leafLoads: boolean,
  view: (data: unknown) => unknown,
): Promise<Response> {
  const loading = () => loadAll([...layouts.map((l) => () => l.loader?.(ctx)), loadLeaf])
  const loads = leafLoads || layouts.some((l) => l.loader !== undefined)
  const results = await (loads ? timed(ctx.request, 'load', loading) : loading())
  return timed(ctx.request, 'render', () =>
    renderDocument(pages, leaf, layouts, ctx, headers, status, view, results),
  )
}

/** The document of a page whose loaders have run (`results`: the layouts' data, then the leaf's). */
async function renderDocument(
  pages: PageContext,
  leaf: { head?: unknown },
  layouts: LayoutModule[],
  ctx: RequestContext,
  headers: Headers,
  status: number,
  view: (data: unknown) => unknown,
  results: unknown[],
): Promise<Response> {
  const { app, dev, slashes, report, i18n } = pages
  const head: HeadData = {}
  for (const [i, l] of layouts.entries()) resolveHead(l, ctx, results[i], head)
  const leafData = results[results.length - 1]
  resolveHead(leaf, ctx, leafData, head)

  const propsWarn = app.options?.islands?.propsWarn
  const renderCtx: RenderContext = {
    resolveIsland: (id) => app.manifest.islands[id],
    islands: [],
    dev,
    ...(propsWarn !== undefined ? { propsWarn } : {}),
  }
  const prerender = ctx.request.headers.get(PRERENDER_HEADER) === '1'
  // `trailingSlash: 'ignore'`: `/about/` serves the page too, so it names `/about` as the one to index (with
  // `i18n`, its own canonical link does).
  if (
    status < 400 &&
    slashes === 'ignore' &&
    !i18n &&
    !(head.links ?? []).some((l) => l.rel === 'canonical')
  )
    head.links = [
      ...(head.links ?? []),
      {
        rel: 'canonical',
        href: `${prerender ? '' : ctx.url.origin}${ctx.url.pathname}${ctx.url.search}`,
      },
    ]
  const extras = pageScope(pages, ctx, renderCtx, head, status, prerender)
  const base = { params: ctx.params, url: ctx.url }
  const outlet = clientNavigation(app.options ?? {}) !== null
  const render = (): unknown => {
    let node: unknown = view(leafData)
    // Client navigation shows `+loading` here while the next page loads.
    if (outlet) node = [new SSRNode('<fyrqo-outlet>'), node, new SSRNode('</fyrqo-outlet>')]
    for (let i = layouts.length - 1; i >= 0; i--) {
      const layout = layouts[i] as LayoutModule
      const children = node as JSX.Element
      node = dataOf(layout.default({ ...base, data: results[i] as never, children }))
    }
    if (ctx.route.id !== null) {
      const id = `:elements:${ctx.route.id}`
      if (app.manifest.islands[id])
        node = [node, island(id, 'Elements', () => null)({ 'client:load': true })]
    }
    return node
  }
  const timeout = { timeout: app.options?.renderTimeout ?? RENDER_TIMEOUT }
  // `css.split`: the route's own stylesheet (an error page under a route links it too).
  const own = ctx.route.id === null ? undefined : app.manifest.routeCss?.[ctx.route.id]
  // Prerendering (static files) waits for everything: the file must be complete HTML.
  if (prerender) {
    const body = await renderToStringAsync(render, renderCtx, timeout)
    const state = renderCtx.scope ? collectState(renderCtx.scope) : null
    return htmlResponse(
      document(app, head, body, renderCtx.islands, state, extras, ctx.url.pathname, ctx.nonce, own),
      status,
      headers,
    )
  }
  const stream = await renderToStream(render, renderCtx, {
    ...timeout,
    onError: (e, id) => pages.report(e, ctx, 'stream', status, `streamed region ${id} failed`),
  })
  if (!stream.streaming) {
    const state = renderCtx.scope ? collectState(renderCtx.scope) : null
    return htmlResponse(
      document(
        app,
        head,
        stream.shell,
        renderCtx.islands,
        state,
        extras,
        ctx.url.pathname,
        ctx.nonce,
        own,
      ),
      status,
      headers,
    )
  }
  return streamResponse(
    app,
    head,
    stream,
    renderCtx,
    status,
    headers,
    extras,
    ctx.url.pathname,
    ctx.nonce,
    own,
    (e) => report(e, ctx, 'stream', status, 'streaming failed'),
  )
}

export async function renderPage(
  pages: PageContext,
  page: PageModule,
  layouts: LayoutModule[],
  ctx: RequestContext,
  headers: Headers,
  loading: LoadingModule | undefined,
  /** `Cache-Control` from the route's rules, else the framework's default for pages. */
  cache: string | undefined,
): Promise<Response> {
  const { csrf, trusted } = pages
  let form: unknown
  let status = 200
  const method = ctx.request.method
  if (method !== 'GET' && method !== 'HEAD') {
    if (!page.action)
      return new Response('Method Not Allowed', { status: 405, headers: { allow: 'GET, HEAD' } })
    if (csrf && crossSite(ctx, trusted)) {
      ctx.audit('csrf.refused', { path: ctx.url.pathname })
      return new Response('Cross-site form submission', { status: 403 })
    }
    // An action made with `implement()` or `route()` validates the post: invalid input renders the page again,
    // with the values and field errors as `form`, and a 400 (RFC 0019).
    const submit = page.action['~submit']
    const outcome = submit ? await submit(ctx) : { value: await page.action(ctx) }
    if ('invalid' in outcome) {
      form = outcome.invalid
      status = 400
    } else form = dataOf(outcome.value)
  }
  const response = await renderTree(
    pages,
    page,
    layouts,
    ctx,
    headers,
    status,
    () => page.loader?.(ctx),
    page.loader !== undefined,
    (data) => {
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
      const view = (): unknown => dataOf(page.default({ ...props, 'client:load': true } as never))
      // With a `+loading` page, a page that waits for data streams: layouts and the
      // loading page first, the page when its data arrives.
      return loading
        ? Suspense({
            // Rendered only if the page actually waits.
            get fallback() {
              return loading.default() as JSX.Element
            },
            get children() {
              return view as JSX.Element
            },
          })
        : view()
    },
  )
  if (!response.headers.has('cache-control')) {
    response.headers.set('cache-control', cache ?? CACHE_PAGE)
    // Only the framework's default: a `headers` rule in the config may replace it (`page.cache` too).
    defaulted.set(response, new Set(['cache-control']))
  }
  return response
}

/** The error page for a status: the route's nearest one, or the deepest folder's for unmatched URLs. */
function boundaryFor(
  pages: PageContext,
  status: number,
  route: RouteDef | null,
  pathname: string,
): Boundary | null {
  const { app, fallbacks } = pages
  const pick = (b: { error?: Boundary; notFound?: Boundary }): Boundary | undefined =>
    status === 404 ? (b.notFound ?? b.error) : b.error
  if (route) {
    const b = pick(route)
    if (b) return b
  } else {
    for (const f of fallbacks) {
      if (!f.test(pathname)) continue
      const b = pick(f)
      if (b) return b
    }
  }
  if (status === 404 && app.notFound) return { page: app.notFound as never, layouts: [] }
  return null
}

/** Renders the nearest error page inside its layouts; falls back to no layouts, then to plain HTML. */
async function renderError(
  pages: PageContext,
  status: number,
  message: string,
  ctx: RequestContext,
  headers: Headers,
  route: RouteDef | null,
  stack?: string,
): Promise<Response> {
  const { report } = pages
  headers.set('cache-control', 'no-store')
  const boundary = boundaryFor(
    pages,
    status,
    route,
    pages.resolvedPaths?.get(ctx.request) ?? ctx.url.pathname,
  )
  if (!boundary) return plainError(status, message, headers)
  const props: ErrorProps = {
    status,
    message,
    params: ctx.params,
    url: ctx.url,
    requestId: ctx.requestId,
  }
  if (stack) props.stack = stack
  const view = (): unknown =>
    dataOf(boundary.page.default({ ...props, 'client:load': true } as never))
  for (const layouts of [boundary.layouts, []]) {
    try {
      return await renderTree(
        pages,
        boundary.page,
        layouts,
        ctx,
        headers,
        status,
        () => props,
        false,
        view,
      )
    } catch (e) {
      report(e, ctx, 'error-page', status, 'error page failed to render')
      if (layouts.length === 0) break
    }
  }
  return plainError(status, message, headers)
}

/** Turns anything thrown while handling a request into a response. */
export async function fromThrown(
  pages: PageContext,
  thrown: unknown,
  ctx: RequestContext,
  headers: Headers,
  route: RouteDef | null,
): Promise<Response> {
  const { dev, report, pagesServed } = pages
  if (thrown instanceof Response) return withHeaders(thrown, headers)
  if (clientGone(thrown, ctx.request)) return goneResponse(ctx.request, dev)
  const e =
    thrown instanceof RenderTimeoutError
      ? new HttpError(504, 'The page took too long to load')
      : thrown
  const known = e instanceof HttpError
  const status = known ? e.status : 500
  if (!known) report(e, ctx, 'request', 500, route ? `route ${route.id}` : ctx.url.pathname)
  const message = known ? e.message : dev && e instanceof Error ? e.message : 'Something went wrong'
  if (!wantsHtml(ctx.request) || (!route?.page && !pagesServed(ctx.platform)))
    return withHeaders(json({ status, message }, { status }), headers)
  const stack = !known && dev && e instanceof Error ? e.stack : undefined
  return renderError(pages, status, message, ctx, headers, route, stack)
}
