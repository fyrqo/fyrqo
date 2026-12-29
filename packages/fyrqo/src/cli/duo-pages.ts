/**
 * The document around the pages that a server in Duoryn answers itself (RFC 0046). Fyrqo's own `document()` makes it here,
 * at build time, with marks for what depends on the request, so a page is the same whichever server answers.
 */

import { text } from '#compiler/duoryn'
import type { HeadData, RouteDef } from '#router'
import type { App } from '#server'
import { clientNavigation, document, resolveHead } from '#server/document'

/** What stands in a document where the page puts something of its own. No text of an app has these characters. */
const MARK = '\uf8ff'
const marked = (name: string): string => `${MARK}${name}${MARK}`

/** A piece of a document: text that is always there, or what the page gives. */
export type Piece =
  | { readonly is: 'text'; readonly text: string }
  | { readonly is: 'title' | 'description' | 'body' }
  /** What the `head` of the part at `from` lists: 0 is the outermost layout, and the last one the page. */
  | { readonly is: 'meta' | 'links'; readonly from: number }

/** The document of a page. */
export interface Frame {
  readonly pieces: readonly Piece[]
  /** For each part of the page, what its `head` says of a field, or `undefined` where only the request tells it. */
  readonly heads: readonly (HeadData | undefined)[]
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
  const own = app.manifest.routeCss?.[route.id]
  const html = document(app, all, marked('body'), [], null, undefined, pattern, undefined, own)
  return { pieces: piecesOf(html), heads, outlet: clientNavigation(app.options ?? {}) !== null }
}

const PLACES = new RegExp(
  `<(?:meta|link) ${MARK}(meta|links)(\\d+)${MARK}="">|<meta name="description" content="${MARK}(description)${MARK}">|${MARK}(title|body)${MARK}`,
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
    const [, list, from, description, name] = found
    if (list === 'meta' || list === 'links') out.push({ is: list, from: Number(from) })
    else if (description) out.push({ is: 'description' })
    else out.push({ is: name === 'title' ? 'title' : 'body' })
  }
  add(html.length)
  return out
}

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
  { cache, uses, limit }: { cache: string; uses: string; limit: string },
): string {
  const consts: string[] = []
  const last = parts.length - 1
  const inner = frame.outlet ? '"<fyrqo-outlet>" + p@.html + "</fyrqo-outlet>"' : 'p@.html'
  const lines = parts.map((_, n) => {
    const i = last - n
    const given =
      i === last ? '' : `, ${i + 1 === last ? inner.replace('@', String(last)) : `p${i + 1}.html`}`
    return `let p${i} = ${parts[i]}(asked${given})?`
  })
  const description = frame.pieces.some(({ is }) => is === 'description')
  if (description) lines.push(`let about = ${lastOf(frame, 'description')}`)
  const pieces = frame.pieces.map((piece) => {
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
        return last === 0 ? inner.replace('@', '0') : 'p0.html'
      default:
        return `p${piece.from}.${piece.is}`
    }
  })
  const given = parts.map((_, i) => `p${i}.given`).join(', ')
  const [first = '""', ...more] = pieces
  return `${consts.join('\n')}
private fn ${name}(asked: Asked, _request: Request) -> Result<Answer> uses ${uses} {
    ${[...(limit ? [limit] : []), ...lines].join('\n    ')}
    var html = ${first}
${more
  .map(
    (piece) => `    html += ${piece}
`,
  )
  .join('')}    return Ok(pageAnswer(html, [${given}], ${text(cache)}))
}`
}
