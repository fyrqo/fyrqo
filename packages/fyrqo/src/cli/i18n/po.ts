/**
 * gettext `.po` catalogs (RFC 0007 §4): read, written deterministically (entries sorted by first
 * reference, lines wrapped at a fixed width), and merged with the messages extracted from code
 * under rules that keep people in charge: a human translation is never changed, a changed source
 * keeps its old translation as `fuzzy`, and removed text becomes obsolete until `prune`.
 * `format: 'json'` stores the same fields as JSON.
 */

import {
  I18N_FUZZY_CELLS,
  I18N_FUZZY_MATCH,
  I18N_FUZZY_PAIRS,
  I18N_PO_WIDTH,
} from '#config/defaults-i18n'
import { isRecord } from '#config/guards'
import { renames } from './slot-names.ts'

export interface PoEntry {
  msgctxt?: string
  msgid: string
  msgid_plural?: string
  /** One string, or one per plural form. Empty: untranslated. */
  msgstr: string[]
  /** `#:` file:line */
  references: string[]
  /** `#.` notes for translators, from the code (`@i18n-note`). */
  notes: string[]
  /** `# ` comments people wrote: kept as they are. */
  comments: string[]
  /** `#,` flags: `fuzzy`, `ai`, `ai-model=…`, and any other a tool set. */
  flags: string[]
  /** `#|` the source this `fuzzy` translation was made for. */
  previous?: { msgctxt?: string; msgid: string }
  /** `#~`: its text is gone from the code (kept until `fyrqo i18n prune`). */
  obsolete?: boolean
}

export interface PoFile {
  /** Comments above the header: who translates, under which license. */
  comments?: string[]
  /** Header fields in order (`Language`, `Plural-Forms`…). */
  header: [string, string][]
  entries: PoEntry[]
}

/** The key of an entry: gettext's `msgctxt \u0004 msgid`. */
export const entryKey = (e: { msgctxt?: string | undefined; msgid: string }): string =>
  e.msgctxt ? `${e.msgctxt}\u0004${e.msgid}` : e.msgid

const translated = (e: PoEntry): boolean => e.msgstr.length > 0 && e.msgstr.every((s) => s !== '')

/**
 * How much an entry's translation counts: what a person approved, what a person rejected or has begun (some forms of a
 * plural), a draft, none.
 */
const standing = (e: PoEntry): number => {
  const draft = e.flags.some((f) => f === 'ai' || f === 'fuzzy')
  if (translated(e)) return draft ? 1 : 3
  return e.flags.includes('rejected') || (!draft && e.msgstr.some(Boolean)) ? 2 : 0
}

/**
 * Each message once. A merge of two branches can leave one twice: in use (one moved it) and as removed text (the other
 * removed it). The text in use wins, unless only the removed one holds what a person approved.
 */
function single(entries: PoEntry[]): PoEntry[] {
  const out = new Map<string, PoEntry>()
  for (const entry of entries) {
    const key = entryKey(entry)
    const other = out.get(key)
    // Of two removed ones, the later counts.
    const [used, removed] = other && !other.obsolete ? [other, entry] : [entry, other]
    if (!removed || standing(used) >= standing(removed)) out.set(key, used)
    else {
      const { obsolete: _o, ...kept } = removed
      const { references, notes, obsolete } = used
      out.set(key, { ...kept, references, notes, ...(obsolete ? { obsolete } : {}) })
    }
  }
  return [...out.values()]
}

const unescapePo = (s: string): string =>
  s.replace(/\\(.)/g, (_, c: string) =>
    c === 'n' ? '\n' : c === 't' ? '\t' : c === 'r' ? '\r' : c === '"' ? '"' : c,
  )

const escapePo = (s: string): string =>
  s
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\t/g, '\\t')
    .replace(/\r/g, '\\r')

