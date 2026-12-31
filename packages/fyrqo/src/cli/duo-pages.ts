/**
 * The document around the pages that a server in Duoryn answers itself (RFC 0046). Fyrqo's own `document()` makes it here,
 * at build time, with marks for what depends on the request, so a page is the same whichever server answers.
 */

import {
  type Endpoint,
  type EndpointInput,
  LANGUAGES,
  listText,
  PREFERENCES,
  tableOf,
  text,
} from '#compiler/duoryn'
import { ISLAND_PRELOAD, ISLAND_SHARED_PRELOAD_BYTES, LANG, TRAILING_SLASH } from '#config/defaults'
import type { TrailingSlash } from '#config/paths'
import type { HeadData, RouteDef } from '#router'
import { type App, escapeHtml, type IslandUse, renderToString } from '#server'
import {
  clientNavigation,
  document,
  pageElements,
  resolveHead,
  resourceLink,
} from '#server/document'
import { htmlLang, translateHead } from '#server/i18n'
import type { PreferencesOptions } from '#spec'
import { givenTo, STATE, takenBy } from './duo-hooks.ts'

/** What stands in a document where the page puts something of its own. No text of an app has these characters. */
const MARK = '\uf8ff'
const marked = (name: string): string => `${MARK}${name}${MARK}`

/** A piece of a document: text that is always there, for each language when that makes a difference, or what the page gives. */
export type Piece =
  | { readonly is: 'text'; readonly text: string | readonly string[] }
  | { readonly is: 'title' | 'description' | 'body' }
  /** The links to the scripts of the islands that start with the page. */
  | { readonly is: 'preload' }
  /** The links to the page in the other languages. */
  | { readonly is: 'languages' }
  /** The attributes of `<html>` with what the reader has chosen. */
  | { readonly is: 'preferences' }
  /** The link to the one of two addresses that counts. */
  | { readonly is: 'canonical' }
  /** What the `head` of the part at `from` lists: 0 is the outermost layout, and the last one the page. */
  | { readonly is: 'meta' | 'links'; readonly from: number }

/** The document of a page. */
export interface Frame {
  readonly pieces: readonly Piece[]
  /** The same for a page with islands. */
  readonly live: readonly Piece[]
  /** For each part of the page, what its `head` says of a field, or `undefined` where only the request tells it. */
  readonly heads: readonly (HeadData | undefined)[]
  /** The same in each language of an app that has some, else once. */
  readonly said: readonly (readonly (HeadData | undefined)[])[]
  /** The island behind the page that loads its custom elements, in each language: the same HTML for everybody, or "". */
  readonly elements: readonly string[]
  /** Client navigation puts the page in an element of its own. */
  readonly outlet: boolean
  readonly slashes: TrailingSlash
  /** `app.site`. */
  readonly site: string | undefined
}

type Heads = readonly (HeadData | undefined)[]

/** What the `head` of a part says in a language. */
function translated({ options }: App, head: HeadData | undefined, language: string | undefined) {
  const { i18n } = options ?? {}
  if (!i18n || !head || language === undefined) return head
  const say = (text: string): string => translateHead(i18n, language, text)
  const { title, description, meta } = head
  return {
    ...head,
    ...(title === undefined ? {} : { title: say(title) }),
    ...(description === undefined ? {} : { description: say(description) }),
    ...(meta
      ? { meta: meta.map((m) => (m.content === undefined ? m : { ...m, content: say(m.content) })) }
      : {}),
  }
}

/** What stands in the head of the document, with marks where a part of the page works it out. */
function headOf(heads: Heads): HeadData {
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
  return all
}

