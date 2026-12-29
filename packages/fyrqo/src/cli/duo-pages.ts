/**
 * The document around the pages that a server in Duoryn answers itself (RFC 0046). Fyrqo's own `document()` makes it here,
 * at build time, with marks for what depends on the request, so a page is the same whichever server answers.
 */

import { type Endpoint, text } from '#compiler/duoryn'
import { ISLAND_PRELOAD, ISLAND_SHARED_PRELOAD_BYTES } from '#config/defaults'
import type { HeadData, RouteDef } from '#router'
import { type App, type IslandUse, renderToString } from '#server'
import {
  clientNavigation,
  document,
  pageElements,
  resolveHead,
  resourceLink,
} from '#server/document'
import { givenTo, STATE, takenBy } from './duo-hooks.ts'

/** What stands in a document where the page puts something of its own. No text of an app has these characters. */
const MARK = '\uf8ff'
const marked = (name: string): string => `${MARK}${name}${MARK}`

/** A piece of a document: text that is always there, or what the page gives. */
export type Piece =
  | { readonly is: 'text'; readonly text: string }
  | { readonly is: 'title' | 'description' | 'body' }
  /** The links to the scripts of the islands that start with the page. */
  | { readonly is: 'preload' }
  /** What the `head` of the part at `from` lists: 0 is the outermost layout, and the last one the page. */
  | { readonly is: 'meta' | 'links'; readonly from: number }

/** The document of a page. */
export interface Frame {
  readonly pieces: readonly Piece[]
  /** The same for a page with islands. */
  readonly live: readonly Piece[]
  /** For each part of the page, what its `head` says of a field, or `undefined` where only the request tells it. */
  readonly heads: readonly (HeadData | undefined)[]
  /** The island behind the page that loads its custom elements: the same HTML for everybody, or "". */
  readonly elements: string
  /** Client navigation puts the page in an element of its own. */
  readonly outlet: boolean
}

/** The document of `route`, whose layouts and page are its parts. */
export function frameOf(app: App, route: RouteDef): Frame | undefined {
  const { page, layouts, pattern } = route
  if (!page) return undefined
  const parts = [...layouts, page]
  const heads = parts.map(({ head }): HeadData | undefined => {
    if (typeof head === 'function') return undefined
    const own: HeadData = {}
    resolveHead({ head }, Object.create(null), undefined, own)
    return own
  })
  const all: HeadData = {}
  for (const [i, head] of heads.entries()) {
    const list = (is: string) => [{ [marked(`${is}${i}`)]: '' }]
    all.meta = [...(all.meta ?? []), ...(head ? (head.meta ?? []) : list('meta'))]
    all.links = [...(all.links ?? []), ...(head ? (head.links ?? []) : list('links'))]
  }
  for (const field of ['title', 'description'] as const) {
    const said = [...heads].reverse().find((head) => !head || head[field] !== undefined)
    // The last part of the page that has one counts, so only a function there leaves it to the request.
    if (said?.[field] !== undefined) all[field] = said[field]
    else if (heads.includes(undefined)) all[field] = marked(field)
  }
  const own = app.manifest.routeCss?.[pattern]
  const piecesWith = (islands: IslandUse[]): Piece[] =>
    piecesOf(document(app, all, marked('body'), islands, null, undefined, pattern, undefined, own))
  const pieces = piecesWith([])
  const live = piecesWith([{ id: '', url: marked('preload'), strategy: 'load' }])
  const outlet = clientNavigation(app.options ?? {}) !== null
  return { pieces, live, heads, elements: elementsOf(app, pattern), outlet }
}

function elementsOf({ manifest }: App, pattern: string): string {
  const elements = pageElements(manifest, pattern)
  const resolveIsland = (name: string) => manifest.islands[name]
  return elements ? renderToString(elements, { resolveIsland, islands: [], dev: false }) : ''
}

const PLACES = new RegExp(
  `<(?:meta|link) ${MARK}(meta|links)(\\d+)${MARK}="">|<meta name="description" content="${MARK}(description)${MARK}">|<link rel="modulepreload" href="${MARK}(preload)${MARK}">|${MARK}(title|body)${MARK}`,
  'g',
)

function piecesOf(html: string): Piece[] {
  const out: Piece[] = []
  let at = 0
  const add = (end: number): void => {
    if (end > at) out.push({ is: 'text', text: html.slice(at, end) })
  }
  for (const found of html.matchAll(PLACES)) {
    add(found.index)
    at = found.index + found[0].length
    const [, list, from, description, preload, name] = found
    if (list === 'meta' || list === 'links') out.push({ is: list, from: Number(from) })
    else if (description) out.push({ is: 'description' })
    else if (preload) out.push({ is: 'preload' })
    else out.push({ is: name === 'title' ? 'title' : 'body' })
  }
  add(html.length)
  return out
}