/** Reads a `.po` file. */
export function parsePo(text: string, path = 'catalog.po'): PoFile {
  let lineNo = 0
  const invalid = (message: string): never => {
    throw new SyntaxError(`${path}:${lineNo}: ${message}`)
  }
  const ids = new Set<string>()
  const fields = new Set<string>()
  const file: PoFile = { header: [], entries: [] }
  let e: PoEntry | null = null
  let field: { key: string; index: number } | null = null
  const fresh = (): PoEntry => ({
    msgid: '',
    msgstr: [],
    references: [],
    notes: [],
    comments: [],
    flags: [],
  })
  const finish = (): void => {
    if (!e) return
    if (
      e.msgid === '' &&
      !e.msgctxt &&
      !e.obsolete &&
      file.entries.length === 0 &&
      file.header.length === 0
    ) {
      if (e.comments.length) file.comments = e.comments
      for (const line of (e.msgstr[0] ?? '').split('\n')) {
        const i = line.indexOf(':')
        if (i > 0) file.header.push([line.slice(0, i).trim(), line.slice(i + 1).trim()])
      }
    } else {
      const key = entryKey(e)
      if (!e.obsolete && ids.has(key)) invalid('Duplicate PO entry')
      if (!e.obsolete) ids.add(key)
      file.entries.push(e)
    }
    fields.clear()
    e = null
    field = null
  }
  const set = (key: string, index: number, value: string): void => {
    const entry = e ?? invalid('Unexpected string')
    if (key === 'msgctxt') entry.msgctxt = (entry.msgctxt ?? '') + value
    else if (key === 'msgid') entry.msgid += value
    else if (key === 'msgid_plural') entry.msgid_plural = (entry.msgid_plural ?? '') + value
    else if (key === 'msgstr') entry.msgstr[index] = (entry.msgstr[index] ?? '') + value
    else if (key === 'prev_msgid' && entry.previous) entry.previous.msgid += value
    else if (key === 'prev_msgctxt' && entry.previous)
      entry.previous.msgctxt = (entry.previous.msgctxt ?? '') + value
  }
  const keyword = /^(msgctxt|msgid_plural|msgid|msgstr)(?:\[(\d+)\])?\s+"((?:[^"\\]|\\.)*)"$/
  const continuation = /^"((?:[^"\\]|\\.)*)"$/
  for (const raw of text.split(/\r?\n/)) {
    lineNo++
    let line = raw.trim()
    if (!line) {
      if (e && (e.msgid || e.msgstr.length)) finish()
      continue
    }
    let obsolete = false
    let previous = false
    if (line.startsWith('#~')) {
      obsolete = true
      line = line.slice(2).trim()
      if (line.startsWith('|')) {
        previous = true
        line = line.slice(1).trim()
      }
    } else if (line.startsWith('#|')) {
      previous = true
      line = line.slice(2).trim()
    } else if (line.startsWith('#')) {
      if (e && (e.msgid || e.msgstr.length) && field) finish()
      e ??= fresh()
      const kind = line[1]
      const body = line.slice(2).trim()
      if (kind === '.') e.notes.push(body)
      else if (kind === ':') e.references.push(...body.split(/\s+/).filter(Boolean))
      else if (kind === ',')
        e.flags.push(
          ...body
            .split(',')
            .map((f) => f.trim())
            .filter(Boolean),
        )
      else e.comments.push(line.slice(1).replace(/^ /, ''))
      continue
    }
    const m = keyword.exec(line)
    if (m) {
      const key = m[1] ?? invalid('Expected PO keyword')
      if (key === (previous ? 'never' : 'msgctxt') || (key === 'msgid' && !previous)) {
        if (e && (e.msgid || e.msgstr.length) && (field?.key === 'msgstr' || key === 'msgctxt'))
          finish()
      }
      e ??= fresh()
      if (obsolete) e.obsolete = true
      if (previous) {
        e.previous ??= { msgid: '' }
        field = { key: `prev_${key}`, index: 0 }
      } else field = { key, index: Number(m[2] ?? 0) }
      const label = `${field.key}[${field.index}]`
      if (fields.has(label)) invalid(`Duplicate ${key}`)
      if (m[2] !== undefined && (key !== 'msgstr' || field.index !== e.msgstr.length))
        invalid('Expected consecutive msgstr indices from zero')
      fields.add(label)
      set(field.key, field.index, unescapePo(m[3] ?? ''))
      continue
    }
    const cont = continuation.exec(line)
    if (cont && e && field) set(field.key, field.index, unescapePo(cont[1] ?? ''))
    else invalid('Expected a gettext keyword, comment or quoted continuation')
  }
  finish()
  return { ...file, entries: single(file.entries) }
}

/** `keyword "text"`, wrapped at the fixed width as gettext's tools do. */
function field(keyword: string, value: string, prefix: string): string {
  const escaped = escapePo(value)
  const one = `${prefix}${keyword} "${escaped}"`
  if (one.length <= I18N_PO_WIDTH && !escaped.slice(0, -2).includes('\\n')) return one
  const lines: string[] = [`${prefix}${keyword} ""`]
  const max = I18N_PO_WIDTH - prefix.length - 2
  for (const para of escaped.split(/(?<=\\n)/)) {
    let line = ''
    for (const word of para.split(/(?<= )/)) {
      if (line && line.length + word.length > max) {
        lines.push(`${prefix}"${line}"`)
        line = ''
      }
      line += word
    }
    if (line) lines.push(`${prefix}"${line}"`)
  }
  return lines.join('\n')
}