/** The document of `route`, whose layouts and page are its parts. `failure`: of an error, for which no address counts and whose elements are those of no route. */
export function frameOf(app: App, route: RouteDef, failure = false): Frame | undefined {
  const { page, layouts, pattern } = route
  if (!page) return undefined
  const heads = [...layouts, page].map(({ head }): HeadData | undefined => {
    if (typeof head === 'function') return undefined
    const own: HeadData = {}
    resolveHead({ head }, Object.create(null), undefined, own)
    return own
  })
  const {
    i18n,
    preferences,
    lang = LANG,
    trailingSlash: slashes = TRAILING_SLASH,
    site,
  } = app.options ?? {}
  // `app.site`, or `/about/` serves the page too (`server/pages.ts`). With languages, the links to all of them say it.
  const named = !failure && (site || slashes === 'ignore') && !i18n && canonical(heads) !== 'true'
  const chosen = preferences?.declared?.length ? marked('preferences') : ''
  const languages = i18n ? i18n.locales.map(({ code }) => code) : [undefined]
  const said = languages.map((language) => heads.map((head) => translated(app, head, language)))
  const own = app.manifest.routeCss?.[pattern]
  const piecesWith = (islands: IslandUse[]): Piece[] =>
    together(
      languages.map((language, i) => {
        const more =
          i18n && language !== undefined
            ? {
                html: ` ${htmlLang(i18n, language)}${chosen}`,
                scripts: '',
                seo: failure ? '' : marked('languages'),
              }
            : chosen
              ? { html: ` lang="${escapeHtml(lang)}"${chosen}`, scripts: '', seo: '' }
              : undefined
        const head = headOf(said[i] ?? [])
        if (named) head.links = [...(head.links ?? []), { [marked('canonical')]: '' }]
        const html = document(
          app,
          head,
          marked('body'),
          islands,
          null,
          more,
          pattern,
          undefined,
          own,
        )
        return piecesOf(html)
      }),
    )
  const pieces = piecesWith([])
  const live = piecesWith([{ id: '', url: marked('preload'), strategy: 'load' }])
  const outlet = clientNavigation(app.options ?? {}) !== null
  const elements = languages.map((language) => elementsOf(app, failure ? null : pattern, language))
  return {
    pieces,
    live,
    heads,
    said,
    elements: elements.some(Boolean) ? elements : [],
    outlet,
    slashes,
    site,
  }
}

/** The documents of all languages as one: they differ in their texts alone. */
function together(all: readonly (readonly Piece[])[]): Piece[] {
  const [first = []] = all
  return first.flatMap((piece, i): Piece[] => {
    if (piece.is !== 'text') return [piece]
    const texts = all.flatMap((pieces) => {
      const one = pieces[i]
      return one?.is === 'text' ? [one.text].flat() : []
    })
    return texts.every((text) => text === texts[0]) ? [piece] : apartWhere(texts)
  })
}

/** Texts that differ here and there as pieces, so that what is the same in all languages is there once. */
function apartWhere(texts: readonly string[]): Piece[] {
  const all = texts.map((text) => text.split(/(?=<)/))
  if (all.some(({ length }) => length !== all[0]?.length)) return [{ is: 'text', text: texts }]
  const runs: { same: boolean; texts: string[] }[] = []
  for (const [i, tag] of (all[0] ?? []).entries()) {
    const tags = all.map((of) => of[i] ?? '')
    const same = tags.every((one) => one === tag)
    const last = runs.at(-1)
    if (last?.same === same) last.texts = last.texts.map((text, at) => text + (tags[at] ?? ''))
    else runs.push({ same, texts: tags })
  }
  return runs.map(({ same, texts: of }) => ({ is: 'text', text: same ? (of[0] ?? '') : of }))
}

function elementsOf(
  { manifest }: App,
  pattern: string | null,
  language: string | undefined,
): string {
  const elements = pageElements(manifest, pattern)
  const resolveIsland = (name: string) => manifest.islands[name]
  const resolveCatalog = (id: string) =>
    language === undefined ? undefined : manifest.i18n?.[id]?.[language]
  return elements
    ? renderToString(elements, { resolveIsland, resolveCatalog, islands: [], dev: false })
    : ''
}

const PLACES = new RegExp(
  `<(?:meta|link) ${MARK}(meta|links)(\\d+)${MARK}="">|<link ${MARK}(canonical)${MARK}="">|<meta name="description" content="${MARK}(description)${MARK}">|<link rel="modulepreload" href="${MARK}(preload)${MARK}">|${MARK}(title|body|languages|preferences)${MARK}`,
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
    const [, list, from, address, description, preload, name] = found
    if (list === 'meta' || list === 'links') out.push({ is: list, from: Number(from) })
    else if (address) out.push({ is: 'canonical' })
    else if (description) out.push({ is: 'description' })
    else if (preload) out.push({ is: 'preload' })
    else if (name === 'title' || name === 'languages' || name === 'preferences')
      out.push({ is: name })
    else out.push({ is: 'body' })
  }
  add(html.length)
  return out
}

