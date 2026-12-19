/**
 * gettext `.po` catalogs (RFC 0007 §4): read, written deterministically (entries sorted by first
 * reference, lines wrapped at a fixed width), and merged with the messages extracted from code
 * under rules that keep people in charge: a human translation is never changed, a changed source
 * keeps its old translation as `fuzzy`, and removed text becomes obsolete until `prune`.
 * `format: 'json'` stores the same fields as JSON.
 */
import { I18N_FUZZY_MATCH, I18N_PO_WIDTH } from '#config/defaults-i18n'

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
  /** Header fields in order (`Language`, `Plural-Forms`…). */
  header: [string, string][]
  entries: PoEntry[]
}

/** The key of an entry: gettext's `msgctxt \u0004 msgid`. */
export const entryKey = (e: { msgctxt?: string | undefined; msgid: string }): string =>
  e.msgctxt ? `${e.msgctxt}\u0004${e.msgid}` : e.msgid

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
export function parsePo(text: string): PoFile {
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
      for (const line of (e.msgstr[0] ?? '').split('\n')) {
        const i = line.indexOf(':')
        if (i > 0) file.header.push([line.slice(0, i).trim(), line.slice(i + 1).trim()])
      }
    } else file.entries.push(e)
    e = null
    field = null
  }
  const set = (key: string, index: number, value: string): void => {
    const entry = e as PoEntry
    if (key === 'msgctxt') entry.msgctxt = (entry.msgctxt ?? '') + value
    else if (key === 'msgid') entry.msgid += value
    else if (key === 'msgid_plural') entry.msgid_plural = (entry.msgid_plural ?? '') + value
    else if (key === 'msgstr') entry.msgstr[index] = (entry.msgstr[index] ?? '') + value
    else if (key === 'prev_msgid' && entry.previous) entry.previous.msgid += value
    else if (key === 'prev_msgctxt' && entry.previous)
      entry.previous.msgctxt = (entry.previous.msgctxt ?? '') + value
  }
  const keyword = /^(msgctxt|msgid_plural|msgid|msgstr)(?:\[(\d+)\])?\s+"(.*)"\s*$/
  for (const raw of text.split(/\r?\n/)) {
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
      const key = m[1] as string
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
      set(field.key, field.index, unescapePo(m[3] as string))
      continue
    }
    const cont = /^"(.*)"\s*$/.exec(line)
    if (cont && e && field) set(field.key, field.index, unescapePo(cont[1] as string))
  }
  finish()
  return file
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

/** Writes a `.po` file: the same catalog always gives the same bytes. */
export function writePo(file: PoFile): string {
  const header = file.header.map(([k, v]) => `${k}: ${v}\n`).join('')
  const out: string[] = [`msgid ""\n${field('msgstr', header, '')}`]
  for (const e of file.entries) {
    const lines: string[] = []
    for (const c of e.comments) lines.push(`# ${c}`.trimEnd())
    for (const n of e.notes) lines.push(`#. ${n}`)
    if (!e.obsolete) for (const r of e.references) lines.push(`#: ${r}`)
    if (e.flags.length) lines.push(`#, ${e.flags.join(', ')}`)
    const p = e.obsolete ? '#~ ' : ''
    if (e.previous) {
      if (e.previous.msgctxt !== undefined)
        lines.push(field('msgctxt', e.previous.msgctxt, `${p}#| `))
      lines.push(field('msgid', e.previous.msgid, e.obsolete ? '#~| ' : '#| '))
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

export function parseJsonCatalog(text: string): PoFile {
  const data = JSON.parse(text) as { header?: Record<string, string>; entries?: PoEntry[] }
  return {
    header: Object.entries(data.header ?? {}),
    entries: (data.entries ?? []).map((e) => ({
      ...e,
      msgstr: e.msgstr ?? [],
      references: e.references ?? [],
      notes: e.notes ?? [],
      comments: e.comments ?? [],
      flags: e.flags ?? [],
    })),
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

/** Similarity of two strings: 1 - Levenshtein distance / the longer length. */
export function similarity(a: string, b: string): number {
  if (a === b) return 1
  const n = Math.max(a.length, b.length)
  if (n === 0) return 1
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    for (let j = 1; j <= b.length; j++)
      row[j] = Math.min(
        (prev[j] as number) + 1,
        (row[j - 1] as number) + 1,
        (prev[j - 1] as number) + (a[i - 1] === b[j - 1] ? 0 : 1),
      )
    prev = row
  }
  return 1 - (prev[b.length] as number) / n
}

const translated = (e: PoEntry): boolean => e.msgstr.length > 0 && e.msgstr.every((s) => s !== '')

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
 * and flags (references and notes follow the code); a new message whose text is close to a vanished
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
  const taken = new Set<PoEntry>()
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
    let best: PoEntry | undefined
    let score = fuzzyMatch
    for (const g of gone) {
      if (taken.has(g) || (g.msgctxt ?? '') !== (m.context ?? '')) continue
      const s = similarity(g.msgid, m.msgid)
      if (s >= score) {
        score = s
        best = g
      }
    }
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
      taken.add(best)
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
  return { header: file.header, entries }
}

/** Drops obsolete entries (`fyrqo i18n prune`). */
export function pruneCatalog(file: PoFile): { file: PoFile; removed: number } {
  const entries = file.entries.filter((e) => !e.obsolete)
  return { file: { ...file, entries }, removed: file.entries.length - entries.length }
}
