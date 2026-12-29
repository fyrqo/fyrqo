/** Catalog messages, source locations, comment directives and the edits of one module. */
/** A message found in a module. */
export interface ExtractedMessage {
  /** `context \u0004 msgid`, or the msgid: what catalogs and ids are keyed by. */
  key: string
  msgid: string
  /** `msgid_plural` (`plural()`'s `other` form). */
  plural?: string
  context?: string
  /** Translator notes (`@i18n-note`). */
  notes: string[]
  /** 1-based line of the message in the module. */
  line: number
  /** `head` strings are translated by the server from their text; nothing is rewritten. */
  head?: boolean
  /** The language of the file, when `sourceByPath` sets one. */
  lang?: string
}

/** Tag → attribute → a label to translate, or an address that follows the page's language. */
export type ComponentAttributes = ReadonlyMap<string, ReadonlyMap<string, 'text' | 'link'>>

export interface LocalizeOptions {
  /** A message's id in the build's catalogs. Without it (or for an unknown key), nothing is rewritten. */
  id?: (key: string) => number | undefined
  /** Attributes to extract besides the built-in list (`i18n.attributes`). */
  attributes?: readonly string[]
  /** What the attributes of a custom element hold, by tag (`i18n.manifests`). */
  componentAttributes?: ComponentAttributes
  /** With `query` routing, the parameter that names the language: forms that send GET need it as a field. */
  queryParam?: string
  /** This file's script strings use the heuristic (`i18n.scripts`). */
  scripts?: boolean
  /** `i18n.content` names documents: `message(value)` can take a text of theirs. */
  content?: boolean
  /** This file's language, when it is not the source (`i18n.sourceByPath`). */
  lang?: string
  /** Module the lookups are imported from. */
  runtime?: string
  /** A marked scalar exported from another source module, by catalog key. */
  imported?: (from: string, name: string) => string | undefined
  /** The native compiler already evaluates module data at each use. */
  native?: boolean
}

export interface LocalizeResult {
  /** The module with its messages compiled to lookups (the source when nothing changed). */
  code: string
  messages: ExtractedMessage[]
  deferred?: Map<string, string>
  /** The keys of the texts in `message()`. */
  lookedUp?: ReadonlySet<string>
  /** Texts that stay as they are in every language, by the 1-based line of their call. */
  warnings?: { line: number; text: string }[]
}

/** The key of a message: gettext's `msgctxt \u0004 msgid`. */
export const messageKey = (msgid: string, context?: string): string =>
  context ? `${context}\u0004${msgid}` : msgid

interface Edit {
  start: number
  end: number
  text: string
}

export interface Directives {
  ignore?: boolean
  context?: string
  notes: string[]
  unit?: boolean
  force?: boolean
}

export const merge = (a: Directives, b: Directives): Directives => ({
  notes: [...a.notes, ...b.notes],
  ...(b.context || a.context ? { context: (b.context ?? a.context) as string } : {}),
  ...(a.ignore || b.ignore ? { ignore: true } : {}),
})

export class MessageSource {
  readonly messages: ExtractedMessage[] = []
  readonly warnings: { line: number; text: string }[] = []
  private edits: Edit[] = []
  private lines: number[] = [0]
  private comments: { value: string; start: number; end: number }[]
  changed = false
  constructor(
    readonly src: string,
    readonly options: LocalizeOptions,
    comments: { value: string; start: number; end: number }[],
  ) {
    for (let i = 0; i < src.length; i++) if (src.charCodeAt(i) === 10) this.lines.push(i + 1)
    this.comments = comments
  }
  line(pos: number): number {
    let lo = 0
    let hi = this.lines.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if ((this.lines[mid] as number) <= pos) lo = mid
      else hi = mid - 1
    }
    return lo + 1
  }

  warn(start: number, text: string): void {
    this.warnings.push({ line: this.line(start), text })
  }

  /** Directives in comments between `from` and `to`. */
  directives(from: number, to: number): Directives {
    const d: Directives = { notes: [] }
    for (const c of this.comments) {
      if (c.start < from || c.end > to) continue
      const v = c.value.trim()
      if (v === '@i18n-ignore') d.ignore = true
      else if (v === '@i18n-unit') d.unit = true
      else if (v === '@i18n') d.force = true
      else if (v.startsWith('@i18n-context:')) d.context = v.slice(14).trim()
      else if (v.startsWith('@i18n-note:')) d.notes.push(v.slice(11).trim())
    }
    return d
  }

  /** Directives in the comments right before `pos` (only whitespace and comments in between). */
  leading(pos: number): Directives {
    let from = pos
    for (let i = this.comments.length - 1; i >= 0; i--) {
      const c = this.comments[i] as { start: number; end: number }
      if (c.end > from) continue
      if (this.src.slice(c.end, from).trim() !== '') break
      from = c.start
    }
    return this.directives(from, pos)
  }

  edit(start: number, end: number, text: string): void {
    this.changed = true
    this.edits.push({ start, end, text })
  }

  /** Source of `[start, end)` with the edits inside it applied (and taken). */
  code(start: number, end: number): string {
    const inside = this.edits
      .filter((e) => e.start >= start && e.end <= end)
      .sort((a, b) => a.start - b.start)
    this.edits = this.edits.filter((e) => !inside.includes(e))
    let out = ''
    let pos = start
    for (const e of inside) {
      if (e.start < pos) continue
      out += this.src.slice(pos, e.start) + e.text
      pos = e.end
    }
    return out + this.src.slice(pos, end)
  }

  result(): string {
    return this.code(0, this.src.length)
  }

  /** Records a message; returns its id when the build has one. */
  add(
    msgid: string,
    start: number,
    d: Directives,
    extra: Partial<ExtractedMessage> = {},
  ): number | undefined {
    const context = d.context
    const key = messageKey(msgid, context)
    const message: ExtractedMessage = {
      key,
      msgid,
      notes: d.notes,
      line: this.line(start),
      ...(context ? { context } : {}),
      ...(this.options.lang ? { lang: this.options.lang } : {}),
      ...extra,
    }
    this.messages.push(message)
    return this.options.id?.(key)
  }
}
