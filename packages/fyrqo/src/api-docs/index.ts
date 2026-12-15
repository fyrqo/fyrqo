/**
 * The API reference page (RFC 0031 §7): one HTML document rendered from an OpenAPI document, served by both runtimes
 * as the same bytes and exportable as a static file. Fyrqo's own markup and CSS, no UI dependency. Scripts only for
 * search and the filters, the switchers, the credentials and "Try it" (`script.ts`); the rest is server-rendered.
 */
import { API_DOCS_CODE_SAMPLES, API_DOCS_GROUPS } from '#config/defaults'
import { record } from '#config/guards'
import type { TrailingSlash } from '#config/paths'
import { type GroupBy, type Json, readModel } from './model.ts'
import type { OperationContext } from './operation.ts'
import { mainContent, type ServiceLink, sidebar, topBar } from './page.ts'
import type { SampleKind } from './samples.ts'
import { PAGE_SCRIPT, SCHEME_SCRIPT } from './script.ts'
import { stylesheet } from './style.ts'
import { esc } from './text.ts'
import { authDialog } from './try.ts'
import { changelog } from './versions.ts'

export type { ServiceLink } from './page.ts'
export type { SampleKind } from './samples.ts'

export interface ApiDocsOptions {
  /** Page title. Default: the document's `info.title`. */
  title?: string
  /** Logo image URL, shown next to the title. */
  logo?: string
  favicon?: string
  /** Send real requests from the page. Default `true`. */
  tryIt?: boolean
  /** Code samples per operation, in this order. Default: all three. */
  codeSamples?: SampleKind[]
  /** Group operations that name no group by route folder (default) or by tag. `paths` is `folders`. */
  groups?: GroupBy
  theme?: {
    /** `light`, `dark`, or `system` (the default, with a toggle). */
    mode?: 'light' | 'dark' | 'system'
    /** Accent color (any CSS color). */
    accent?: string
    /** Extra stylesheet URL (a Prismora theme, your brand). */
    stylesheet?: string
    /** Extra CSS, inlined. */
    css?: string
  }
  /** Other reference pages for the service switcher, this one marked `current`. */
  services?: ServiceLink[]
  /** The `clients` entry the document is: its typed client sample reads `Clients['<name>']`. */
  client?: string
}

/** Text a `<style>` element can hold: it can't close itself. */
const styleText = (css: string): string => css.replace(/<\/style/gi, '<\\/style')

/** The API reference page for an OpenAPI document. */
export function renderApiDocs(doc: Json, options: ApiDocsOptions = {}): string {
  const model = readModel(doc, options.groups ?? API_DOCS_GROUPS)
  const title = options.title ?? titleOf(doc, 'API')
  const base = model.servers[0]?.url ?? ''
  const tryIt = options.tryIt !== false
  const ctx: OperationContext = {
    model,
    kinds: options.codeSamples ?? API_DOCS_CODE_SAMPLES,
    base,
    tryIt,
    clientName: options.client,
  }
  const mode = options.theme?.mode
  const fixed = mode === 'light' || mode === 'dark' ? mode : undefined
  const log = changelog(model)
  const summary = model.info.summary ?? model.info.description ?? `${title} reference`
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="${fixed ?? 'light dark'}">
${fixed ? '' : `<script>${SCHEME_SCRIPT}</script>`}
<meta name="description" content="${esc(typeof summary === 'string' ? summary.split('\n')[0] : title)}">
<title>${esc(title)}</title>
${options.favicon ? `<link rel="icon" href="${esc(options.favicon)}">` : ''}
${options.theme?.stylesheet ? `<link rel="stylesheet" href="${esc(options.theme.stylesheet)}">` : ''}
<style>${styleText(stylesheet({ accent: options.theme?.accent, css: options.theme?.css }))}</style>
</head>
<body data-base="${esc(base)}">
<a class="fq-skip" href="#fq-main">Skip to the reference</a>
${topBar(model, title, options.logo, options.services ?? [], !fixed, tryIt)}
<div class="fq">
${sidebar(model, log !== '')}
<main id="fq-main" tabindex="-1">
${mainContent(ctx, title, log)}
</main>
</div>
${tryIt ? authDialog(model) : ''}
<script>${PAGE_SCRIPT}</script>
</body>
</html>
`
}

/** One document of a set: its name (the page's path segment), its title in the switcher, and the document. */
export interface ApiDocsDocument {
  name: string
  title?: string
  doc: Json
  /** The `clients` entry it is, for its typed client sample. */
  client?: string
}

/**
 * Pages for several documents (services, or other services' `clients`), each with the service switcher: the first at
 * `path`, the others at `path/<name>`. `staticFile`: the hrefs are those of a static export instead, the first page
 * in that file and each other in `<name>/index.html` beside it.
 */
export function renderApiDocsSet(
  documents: readonly ApiDocsDocument[],
  options: ApiDocsOptions & { path: string; trailingSlash?: TrailingSlash | undefined },
  staticFile?: string,
): { path: string; html: string }[] {
  const { path, trailingSlash, ...rest } = options
  const root = path.replace(/\/+$/, '') || '/'
  const at = (i: number): string =>
    i === 0 ? root : `${root === '/' ? '' : root}/${documents[i]?.name ?? ''}`
  // `app.trailingSlash: 'always'` answers the pages with the slash: a link without it would be a 308 first.
  const linked = (p: string): string => (trailingSlash === 'always' && p !== '/' ? `${p}/` : p)
  return documents.map((d, i) => {
    const href = (j: number): string => {
      if (staticFile === undefined) return linked(at(j))
      const up = i === 0 ? '' : '../'
      return j === 0 ? `${up}${staticFile}` : `${up}${documents[j]?.name ?? ''}/`
    }
    const services = documents.map((o, j) => ({
      title: o.title ?? (j === 0 ? rest.title : undefined) ?? titleOf(o.doc, o.name),
      href: href(j),
      ...(j === i ? { current: true } : {}),
    }))
    const own: ApiDocsOptions = { ...rest, services }
    if (d.client) own.client = d.client
    // The title option names the app's own page; another service's page keeps its document's.
    if (i > 0) delete own.title
    return { path: at(i), html: renderApiDocs(d.doc, own) }
  })
}

/** A document's `info.title`, else `fallback`. */
const titleOf = (doc: Json, fallback: string): string => {
  const title = record(doc.info)?.title
  return typeof title === 'string' ? title : fallback
}
