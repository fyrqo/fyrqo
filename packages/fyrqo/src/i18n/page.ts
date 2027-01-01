/**
 * The texts of a finished page. `pageTexts(html)` finds its sentences by the rules the extractor has for source code
 * (RFC 0007), and `fill()` puts others in their places. Nothing else of the page changes, not even a blank.
 */

import { I18N_RTL } from '#config/defaults-i18n'
import { decodeEntities } from '#config/entities'
import { ATTRIBUTES, INLINE, LETTER, META_NAME, NOT_TEXT, SKIPPED } from '#config/language-rules'
import { escapeHtml, escapeMessage, UNESCAPED, unescapeMessage } from '#config/text'

/** A text of a page. A message as in a catalog: `Free for <0>all</0>.`, with `\\<` and `\\{` for those letters. */
export interface PageText {
  text: string
  /** The language it is written in. */
  lang: string
  /** What stands in the elements that stay as they are (`<0/>` of a `<code>`), by their numbers; none for an image. */
  kept: Readonly<Record<number, string>>
}
/** The texts of a page, and the page with other ones. */
export interface PageTexts {
  /** In the order of the page. */
  texts: PageText[]
  /** Nothing, or a text whose tags are not those of the original, leaves the original. */
  fill(texts: readonly (string | null | undefined)[]): string
}

/** A part of a page in one language: the page, or an element with `lang`. */
interface Region {
  /** Nothing where the texts stay as they are. */
  lang: string | undefined
  end: number
  /** Its texts, by their places in `texts`. */
  texts: number[]
}

/** An attribute with a text, or one that changes with the texts of its element (`of`). */
interface Spot {
  index: number
  from: number
  to: number
  of?: (isFilled: (text: number) => boolean) => string | undefined
}
/** A part of a sentence: a text, or the tag of an element with the attributes in it. */
interface Piece {
  kind: 'text' | 'open' | 'close' | 'whole'
  from: number
  to: number
  spots: Spot[]
}
interface Sentence extends Spot {
  pieces: Piece[]
}

