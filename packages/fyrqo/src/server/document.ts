/** Build the same document, script inventory and styles for static, buffered and streamed rendering. */
import {
  ISLAND_PRELOAD,
  ISLAND_SHARED_PRELOAD_BYTES,
  LANG,
  SPECULATION_EAGERNESS,
  VIEWPORT,
} from '#config/defaults'
import { type HeaderRule, inlineScripts, policyKey, withNonce } from '#config/headers'
import { serialize } from '#config/serial'
import { scriptJson } from '#config/text'
import type { HeadData, RequestContext } from '#router'
import { dataOf, unlessError } from '#router/answers'
import type * as Spec from '#spec'
import type { ClientManifest, ClientNavigation, RouteCss } from '#spec'
import type { App, AppOptions } from './app-types.ts'
import { ANY_ROUTE } from './inventory.ts'
import {
  collectState,
  escapeHtml,
  type IslandUse,
  island,
  type RenderContext,
  type RenderStream,
  SWAP_SCRIPT,
} from './runtime.ts'

export function resolveHead(
  mod: { head?: unknown },
  ctx: RequestContext,
  data: unknown,
  into: HeadData,
): void {
  // The context itself with this one's data: a copy would read what is only made when the app asks, such as its address.
  const given = typeof mod.head === 'function' ? mod.head(Object.assign(ctx, { data })) : mod.head
  const h = dataOf(unlessError(given)) as HeadData | undefined
  if (!h) return
  if (h.title !== undefined) into.title = h.title
  if (h.description !== undefined) into.description = h.description
  if (h.meta) into.meta = [...(into.meta ?? []), ...h.meta]
  if (h.links) into.links = [...(into.links ?? []), ...h.links]
}

function tag(name: string, attrs: Record<string, string>): string {
  let html = `<${name}`
  for (const [key, value] of Object.entries(attrs)) html += ` ${key}="${escapeHtml(value)}"`
  return `${html}>`
}

/** The `<link>` of a file of the build. */
export function resourceLink(
  rel: 'stylesheet' | 'modulepreload',
  href: string,
  sri: ClientManifest['integrity'],
): string {
  const integrity = sri?.[href]
  return tag('link', integrity ? { rel, href, integrity } : { rel, href })
}

// The second distinct load-time owner makes a shared chunk eligible. An entry repeated
// on the page counts once, and a disabled router or deferred island cannot promote a file.
function appendShared(
  preload: Set<string>,
  router: string | undefined,
  shared: NonNullable<ClientManifest['sharedImports']>,
  remaining: number,
): void {
  const seen = new Set<string>()
  const roots = [...preload]
  if (router && !preload.has(router)) roots.push(router)
  for (const root of roots) {
    const imports = shared[root]
    if (!imports) continue
    for (const [file, bytes] of Object.entries(imports)) {
      if (file === router || preload.has(file) || bytes > remaining) continue
      if (!seen.has(file)) {
        seen.add(file)
        continue
      }
      preload.add(file)
      remaining -= bytes
      if (remaining === 0) return
    }
  }
}

/** What `inside` made of a text of the build: every page has the same ones, and they can be long. */
const made = new WeakMap<object, { text: string; safe: string }>()

/** `text`, which `of` holds, as it can stand inside a `<style>` or `<script>`: nothing in it ends the element. */
function inside(name: 'style' | 'script', of: object, text: string): string {
  const known = made.get(of)
  // In dev the same object can get another text.
  if (known?.text === text) return known.safe
  const safe = text.replace(name === 'style' ? /<\/style/gi : /<\/script/gi, `<\\/${name}`)
  made.set(of, { text, safe })
  return safe
}

function sheetLink(sheet: RouteCss['css'], sri: ClientManifest['integrity']): string {
  return 'inline' in sheet
    ? `<style>${inside('style', sheet, sheet.inline)}</style>`
    : resourceLink('stylesheet', sheet.href, sri)
}

function fontLinks(fonts: readonly string[]): string {
  let html = ''
  for (const href of fonts)
    html += tag('link', { rel: 'preload', href, as: 'font', type: 'font/woff2', crossorigin: '' })
  return html
}