const commentLines = (comments: string[] = []): string[] => comments.map((c) => `# ${c}`.trimEnd())

/** Writes a `.po` file: the same catalog always gives the same bytes. */
export function writePo(file: PoFile): string {
  const header = file.header.map(([k, v]) => `${k}: ${v}\n`).join('')
  const out: string[] = [
    [...commentLines(file.comments), 'msgid ""', field('msgstr', header, '')].join('\n'),
  ]
  for (const e of file.entries) {
    const lines = commentLines(e.comments)
    for (const n of e.notes) lines.push(`#. ${n}`)
    if (!e.obsolete) for (const r of e.references) lines.push(`#: ${r}`)
    if (e.flags.length) lines.push(`#, ${e.flags.join(', ')}`)
    const p = e.obsolete ? '#~ ' : ''
    if (e.previous) {
      const before = e.obsolete ? '#~| ' : '#| '
      if (e.previous.msgctxt !== undefined) lines.push(field('msgctxt', e.previous.msgctxt, before))
      lines.push(field('msgid', e.previous.msgid, before))
    }
    if (e.msgctxt !== undefined) lines.push(field('msgctxt', e.msgctxt, p))
    lines.push(field('msgid', e.msgid, p))
    if (e.msgid_plural !== undefined) {
      lines.push(field('msgid_plural', e.msgid_plural, p))
      for (const [i, s] of e.msgstr.entries()) lines.push(field(`msgstr[${i}]`, s ?? '', p))
    } else lines.push(field('msgstr', e.msgstr[0] ?? '', p))
    out.push(lines.join('\n'))
  }
  return `${out.join('\n\n')}\n`
}

/** `format: 'json'`: the same fields. */
export function writeJsonCatalog(file: PoFile): string {
  return `${JSON.stringify({ header: Object.fromEntries(file.header), entries: file.entries }, null, 2)}\n`
}

/** Reads a JSON catalog. What cannot be one is refused by file and entry: the next build writes the file again. */
export function parseJsonCatalog(text: string, path = 'catalog.json'): PoFile {
  const invalid = (message: string, line = ''): never => {
    throw new SyntaxError(`${path}${line}: ${message}`)
  }
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch (error) {
    const marker = text.split('\n').findIndex((line) => /^(?:<{7}|={7}|>{7})/.test(line))
    if (marker >= 0) invalid('Unresolved merge conflict', `:${marker + 1}`)
    invalid(error instanceof Error ? error.message : String(error))
  }
  const { header = {}, entries = [] } = isRecord(data) ? data : { entries: null }
  if (!isRecord(header) || !Array.isArray(entries))
    return invalid('Expected an object with `header` (an object) and `entries` (a list)')
  const ids = new Set<string>()
  return {
    header: Object.entries(header).map(([name, value]) => [
      name,
      typeof value === 'string' ? value : invalid(`The header \`${name}\` must be a text`),
    ]),
    entries: single(
      entries.map((value: unknown, index) => {
        const entry = jsonEntry(value, (message, id) =>
          invalid(`${id === undefined ? `Entry ${index + 1}` : JSON.stringify(id)}: ${message}`),
        )
        const key = entryKey(entry)
        if (!entry.obsolete && ids.has(key))
          invalid(`${JSON.stringify(entry.msgid)}: Duplicate entry`)
        if (!entry.obsolete) ids.add(key)
        return entry
      }),
    ),
  }
}

/** One entry of a JSON catalog, each field checked. Those a tool added stay, and `null` is one that is not there. */
function jsonEntry(data: unknown, invalid: (message: string, id?: string) => never): PoEntry {
  if (!isRecord(data) || typeof data.msgid !== 'string') return invalid('`msgid` must be a text')
  const id = data.msgid
  const fields = Object.fromEntries(Object.entries(data).filter(([, value]) => value !== null))
  const { msgid_plural: plural, msgstr, previous } = fields
  for (const [name, type] of [
    ['msgctxt', 'string'],
    ['msgid_plural', 'string'],
    ['obsolete', 'boolean'],
  ] as const)
    if (fields[name] !== undefined && typeof fields[name] !== type)
      invalid(`\`${name}\` must be a ${type === 'string' ? 'text' : type}`, id)
  if (previous !== undefined && !(isRecord(previous) && typeof previous.msgid === 'string'))
    invalid('`previous` must be an object with the `msgid` it was made for', id)
  const list = (name: string): string[] => {
    const value = fields[name] ?? []
    if (Array.isArray(value) && value.every((v) => typeof v === 'string')) return value
    const forms = name === 'msgstr' && plural !== undefined ? ', one for each plural form' : ''
    return invalid(`\`${name}\` must be a list of texts${forms}`, id)
  }
  return {
    ...fields,
    msgid: id,
    // One text is what a person writes for a message without plural forms.
    msgstr: typeof msgstr === 'string' && plural === undefined ? [msgstr] : list('msgstr'),
    references: list('references'),
    notes: list('notes'),
    comments: list('comments'),
    flags: list('flags'),
  }
}