/** The scripts of the app's islands, for `islands.duo`. */
export function islandScripts({
  manifest,
  options = {},
}: Pick<App, 'manifest' | 'options'>): string {
  const { router, integrity, sharedImports = {}, islands } = manifest
  const own = options.islands ?? {}
  const nav = clientNavigation(options) !== null && router ? router : ''
  const shared = Object.entries(sharedImports)
  const files = [
    ...new Set([...Object.values(islands), ...shared.flatMap(([, of]) => Object.keys(of))]),
  ]
  const list = (all: readonly string[], none: string): string =>
    all.length ? `[${all.join(', ')}]` : `emptyList<${none}>()`
  const texts = (all: readonly string[]): string => list(all.map(text), 'Text')
  const most =
    (own.preload ?? ISLAND_PRELOAD) ? (own.sharedPreloadBytes ?? ISLAND_SHARED_PRELOAD_BYTES) : 0
  const links = files.map((file) => resourceLink('modulepreload', file, integrity))
  return `private const ${ISLAND_SCRIPTS}: IslandScripts = islandScripts(${[
    text(nav),
    String(most),
    texts(files),
    texts(links),
    texts(shared.map(([owner]) => owner)),
    list(
      shared.map(([, of]) => texts(Object.keys(of))),
      'List<Text>',
    ),
    list(
      shared.map(([, of]) => list(Object.values(of).map(String), 'Int')),
      'List<Int>',
    ),
  ].join(', ')})`
}

/** The constant with `islandScripts`. */
export const ISLAND_SCRIPTS = 'ISLAND_SCRIPTS'

/** What the head of the document says of `field`: the last part that has one counts. */
function lastOf({ heads }: Frame, field: 'title' | 'description'): string {
  let code = '""'
  for (const [i, head] of heads.entries())
    if (!head) code = `(match p${i}.${field} { Some(said) { said } None { ${code} } })`
    else if (head[field] !== undefined) code = text(head[field])
  return code
}

/** The function `name` of a page. `parts`: the functions of its layouts, the outermost first, and of the page. */
export function pageCode(
  name: string,
  parts: readonly string[],
  frame: Frame,
  {
    cache,
    uses,
    limit,
    islands,
    hooks,
  }: {
    cache: string
    uses: string
    limit: string
    islands?: Endpoint['islands']
    hooks: boolean
  },
): string {
  const consts: string[] = []
  const last = parts.length - 1
  const page = `p${last}.html`
  const inner = frame.outlet ? `"<fyrqo-outlet>" + ${page} + "</fyrqo-outlet>"` : page
  const lines = parts.map((_, n) => {
    const i = last - n
    const given = i === last ? '' : `, ${i + 1 === last ? inner : `p${i + 1}.html`}`
    return `let p${i} = ${parts[i]}(${givenTo(hooks)}${given})?`
  })
  const description = frame.pieces.some(({ is }) => is === 'description')
  if (description) lines.push(`let about = ${lastOf(frame, 'description')}`)
  const { elements } = frame
  const own = last === 0 ? inner : 'p0.html'
  if (elements)
    consts.push(`private const ${name.toUpperCase()}_ELEMENTS: Text = ${text(elements)}`)
  const body = elements ? `${own} + ${name.toUpperCase()}_ELEMENTS` : own
  if (islands || elements) lines.push(`let body = ${body}`)
  const codeOf = (piece: Piece): string => {
    switch (piece.is) {
      case 'text': {
        const at = `${name.toUpperCase()}_${consts.length}`
        consts.push(`private const ${at}: Text = ${text(piece.text)}`)
        return at
      }
      case 'title':
        return `escapeHtml(${lastOf(frame, 'title')})`
      case 'description':
        return '(if about == "" { "" } else { "<meta name=\\"description\\" content=\\"" + escapeHtml(about) + "\\">" })'
      case 'body':
        return islands || elements ? 'body' : body
      case 'preload':
        return islands === 'load' || elements ? `preloads(${ISLAND_SCRIPTS}, body)` : '""'
      default:
        return `p${piece.from}.${piece.is}`
    }
  }
  const added = (pieces: readonly Piece[], indent: string): string =>
    pieces.map((piece) => `${indent}html += ${codeOf(piece)}\n`).join('')
  const written = elements
    ? added(frame.live, '    ')
    : islands
      ? `    if hasIsland(body) {\n${added(frame.live, '        ')}    } else {\n${added(frame.pieces, '        ')}    }\n`
      : added(frame.pieces, '    ')
  const given = [...(hooks ? [`${STATE}.given`] : []), ...parts.map((_, i) => `p${i}.given`)]
  return `${consts.join('\n')}
private fn ${name}(${takenBy(hooks, '_request')}) -> Result<Answer> uses ${uses} {
    ${[...(limit ? [limit] : []), ...lines].join('\n    ')}
    var html = ""
${written}    return Ok(pageAnswer(html, [${given.join(', ')}], ${text(cache)}))
}`
}