const stateScript = (state: Record<string, unknown>, first: boolean, everybody = false): string =>
  `<script type="application/json" ${first ? 'id="fyrqo-state"' : 'data-fyrqo-state'}${everybody ? ' data-everybody' : ''}>${scriptJson(serialize(state))}</script>`

const loaderBody = (manifest: ClientManifest): string => inside('script', manifest, manifest.loader)

function loaderScript(app: App, streaming: boolean): string {
  // The state and island HTML are already parsed. An earlier router module can still be downloading.
  const early = streaming || (app.manifest.router && clientNavigation(app.options ?? {}))
  return `<script type="module"${early ? ' async' : ''}>${loaderBody(app.manifest)}</script>`
}

/** Whether pages have Speculation Rules, so browsers make the next one ahead: not with `prerender: false` or in dev. */
export function pagesAhead(o: AppOptions): boolean {
  // Client navigation fetches pages itself (on hover); browser prerendering would double the work.
  return o.prerender !== false && !o.dev && !clientNavigation(o)
}

const PAGES_AHEAD = JSON.stringify({
  and: [{ href_matches: '/*' }, { not: { selector_matches: '[data-no-prerender]' } }],
})

/** The Speculation Rules of every page, or `undefined` when there are none. */
function speculationRules(o: AppOptions): string | undefined {
  if (!pagesAhead(o)) return undefined
  const eagerness = JSON.stringify(o.prerender ?? SPECULATION_EAGERNESS)
  return `{"prerender":[{"where":${PAGES_AHEAD},"eagerness":${eagerness}}]}`
}

/** An inline script Fyrqo writes, and why (`security/scripts.json`). */
export interface InlineScript {
  reason: Spec.ScriptReason
  text: string
}

/**
 * Every inline script a page of this build can have, with why it is there: what a Content Security Policy lists the
 * hashes of, and the build's script inventory. The same for every page and request.
 */
export function inlineScriptsOf(
  manifest: ClientManifest,
  options: AppOptions = {},
): InlineScript[] {
  const out: InlineScript[] = [
    { reason: 'streaming', text: SWAP_SCRIPT.slice('<script>'.length, -'</script>'.length) },
  ]
  if (manifest.loader) out.push({ reason: 'loader', text: loaderBody(manifest) })
  if (manifest.importMap) out.push({ reason: 'import-map', text: manifest.importMap })
  const rules = speculationRules(options)
  if (rules) out.push({ reason: 'speculation-rules', text: rules })
  if (options.head)
    for (const text of inlineScripts(options.head)) out.push({ reason: 'head', text })
  // Prerendered pages: preferences and the locale set before the first paint.
  if (options.preferences?.declared?.length)
    out.push({ reason: 'preference', text: options.preferences.script })
  if (options.i18n?.script) out.push({ reason: 'locale', text: options.i18n.script })
  for (const text of manifest.beforePaint ?? []) out.push({ reason: 'before-paint', text })
  return out
}

/**
 * The bodies of every inline script a page of this build can have: what a Content Security Policy lists the hashes
 * of. The same for every page and request, so the policy is one string, computed at build time.
 */
export function inlineScriptBodies(manifest: ClientManifest, options: AppOptions = {}): string[] {
  return inlineScriptsOf(manifest, options).map((s) => s.text)
}

/** What a page adds to the document for its locale and the reader's preferences. */
export interface PageExtras {
  /** Attributes of `<html>`, with their leading space. */
  html: string
  /** Inline scripts at the top of `<head>` (prerendered pages). */
  scripts: string
  /** Alternate, canonical and `og:locale` tags, after the page's links. */
  seo: string
}

/**
 * A page that is whole. `everybody`: it is made for every visitor (`prerender`, `revalidate`), which its state says: in a
 * field that nobody filled is not what this visitor has there.
 */
export function document(
  app: App,
  head: HeadData,
  body: string,
  islands: IslandUse[],
  state: Record<string, unknown> | null,
  extras: PageExtras | undefined,
  path: string,
  nonce: string | undefined,
  own: RouteCss | undefined,
  everybody = false,
): string {
  const tail =
    islands.length > 0
      ? (state ? stateScript(state, true, everybody) : '') +
        withNonce(loaderScript(app, false), nonce)
      : ''
  return `${documentStart(app, head, islands, false, extras, path, nonce, own)}${body}${tail}</body></html>`
}