/** Elements without an end tag. */
const VOID = /^(?:area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/
/** What is in them is no HTML: only their own end tag ends them. */
const RAW = /^(?:script|style|textarea|title|xmp|iframe|noembed|noframes)$/
/** They hold nothing to read, beside those of the extractor. An island has its texts from the catalogs. */
const CLOSED = /^(?:svg|object|canvas|audio|video|fyrqo-island)$/

const TAG =
  /<(?:!--[\s\S]*?(?:-->|$)|[!?][^>]*>|(\/?)([a-zA-Z][^\s/>]*)((?:[^>"']|"[^"]*"|'[^']*')*)>)/g
const ATTRIBUTE = /([^\s=/"'>]+)(?:(\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g
/** The numbered tags of a message. */
export const MARK = new RegExp(`${UNESCAPED}<(/?)(\\d+)(/?)>`, 'g')

/** Whether somebody reads it: it has a letter and is no address. */
const isRead = (text: string): boolean => LETTER.test(text) && !NOT_TEXT.test(text)
const tidy = (html: string): string => decodeEntities(html).replace(/\s+/g, ' ')
/** Where the element that began before `at` ends, and its end tag. */
function endOf(html: string, name: string, at: number): { from: number; to: number } {
  const raw = RAW.test(name)
  const tag = new RegExp(
    `<(/?)${name.replace(/[^\w-]/g, '')}(?=[\\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>`,
    'gi',
  )
  tag.lastIndex = at
  let depth = 1
  for (let m = tag.exec(html); m; m = tag.exec(html)) {
    if (m[1]) depth--
    else if (!raw && !m[0].endsWith('/>')) depth++
    if (!depth) return { from: m.index, to: tag.lastIndex }
  }
  return { from: html.length, to: html.length }
}

interface Attribute {
  name: string
  value: string
  from: number
  to: number
}
function attributesOf(text: string, at: number): Attribute[] {
  const found: Attribute[] = []
  for (const m of text.matchAll(ATTRIBUTE)) {
    const value = m[3] ?? m[4] ?? m[5] ?? ''
    const name = m[1] ?? ''
    const quote = m[3] !== undefined || m[4] !== undefined ? 1 : 0
    const from = at + m.index + name.length + (m[2] ?? '').length + quote
    found.push({ name: name.toLowerCase(), value, from, to: from + value.length })
  }
  return found
}

const directionOf = (lang: string): string =>
  I18N_RTL.includes(lang) || I18N_RTL.includes(lang.split('-')[0] ?? '') ? 'rtl' : 'ltr'
const attribute = (own: readonly Attribute[], name: string): string | undefined =>
  own.find((a) => a.name === name)?.value
/** `pt` and `pt-BR` are one language here: nobody translates between them by machine. */
const isSame = (a: string, b: string): boolean =>
  a.split('-')[0]?.toLowerCase() === b.split('-')[0]?.toLowerCase()

function readAttributes(own: readonly Attribute[], name: string): Attribute[] {
  if (name !== 'meta') return own.filter((a) => ATTRIBUTES.has(a.name))
  const called = own.find((a) => a.name === 'name' || a.name === 'property')?.value ?? ''
  const isText =
    META_NAME.test(called) &&
    !/:(?:url|image|video|audio|type|card|site|locale|creator|determiner|player)(?::(?!alt$)|$)/.test(
      called,
    )
  return isText ? own.filter((a) => a.name === 'content') : []
}

const isBlank = (piece: Piece, html: string): boolean =>
  piece.kind === 'whole' || (piece.kind === 'text' && !html.slice(piece.from, piece.to).trim())

/** The piece at which the element that `pieces[at]` opens is closed, or -1. */
function closing(pieces: readonly Piece[], at: number): number {
  let depth = 0
  for (let i = at; i < pieces.length; i++) {
    const kind = pieces[i]?.kind
    if (kind === 'open') depth++
    if (kind === 'close' && !--depth) return i
  }
  return -1
}

/**
 * The sentences in a run of text and the elements in it. Blanks and tags around a sentence are no part of it, and
 * elements side by side with no words between them (links of a menu) are each their own.
 */
function sentencesOf(run: readonly Piece[], html: string): Piece[][] {
  const pieces = [...run]
  for (;;) {
    const [first, last] = [pieces[0], pieces.at(-1)]
    if (!first || !last) return []
    if (isBlank(first, html) || first.kind === 'close') pieces.shift()
    else if (isBlank(last, html) || last.kind === 'open') pieces.pop()
    else if (first.kind === 'open' && closing(pieces, 0) === pieces.length - 1) {
      pieces.shift()
      pieces.pop()
    } else break
  }
  const parts: Piece[][] = []
  let words = false
  let whole = true
  for (let i = 0; i < pieces.length; i++) {
    const piece = pieces[i]
    if (!piece) break
    const end = piece.kind === 'open' ? closing(pieces, i) : i
    if (end < 0 || piece.kind === 'close') whole = false
    if (piece.kind === 'text') words ||= LETTER.test(tidy(html.slice(piece.from, piece.to)))
    parts.push(pieces.slice(i, Math.max(end, i) + 1))
    i = Math.max(end, i)
  }
  if (words && whole) return [pieces]
  // Tags that cross each other: each text is for itself.
  if (!whole) return pieces.filter((p) => p.kind === 'text').map((p) => [p])
  // What is left of a part without an element in it has no letter.
  return parts.flatMap((part) => (part.length > 1 ? sentencesOf(part, html) : []))
}

/** The sentence as a translator gets it, with numbered tags. */
function numbered(pieces: readonly Piece[], html: string): string {
  const open: number[] = []
  let next = 0
  return pieces
    .map((p) => {
      if (p.kind === 'text') return escapeMessage(tidy(html.slice(p.from, p.to)))
      if (p.kind === 'close') return `</${open.pop()}>`
      const number = next++
      if (p.kind === 'whole') return `<${number}/>`
      open.push(number)
      return `<${number}>`
    })
    .join('')
}

const EMPTY = /<(\d+)>\s*<\/\1>/

/** The tags in a text, in the order of their numbers, or nothing when they do not fit into each other. */
function tagsOf(text: string): string | undefined {
  const open: string[] = []
  const all: string[] = []
  for (const [tag, end, number = '', empty] of text.matchAll(MARK)) {
    if (end && open.pop() !== number) return undefined
    if (!end && !empty) open.push(number)
    all.push(tag)
  }
  return open.length ? undefined : all.sort().join('')
}
/** Whether a translation has the tags of its original, each of them once, whatever their order. */
export const hasSameTags = (original: string, translation: string): boolean =>
  tagsOf(original) === tagsOf(translation) &&
  // A link without words is none.
  (!EMPTY.test(translation) || EMPTY.test(original))

/** Reads a page once, from its start to its end. */
class Reader {
  readonly texts: PageText[] = []
  readonly sentences: Sentence[] = []
  readonly spots: Spot[] = []
  /** The regions that are open here, the innermost last. */
  private readonly regions: Region[]
  /** The regions of streamed parts (`<fyrqo-suspense id>`): what belongs there comes at the end of the page. */
  private readonly streamed = new Map<string, Region>()
  private run: Piece[] = []

  constructor(
    private readonly html: string,
    private readonly to: string,
    from: string | undefined,
  ) {
    this.regions = [this.region(from, html.length)]
  }

  read(): void {
    const { html, regions } = this
    const tag = new RegExp(TAG)
    let at = 0
    for (let m = tag.exec(html); m; m = tag.exec(html)) {
      const start = m.index
      if (start > at) this.run.push({ kind: 'text', from: at, to: start, spots: [] })
      at = tag.lastIndex
      while (regions.length > 1 && start >= this.here.end) {
        this.flush()
        regions.pop()
      }
      const name = (m[2] ?? '').toLowerCase()
      // Nor does a sentence go across a comment, a mark of an island.
      if (!INLINE.has(name)) this.flush()
      if (m[1]) this.piece('close', name, start, at)
      else if (name) at = this.open(name, m[3] ?? '', start, at)
      tag.lastIndex = at
    }
    if (at < html.length) this.run.push({ kind: 'text', from: at, to: html.length, spots: [] })
    this.flush()
    this.spots.sort((a, b) => a.from - b.from)
  }

  private get here(): Region {
    return this.regions.at(-1) ?? this.region(undefined, 0)
  }
  private region(lang: string | undefined, end: number): Region {
    return { lang: lang && !isSame(lang, this.to) ? lang : undefined, end, texts: [] }
  }
  private piece(kind: Piece['kind'], name: string, from: number, to: number, spots: Spot[] = []) {
    if (INLINE.has(name)) this.run.push({ kind, from, to, spots })
  }
  private add(text: string, kept: PageText['kept'] = {}): number {
    const index = this.texts.push({ text, lang: this.here.lang ?? '', kept }) - 1
    this.here.texts.push(index)
    return index
  }

  /** Reads a start tag, and what is in the element where that is no text of the page. Gives where to go on. */
  private open(name: string, rest: string, start: number, at: number): number {
    const { html } = this
    const own = attributesOf(rest, start + 1 + name.length)
    const alone = VOID.test(name) || rest.endsWith('/')
    const streamed = name === 'template' ? attribute(own, 'data-fq') : undefined
    const lang = name === 'html' ? undefined : attribute(own, 'lang')
    const foreign = !!lang && !isSame(lang, this.here.lang ?? this.to)
    // A word of another language in a sentence is meant to be one.
    const kept =
      attribute(own, 'translate') === 'no' || (foreign && !!this.here.lang && INLINE.has(name))
    if (kept || CLOSED.test(name) || (SKIPPED.has(name) && streamed === undefined)) {
      const end = alone ? at : endOf(html, name, at).to
      this.piece('whole', name, start, end)
      return end
    }
    if (foreign || streamed !== undefined) {
      this.flush()
      const end = alone ? at : endOf(html, name, at).from
      const region = this.streamed.get(`fq${streamed}`) ?? this.region(lang, end)
      this.regions.push({ ...region, end })
      this.language(own, region)
    } else if (name === 'html') this.language(own, this.here)
    if (name === 'fyrqo-suspense') this.streamed.set(attribute(own, 'id') ?? '', this.here)
    const spots = this.here.lang ? this.attributes(own, name) : []
    if (!alone && RAW.test(name)) {
      const end = endOf(html, name, at)
      if (name === 'title') {
        this.run.push({ kind: 'text', from: at, to: end.from, spots: [] })
        this.flush()
      }
      this.piece('whole', name, start, end.to, spots)
      return end.to
    }
    if (!foreign) this.piece(alone ? 'whole' : 'open', name, start, at, spots)
    return at
  }

  private attributes(own: readonly Attribute[], name: string): Spot[] {
    const found: Spot[] = []
    for (const a of readAttributes(own, name)) {
      const text = escapeMessage(tidy(a.value)).trim()
      if (isRead(text)) found.push({ index: this.add(text), from: a.from, to: a.to })
    }
    this.spots.push(...found)
    return found
  }

  /** The `lang` and `dir` of an element say what its texts are: a voice reads them by it. */
  private language(own: readonly Attribute[], { texts, lang }: Region): void {
    if (!lang) return
    const dir = own.find((a) => a.name === 'dir')
    const of = own.find((a) => a.name === 'lang')
    const add = (a: Attribute | undefined, value: (lang: string) => string) => {
      if (a)
        this.spots.push({
          index: -1,
          from: a.from,
          to: a.to,
          of: (isFilled) =>
            texts.length ? value(texts.every(isFilled) ? this.to : lang) : undefined,
        })
    }
    add(of, (shown) => shown)
    add(dir, directionOf)
  }

  private flush(): void {
    const { html } = this
    for (const pieces of this.here.lang ? sentencesOf(this.run, html) : []) {
      const [first, last] = [pieces[0], pieces.at(-1)]
      const text = numbered(pieces, html).trim()
      if (!first || !last || !isRead(text.replace(MARK, '').trim())) continue
      const from =
        first.from + (first.kind === 'text' ? leading(html.slice(first.from, first.to)) : 0)
      const to = last.to - (last.kind === 'text' ? trailing(html.slice(last.from, last.to)) : 0)
      this.sentences.push({ index: this.add(text, keptIn(pieces, html)), from, to, pieces })
    }
    this.run = []
  }
}

/** The words in the elements of a sentence that stay as they are. */
function keptIn(pieces: readonly Piece[], html: string): PageText['kept'] {
  const starts = pieces.filter((p) => p.kind === 'open' || p.kind === 'whole')
  const kept: Record<number, string> = {}
  starts.forEach((p, number) => {
    const words = p.kind === 'whole' ? tidy(html.slice(p.from, p.to).replace(TAG, '')).trim() : ''
    if (words) kept[number] = words
  })
  return kept
}

/**
 * The texts of a finished page that are not in the language `to`: those in an element with another `lang`, and with
 * `from` all the others too, which are in that language. Code, drawings, islands and `translate="no"` are none.
 */
export function pageTexts(html: string, options: { to: string; from?: string }): PageTexts {
  const reader = new Reader(html, options.to, options.from)
  reader.read()
  const { texts, sentences, spots } = reader
  return {
    texts,
    fill: (others) =>
      filled(
        html,
        texts.map((t) => t.text),
        sentences,
        spots,
        others,
      ),
  }
}
const leading = (text: string): number => text.length - text.trimStart().length
const trailing = (text: string): number => text.length - text.trimEnd().length

function filled(
  html: string,
  texts: readonly string[],
  sentences: readonly Sentence[],
  spots: readonly Spot[],
  others: readonly (string | null | undefined)[],
): string {
  const fits = (index: number): string | undefined => {
    const other = others[index]
    return typeof other === 'string' && hasSameTags(texts[index] ?? '', other) ? other : undefined
  }
  /** A part of the page with its attributes in the other language. */
  const part = (from: number, to: number, own: readonly Spot[]): string => {
    let out = ''
    let upTo = from
    for (const spot of own) {
      const text = spot.of ? spot.of((index) => fits(index) !== undefined) : fits(spot.index)
      if (text === undefined) continue
      out += html.slice(upTo, spot.from) + escapeHtml(unescapeMessage(text))
      upTo = spot.to
    }
    return out + html.slice(upTo, to)
  }
  let out = ''
  let upTo = 0
  let next = 0
  /** The spots before `end` that are not written yet. */
  const until = (end: number): Spot[] => {
    const first = next
    while ((spots[next]?.from ?? end) < end) next++
    return spots.slice(first, next)
  }
  for (const sentence of sentences) {
    const text = fits(sentence.index)
    if (text === undefined) continue
    out += part(upTo, sentence.from, until(sentence.from))
    until(sentence.to)
    out += rebuilt(text, sentence.pieces, (p) => part(p.from, p.to, p.spots))
    upTo = sentence.to
  }
  return out + part(upTo, html.length, until(html.length + 1))
}

/** A translated sentence as HTML, with the tags of the page in the places of their numbers. */
function rebuilt(text: string, pieces: readonly Piece[], html: (piece: Piece) => string): string {
  const starts = pieces.filter((p) => p.kind === 'open' || p.kind === 'whole')
  const ends = starts.map((p) =>
    p.kind === 'open' ? pieces[closing(pieces, pieces.indexOf(p))] : undefined,
  )
  let out = ''
  let at = 0
  for (const m of text.matchAll(MARK)) {
    const piece = (m[1] ? ends : starts)[Number(m[2])]
    out += escapeHtml(unescapeMessage(text.slice(at, m.index))) + (piece ? html(piece) : '')
    at = m.index + m[0].length
  }
  return out + escapeHtml(unescapeMessage(text.slice(at)))
}