/** The constant with the app's reader preferences, for `server.duo`. */
export function preferencesCode({ cookie, declared = [] }: PreferencesOptions): string {
  const all = declared.map(
    ({ name, attribute, values, default: usual }) =>
      `Preference { name: ${text(name)}, attribute: ${text(attribute)}, values: ${listText(values)}, default: ${text(usual)} }`,
  )
  return `private const ${PREFERENCES}: Preferences = Preferences { cookie: ${text(cookie)}, all: [${all.join(', ')}] }`
}

/** The scripts of the app's islands, for `islands.duo`. */
export function islandScripts({
  manifest,
  options = {},
}: Pick<App, 'manifest' | 'options'>): string {
  const { router, integrity, sharedImports = {}, islands, i18n = {} } = manifest
  const own = options.islands ?? {}
  const nav = clientNavigation(options) !== null && router ? router : ''
  const shared = Object.entries(sharedImports)
  const files = [
    ...new Set([
      ...Object.values(islands),
      ...Object.values(i18n).flatMap((chunks) => Object.values(chunks)),
      ...shared.flatMap(([, of]) => Object.keys(of)),
    ]),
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
function lastOf({ heads, said }: Frame, field: 'title' | 'description'): string {
  let code = '""'
  for (const [i, head] of heads.entries())
    if (!head) code = `(match p${i}.${field} { Some(said) { said } None { ${code} } })`
    else if (head[field] !== undefined)
      code = inLanguage(said.map((all) => text(all[i]?.[field] ?? '')))
  return code
}

/** The one of `all` in the language of the request, where they differ. */
const inLanguage = (all: readonly string[]): string =>
  all.every((one) => one === all[0]) ? (all[0] ?? '""') : `[${all.join(', ')}][asked.lang]`

/** The texts around the pages, as constants: pages have most of them in common. */
export class PageTexts {
  private readonly names = new Map<string, string>()

  /** The name of the constant with this value. */
  name(type: string, value: string): string {
    const code = `: ${type} = ${value}`
    const name = this.names.get(code) ?? `PAGE_${this.names.size}`
    this.names.set(code, name)
    return name
  }

  code(): string[] {
    return [...this.names].map(([code, name]) => `private const ${name}${code}`)
  }
}

/** Whether a page may have an `<Image>` that leads. */
export const hasImages = (code: string): boolean => code.includes('"<fyrqo-image>')

/** Whether a part of the page has a link of its own to say which address counts. */
const canonical = (heads: Heads): string =>
  heads.some((head) => head?.links?.some(({ rel }) => rel === 'canonical'))
    ? 'true'
    : heads
        .flatMap((head, i) => (head ? [] : [`p${i}.links.contains(" rel=\\"canonical\\"")`]))
        .join(' || ') || 'false'

/** The function `name` of a page. `parts`: the functions of its layouts, the outermost first, and of the page. */
export function pageCode(
  name: string,
  parts: readonly string[],
  frame: Frame,
  {
    cache,
    uses,
    limit,
    search,
    islands,
    hooks,
    texts,
    images,
    filled,
    after,
  }: {
    cache: string
    uses: string
    limit: string
    /** `searchCode` of a page with a `search`. */
    search: { lines: readonly string[]; given?: string } | undefined
    islands?: Endpoint['islands']
    /** The app has an `<Image>`, and the first one that may leads the page. The page is drawn before its layouts. */
    images: boolean
    /** The last one of `parts` stands inside of the page. */
    filled: boolean
    hooks: boolean
    texts: PageTexts
    /** Of the page behind an action: what takes the data of that, where the page names it. */
    after?: {
      readonly form: Pick<EndpointInput, 'taker' | 'type' | 'named'> | undefined
      /** It takes the JSON of it too. */
      readonly whole: boolean
    }
  },
): string {
  const last = parts.length - 1
  const own = filled ? last - 1 : last
  const page = `p${own}.html`
  const inner = frame.outlet ? `"<fyrqo-outlet>" + ${page} + "</fyrqo-outlet>"` : page
  const lines = parts.map((_, n) => {
    const i = last - n
    const taken =
      i === own
        ? `${search?.given ? `, ${search.given}` : ''}${after?.form ? ', form' : ''}${after?.whole ? ', outcome.reason.slice(1)' : ''}`
        : ''
    const given = i === last ? taken : `${taken}, ${i + 1 === own ? inner : `p${i + 1}.html`}`
    const drawn = `${parts[i]}(${givenTo(hooks)}${given})?`
    if (!images) return `let p${i} = ${drawn}`
    const first = i === last ? 'true' : `led${i + 1}.first`
    return `var p${i} = ${drawn}\n    let led${i} = firstImage(p${i}.html, ${first})\n    p${i}.html = led${i}.html`
  })
  const description = frame.pieces.some(({ is }) => is === 'description')
  if (description) lines.push(`let about = ${lastOf(frame, 'description')}`)
  const { elements } = frame
  const whole = own === 0 ? inner : 'p0.html'
  const hasElements = elements.length > 0
  /** The name of a constant with a text, or with one for each language, as the page reads it. */
  const kept = (all: string | readonly string[]): string => {
    const one = typeof all === 'string' || all.every((other) => other === all[0])
    const value = typeof all === 'string' ? text(all) : one ? text(all[0] ?? '') : tableOf(all)
    const at = texts.name(one ? 'Text' : 'List<Text>', value)
    return one ? at : `${at}[asked.lang]`
  }
  const body = hasElements ? `${whole} + ${kept(elements)}` : whole
  if (islands || hasElements) lines.push(`let body = ${body}`)
  const codeOf = (piece: Piece): string => {
    switch (piece.is) {
      case 'text':
        return kept(piece.text)
      case 'languages':
        return `languageLinks(${LANGUAGES}, withoutLanguage(${LANGUAGES}, asked.path), asked.lang, askedSearch(), asked.site, askedProtocol(asked), ${canonical(frame.heads)}, ${frame.slashes === 'always'})`
      case 'canonical':
        return `canonicalLink(${frame.site ? text(frame.site) : 'asked.site'}, ${frame.slashes === 'always' ? 'slashHref(asked.path)' : 'asked.path'}, ${canonical(frame.heads)})`
      case 'preferences':
        return `preferenceAttributes(${PREFERENCES})`
      case 'title':
        return `escapeHtml(${lastOf(frame, 'title')})`
      case 'description':
        return '(if about == "" { "" } else { "<meta name=\\"description\\" content=\\"" + escapeHtml(about) + "\\">" })'
      case 'body':
        return islands || hasElements ? 'body' : body
      case 'preload':
        return islands === 'load' || hasElements ? `preloads(${ISLAND_SCRIPTS}, body)` : '""'
      default:
        return `p${piece.from}.${piece.is}`
    }
  }
  const added = (pieces: readonly Piece[], indent: string): string =>
    pieces.map((piece) => `${indent}html += ${codeOf(piece)}\n`).join('')
  const written = hasElements
    ? added(frame.live, '    ')
    : islands
      ? `    if hasIsland(body) {\n${added(frame.live, '        ')}    } else {\n${added(frame.pieces, '        ')}    }\n`
      : added(frame.pieces, '    ')
  // What the hooks gave is put on all that an action answers (`callsOf`).
  const first = after ? ['outcome.given'] : hooks ? [`${STATE}.given`] : []
  const given = [...first, ...parts.map((_, i) => `p${i}.given`)]
  const asForm = after?.form
    ? [
        `let form: ${after.form.named(after.form.type)} = if outcome.reason.len == 1 { None } else { Some(${after.form.taker}(readJson(outcome.reason.slice(1).asBytes())?)?) }`,
      ]
    : []
  return `private fn ${name}(${takenBy(hooks, '_request')}${after ? ', outcome: Thrown' : ''}) -> Result<Answer> uses ${uses} {
    ${[...(limit ? [limit] : []), ...(search?.lines ?? []), ...asForm, ...lines].join('\n    ')}
    var html = ""
${written}    return Ok(pageAnswer(html, [${given.join(', ')}], ${text(cache)}))
}`
}