/** The build marker for the page at `path`: the build, then its policy rules (`#1,3`) if any. */
function withPolicy(build: string, rules: readonly HeaderRule[] | undefined, path: string): string {
  const key = rules ? policyKey(rules, path) : ''
  return key ? `${build}#${key}` : build
}

/** Draws the island behind a page of `route` that loads the page's custom elements, where it has some. */
export function pageElements(
  { islands }: Pick<App['manifest'], 'islands'>,
  route: string | null,
): (() => unknown) | undefined {
  const id = `:elements:${route ?? ANY_ROUTE}`
  return islands[id] ? () => island(id, 'Elements', () => null)({ 'client:load': true }) : undefined
}

/**
 * Everything up to and including `<body>`. `streaming`: regions will follow the shell. `own`: the route's own
 * stylesheet (`css.split`), after the shared one.
 */
function documentStart(
  app: App,
  head: HeadData,
  islands: IslandUse[],
  streaming: boolean,
  extras: PageExtras | undefined,
  path: string,
  nonce: string | undefined,
  own: RouteCss | undefined,
): string {
  const o = app.options ?? {}
  const nav = clientNavigation(o)
  const viewport = o.viewport ?? VIEWPORT
  let h = '<meta charset="utf-8">'
  if (viewport !== false) h += `<meta name="viewport" content="${escapeHtml(viewport)}">`
  // `security.sri`: the import map goes before any module loads, so `import()` of an island is checked too.
  const sri = app.manifest.integrity
  const modules = islands.length > 0 || (nav !== null && app.manifest.router !== undefined)
  if (app.manifest.importMap && modules)
    h += withNonce(`<script type="importmap">${app.manifest.importMap}</script>`, nonce)
  if (extras) h += withNonce(extras.scripts, nonce)
  // `app.beforePaint`, after Fyrqo's own (a module can read the attributes they set), before any stylesheet.
  // The nonce on the tag only: the script's own text is the module's.
  if (app.manifest.beforePaint)
    for (const script of app.manifest.beforePaint)
      h += `<script${nonce ? ` nonce="${nonce}"` : ''}>${script}</script>`
  h += `<title>${escapeHtml(head.title ?? '')}</title>`
  if (head.description) h += tag('meta', { name: 'description', content: head.description })
  if (head.meta) for (const m of head.meta) h += tag('meta', m)
  if (head.links) for (const l of head.links) h += tag('link', l)
  if (extras) h += extras.seo
  const css = app.manifest.css
  const style = layoutStyle(app.manifest, o, nav !== null, islands.length > 0, streaming)
  if (style) h += `<style>${style}</style>`
  if (app.manifest.fonts) h += fontLinks(app.manifest.fonts)
  if (own?.fonts) h += fontLinks(own.fonts)
  if (css && 'href' in css) h += resourceLink('stylesheet', css.href, sri)
  // Layouts in scanner order, then the page. Old manifests have only the last sheet.
  if (own?.layouts) for (const sheet of own.layouts) h += sheetLink(sheet, sri)
  if (own) h += sheetLink(own.css, sri)
  let preload: Set<string> | undefined
  for (const i of islands) {
    if (i.strategy !== 'load' || !(o.islands?.preload ?? ISLAND_PRELOAD)) continue
    preload ??= new Set()
    preload.add(i.url)
    // The island's catalog chunk loads with it (`fyrqo/i18n`).
    if (i.catalog) preload.add(i.catalog)
  }
  const budget = o.islands?.sharedPreloadBytes ?? ISLAND_SHARED_PRELOAD_BYTES
  if (preload && budget > 0 && app.manifest.sharedImports)
    appendShared(preload, nav ? app.manifest.router : undefined, app.manifest.sharedImports, budget)
  if (preload) for (const href of preload) h += resourceLink('modulepreload', href, sri)
  if (nav && app.manifest.router) {
    const { mode: _mode, ...settings } = nav
    h += tag('meta', {
      name: 'fyrqo-nav',
      content: JSON.stringify({
        ...settings,
        // A page under other path rules for its policies (CSP...) has its own marker: the
        // router loads it as a document, so the browser applies them.
        build: withPolicy(app.manifest.build ?? '', o.headers, path),
        ...(app.manifest.loading ? { loading: app.manifest.loading } : {}),
      }),
    })
    const integrity = sri?.[app.manifest.router]
    h += withNonce(
      `<script type="module" src="${escapeHtml(app.manifest.router)}"${integrity ? ` integrity="${integrity}"` : ''}></script>`,
      nonce,
    )
  }
  const rules = speculationRules(o)
  if (rules) h += withNonce(`<script type="speculationrules">${rules}</script>`, nonce)
  // The app's own head, from its config: trusted, so its scripts get the nonce too.
  if (o.head) h += withNonce(o.head, nonce)
  const html = extras ? extras.html : ` lang="${escapeHtml(o.lang ?? LANG)}"`
  return `<!doctype html><html${html}><head>${h}</head><body>${streaming ? withNonce(SWAP_SCRIPT, nonce) : ''}`
}