/** A message from the code, as merging needs it. */
export interface SourceMessage {
  key: string
  msgid: string
  plural?: string
  context?: string
  notes: string[]
  /** `file:line`, first one first. */
  references: string[]
}

interface Work {
  pairs: number
  cells: number
}

/** Levenshtein similarity. A threshold lets catalog merge reject distant pairs without computing a full matrix. */
export function similarity(a: string, b: string, threshold = 0, work?: Work): number {
  if (a === b) return 1
  const n = Math.max(a.length, b.length)
  const limit = Math.floor(n * (1 - threshold + Number.EPSILON))
  if (Math.abs(a.length - b.length) > limit) return -1
  let start = 0
  while (start < a.length && a[start] === b[start]) start++
  let rows = a.length - start
  let cols = b.length - start
  while (rows && cols && a[start + rows - 1] === b[start + cols - 1]) {
    rows--
    cols--
  }
  if (!rows || !cols) return 1 - Math.max(rows, cols) / n
  // Reserve the largest possible band up front so even a single huge string is bounded.
  const cells = rows * Math.min(cols, 2 * limit + 1)
  if (work && cells > work.cells) return -1
  let prev = new Uint32Array(cols + 1)
  let next = new Uint32Array(cols + 1)
  for (let j = 0; j <= cols; j++) prev[j] = j
  const outside = limit + 1
  for (let i = 1; i <= rows; i++) {
    const lo = Math.max(1, i - limit)
    const hi = Math.min(cols, i + limit)
    if (work) work.cells -= hi - lo + 1
    next[lo - 1] = lo === 1 ? i : outside
    let minimum = outside
    for (let j = lo; j <= hi; j++) {
      const d = Math.min(
        (prev[j] ?? outside) + 1,
        (next[j - 1] ?? outside) + 1,
        (prev[j - 1] ?? outside) + (a[start + i - 1] === b[start + j - 1] ? 0 : 1),
      )
      next[j] = d
      if (d < minimum) minimum = d
    }
    if (minimum > limit) return -1
    if (hi < cols) next[hi + 1] = outside
    const row = prev
    prev = next
    next = row
  }
  return 1 - (prev[cols] ?? outside) / n
}

/** Prefer candidates from the same source location, even when a large catalog exhausts its fallback scan. */
function suggestions(gone: PoEntry[], threshold: number) {
  const byRef = new Map<string, PoEntry>()
  const byContext = new Map<string, PoEntry[]>()
  for (const g of gone) {
    const context = g.msgctxt ?? ''
    const group = byContext.get(context)
    if (group) group.push(g)
    else byContext.set(context, [g])
    for (const ref of g.references) byRef.set(ref, g)
  }
  const taken = new Set<PoEntry>()
  const work = { pairs: I18N_FUZZY_PAIRS, cells: I18N_FUZZY_CELLS }
  return (m: SourceMessage) => {
    if (threshold >= 1 || !work.cells) return
    const context = m.context ?? ''
    let best: PoEntry | undefined
    let score = threshold
    const compare = (g: PoEntry) => {
      if (taken.has(g) || (g.msgctxt ?? '') !== context) return
      const s = similarity(g.msgid, m.msgid, score, work)
      if (s >= score) {
        best = g
        score = s
      }
    }
    const nearby = byRef.get(m.references[0] ?? '')
    if (nearby) compare(nearby)
    for (const g of byContext.get(context) ?? []) {
      if (work.pairs <= 0 || !work.cells) break
      work.pairs--
      if (g !== nearby) compare(g)
    }
    if (best) taken.add(best)
    return best
  }
}