// The renderer and CSP generator must agree byte for byte, including the HTML end-tag escape.
function layoutStyle(
  manifest: ClientManifest,
  o: AppOptions,
  nav: boolean,
  islands: boolean,
  streaming: boolean,
): string {
  const css = manifest.css
  let style = o.viewTransitions === false ? '' : '@view-transition{navigation:auto}'
  if (islands || nav || streaming) style += 'fyrqo-island{display:contents}'
  if (nav) style += 'fyrqo-outlet{display:contents}'
  if (streaming) style += 'fyrqo-suspense{display:contents}'
  return css && 'inline' in css ? style + inside('style', css, css.inline) : style
}

/** All possible layout sheets for this build, independent of route count and request data. */
export function inlineStyleBodies(
  manifest: ClientManifest,
  options: AppOptions,
  streaming: boolean,
): string[] {
  const nav = clientNavigation(options) !== null
  const sheet = (islands: boolean, stream: boolean) =>
    layoutStyle(manifest, options, nav, islands, stream)
  const bodies = new Set([sheet(false, false), sheet(true, false)])
  if (streaming) bodies.add(sheet(true, true))
  bodies.delete('')
  return [...bodies]
}

/** The client navigation settings, or `null` in document mode. */
export function clientNavigation(o: AppOptions): ClientNavigation | null {
  const n = o.navigation
  if (!n || n === 'document') return null
  return n === 'client' ? { mode: 'client' } : n
}

/** Sends the shell at once, then each Suspense region as it finishes. */
export function streamResponse(
  app: App,
  head: HeadData,
  stream: RenderStream,
  ctx: RenderContext,
  status: number,
  headers: Headers,
  extras: PageExtras | undefined,
  path: string,
  nonce: string | undefined,
  own: RouteCss | undefined,
  onError: (e: unknown) => void,
): Response {
  const encoder = new TextEncoder()
  const sent = new Set<string>()
  /** State of stores first used since the last call. */
  const newState = (first: boolean): string => {
    const all = ctx.scope ? collectState(ctx.scope) : null
    if (!all) return ''
    const fresh = Object.fromEntries(Object.entries(all).filter(([id]) => !sent.has(id)))
    for (const id of Object.keys(fresh)) sent.add(id)
    return Object.keys(fresh).length > 0 ? stateScript(fresh, first) : ''
  }
  let loader = false
  /**
   * The island loader, once, after the first HTML that holds an island: a page without one sends no code for them.
   * `async`: islands wake up without waiting for the rest of the stream.
   */
  const wake = (): string => {
    if (loader || ctx.islands.length === 0) return ''
    loader = true
    return withNonce(loaderScript(app, true), nonce)
  }
  let open = true
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      // Once the client has gone, stop: never write to a closed stream.
      const write = (html: string): void => {
        if (open) controller.enqueue(encoder.encode(html))
      }
      write(
        `${documentStart(app, head, ctx.islands, true, extras, path, nonce, own)}${stream.shell}${newState(true)}${wake()}`,
      )
      try {
        for await (const chunk of stream.chunks()) {
          if (!open) break
          write(chunk + newState(false) + wake())
        }
      } catch (e) {
        onError(e)
      }
      if (!open) return
      write('</body></html>')
      controller.close()
    },
    cancel() {
      open = false
    },
  })
  const response = new Response(body, { status, headers })
  response.headers.set('content-type', 'text/html; charset=utf-8')
  // Proxies that buffer (nginx) would hold the shell back.
  response.headers.set('x-accel-buffering', 'no')
  return response
}