/** Sorts by first reference (file, then line), then context and text: what makes extraction deterministic. */
function byReference(a: PoEntry, b: PoEntry): number {
  if (!a.obsolete !== !b.obsolete) return a.obsolete ? 1 : -1
  const ra = a.references[0] ?? ''
  const rb = b.references[0] ?? ''
  const [fa, la] = splitRef(ra)
  const [fb, lb] = splitRef(rb)
  return (
    (fa < fb ? -1 : fa > fb ? 1 : la - lb) ||
    (a.msgctxt ?? '').localeCompare(b.msgctxt ?? '') ||
    (a.msgid < b.msgid ? -1 : a.msgid > b.msgid ? 1 : 0)
  )
}
const splitRef = (r: string): [string, number] => {
  const i = r.lastIndexOf(':')
  return i < 0 ? [r, 0] : [r.slice(0, i), Number(r.slice(i + 1)) || 0]
}

/**
 * Merges the code's messages into a catalog. Entries for current messages keep their translation
 * and flags (references and notes follow the code), also where only the names of its slots changed; a new message whose text is close to a vanished
 * one's takes its translation as `fuzzy` (that old entry becomes obsolete); vanished messages become
 * obsolete. A human translation (no `ai`, no `fuzzy`) is never changed.
 */
export function mergeCatalog(
  file: PoFile,
  messages: SourceMessage[],
  nplurals: number,
  fuzzyMatch: number = I18N_FUZZY_MATCH,
  partial = false,
): PoFile {
  const old = new Map(file.entries.map((e) => [entryKey(e), e]))
  const wanted = new Set(messages.map((m) => m.key))
  // Entries whose message is gone: candidates for a changed text.
  // Partial extraction cannot infer that any unselected message was removed or renamed.
  const gone = partial ? [] : file.entries.filter((e) => !wanted.has(entryKey(e)) && translated(e))
  const suggest = suggestions(gone, fuzzyMatch)
  const renamed = renames(gone)
  const entries: PoEntry[] = []
  for (const m of messages) {
    const shape = (strs: string[]): string[] =>
      m.plural !== undefined
        ? Array.from({ length: nplurals }, (_, i) => strs[i] ?? '')
        : [strs[0] ?? '']
    const existing = old.get(m.key)
    if (existing) {
      const pluralChanged = (existing.msgid_plural ?? null) !== (m.plural ?? null)
      const { obsolete: _o, ...kept } = existing
      entries.push({
        ...kept,
        ...(m.plural !== undefined ? { msgid_plural: m.plural } : {}),
        msgstr: shape(existing.msgstr),
        references: m.references,
        notes: m.notes,
        // A plural that changed shape needs a look.
        flags:
          pluralChanged && translated(existing) && !existing.flags.includes('fuzzy')
            ? [...existing.flags, 'fuzzy']
            : existing.flags,
      })
      if (m.plural === undefined) delete entries[entries.length - 1]?.msgid_plural
      continue
    }
    const { obsolete: _was, ...same } = renamed(m) ?? {}
    if ('msgstr' in same) {
      const { msgid, plural: msgid_plural, references, notes } = m
      const msgstr = shape(same.msgstr)
      entries.push({
        ...same,
        msgid,
        ...(msgid_plural === undefined ? {} : { msgid_plural }),
        msgstr,
        references,
        notes,
      })
      continue
    }
    const best = suggest(m)
    const entry: PoEntry = {
      ...(m.context !== undefined ? { msgctxt: m.context } : {}),
      msgid: m.msgid,
      ...(m.plural !== undefined ? { msgid_plural: m.plural } : {}),
      msgstr: shape(best?.msgstr ?? []),
      references: m.references,
      notes: m.notes,
      comments: best?.comments ?? [],
      flags: best ? [...best.flags.filter((f) => f !== 'fuzzy'), 'fuzzy'] : [],
    }
    if (best) {
      entry.previous = {
        ...(best.msgctxt !== undefined ? { msgctxt: best.msgctxt } : {}),
        msgid: best.msgid,
      }
    }
    entries.push(entry)
  }
  // Vanished text: obsolete, translation kept (a revert brings it back). Untranslated ones go.
  for (const e of file.entries) {
    if (wanted.has(entryKey(e))) continue
    if (partial) {
      entries.push(e)
      continue
    }
    if (!translated(e)) continue
    const { previous: _p, ...rest } = e
    entries.push({ ...rest, obsolete: true, references: [] })
  }
  entries.sort(byReference)
  return { ...file, entries }
}

/** Drops obsolete entries (`fyrqo i18n prune`). */
export function pruneCatalog(file: PoFile): { file: PoFile; removed: number } {
  const entries = file.entries.filter((e) => !e.obsolete)
  return { file: { ...file, entries }, removed: file.entries.length - entries.length }
}
