/**
 * The functions of `fyrqo/i18n` in Duoryn. The build knows every message in every language, so a message is a list with its
 * text for each, and a language is its place in the list: a function that says something is told that number.
 */

import { escapeHtml } from '#config/text'
import type { Questions } from '../targets/checker.ts'
import type { Spoken, Value } from '../targets/form.ts'
import {
  listOf,
  MARKUP,
  maybe,
  missing,
  NUMBER,
  present,
  type RecordType,
  TEXT,
  typeText,
} from '../targets/types.ts'
import type { Code } from './code.ts'
import { child } from './markup.ts'
import { CUTS, cutText, listText, tableOf, text } from './names.ts'
import { isPlain } from './positions.ts'
import type { Printer } from './print.ts'
import { fieldName } from './record-types.ts'
import { DUORYN } from './rules.ts'
import { braces, statements } from './steps.ts'
import { asText, there } from './values.ts'

/** A translation: a message, or the forms of a plural. */
type Entry = string | readonly string[]

/** A language of the app, as `locales` has it. */
export interface Language {
  readonly code: string
  readonly name: string
  readonly dir: string
  readonly script?: string | undefined
  readonly formatLocale?: string | undefined
  readonly pluralLocale?: string | undefined
}

/** What the build knows of an app's languages. An app without `i18n` has one, in which everything is as the code says it. */
export interface Speech {
  readonly languages: readonly Language[]
  /** The language of the code. */
  readonly source: string
  /** Writes the texts of a file as calls of `m`, `t` and `l` from `SPEECH_MODULE`. */
  readonly localized?: ((file: string, text: string) => string) | undefined
  /** The app has `i18n`, so its links have a language too. */
  readonly translated: boolean
  /** The translation of a message, or `undefined` where it has none. */
  entry(language: string, id: number): Entry | null | undefined
  /** The messages of `message()` with their texts, which are looked up by their number. */
  readonly messages: ReadonlyMap<number, string>
  /** The texts of the documents in `i18n.content`, by their key. */
  readonly texts: Readonly<Record<string, number>>
  /** What the texts of a `head` are in each language, by the text in the code. */
  readonly heads: ReadonlyMap<string, readonly string[]>
  /** Where the browser finds the texts of the island whose code is at `url`. */
  chunk(url: string, language: string): string | undefined
  /** What `l(href, to)` gives in a language. */
  link(href: string, to: string | undefined, language: string, secure: boolean): string
  /** Its languages have a domain each, and a proxy says for each request whether it came by HTTPS. */
  readonly behindProxy?: boolean
  /** The categories of a language's plurals, `other` last, and which of them a number has: a digit for each of the first 2,000. */
  plurals(language: string): { readonly categories: readonly string[]; readonly digits: string }
}

/** The module that the localized text of a file takes its functions from. No app has it. */
export const SPEECH_MODULE = 'fyrqo:speech'

/** The file that tells TypeScript of it. */
export const SPEECH_TYPES = '.fyrqo/speech.d.ts'
export const SPEECH_DECLARED: Questions = {
  source: `declare module '${SPEECH_MODULE}' {
  type Shown = import('fyrqo').JSX.Element
  type Slots = Record<string, unknown>
  export function m(id: number, source: string, slots?: Slots, tags?: ((children: Shown) => Shown)[]): Shown
  export function t(id: number, source: string, slots?: Slots): string
  export function l<T>(href: T, to?: unknown): T
}
`,
  names: [],
  functions: [],
}

/** The parameter for the language, and the variable with it in a function that has the request. */
export const LANGUAGE = '_lang'

/** The constant of the generated main with the settings of the languages (`server/locale.duo`). */
export const LANGUAGES = 'LANGUAGES'

/** Whether there is more than one language to tell apart. */
export const isMany = (speech: Speech | undefined): boolean => (speech?.languages.length ?? 0) > 1

const speechOf = (p: Printer, at: number): Speech =>
  p.around.speech ?? p.refuse(DUORYN.unfinished(), at)

/** The arguments of a function of the app. One that `speaks` is told the language first. */
export const passed = (speaks: boolean | undefined, args: readonly string[]): string =>
  [...(speaks ? [LANGUAGE] : []), ...args].join(', ')

/** The number of the language that the code runs in. */
const language = (p: Printer): string => (isMany(p.around.speech) ? LANGUAGE : '0')

/** One of `all`, which has a value for each language. */
function inLanguage(p: Printer, type: string, all: readonly string[]): string {
  const [first = ''] = all
  if (all.every((one) => one === first)) return first
  return `${p.around.table(`List<${type}>`, `[${all.join(', ')}]`)}[${LANGUAGE}]`
}

/** A text for a table. One with a mark of ours in it, which no page can show, is left to JavaScript. */
const clean = (p: Printer, one: string): string =>
  cutText([one], '') === undefined ? p.refuse(DUORYN.unfinished()) : one

/** The one of the language among `all`, each of which `helper` reads from its text. */
function readIn(
  p: Printer,
  type: string,
  helper: 'js_pieces_by' | 'js_forms_by',
  all: readonly string[],
): string {
  const same = all.every((one) => one === all[0])
  const said = text((same ? all.slice(0, 1) : all).join(CUTS[0]))
  return `${p.around.table(`List<${type}>`, p.js(helper, said))}[${same ? '0' : LANGUAGE}]`
}

const inText = (p: Printer, all: readonly string[]): Code => ({
  code: all.every((one) => one === all[0])
    ? text(all[0] ?? '')
    : `${p.around.table('List<Text>', tableOf(all))}[${LANGUAGE}]`,
  type: TEXT,
  plain: all.every(isPlain),
})

/* ------------------------------------------------------------ messages */

type Part =
  | string
  | { readonly slot: string }
  | { readonly count: true }
  | { readonly tag: number; readonly inner: readonly Part[] | undefined }

const TOKEN = /\\([\s\S])|\{([\w$]+)\}|<(\/?)(\d+)(\/?)>|#/g

/** The parts of a message, as `parts()` of `fyrqo/i18n` puts them together. `tags`: how many the code has. */
function partsOf(message: string, tags: number, counts: boolean): readonly Part[] {
  const stack: Part[][] = []
  let out: Part[] = []
  let last = 0
  const tag = (name: string, inner: readonly Part[] | undefined): void => {
    if (Number(name) < tags) out.push({ tag: Number(name), inner })
  }
  for (const found of message.matchAll(TOKEN)) {
    out.push(message.slice(last, found.index))
    last = found.index + found[0].length
    const [, escaped, slot, closes, name, alone] = found
    if (escaped) out.push(escaped)
    else if (slot) out.push({ slot })
    else if (!name) out.push(counts ? { count: true } : '#')
    else if (alone) tag(name, undefined)
    else if (!closes) {
      stack.push(out)
      out = []
    } else {
      const before = stack.pop()
      if (!before) continue
      const inner = out
      out = before
      tag(name, inner)
    }
  }
  out.push(message.slice(last))
  // The content of a tag that nothing closes stays, without the tag.
  for (let before = stack.pop(); before; before = stack.pop()) out = [...before, ...out]
  return out
}

/** What follows a piece of text: a slot by its place, or one of these. A tag has two numbers from `TAGS` on: its end, and all of it. */
const [NOTHING, OPENS, TAGS] = [-1, 999, 1000]

/** `parts` as `js_pieces` reads them: texts, each with what follows it. `slots`: the names in their order. */
function piecesOf(
  p: Printer,
  parts: readonly Part[],
  slots: readonly string[],
  written: (text: string) => string,
): string {
  const all: { text: string; next: number }[] = [{ text: '', next: NOTHING }]
  const follows = (what: number): void => {
    const last = all.at(-1)
    if (last) last.next = what
    all.push({ text: '', next: NOTHING })
  }
  const add = (part: Part): void => {
    if (typeof part === 'string') {
      const last = all.at(-1)
      if (last) last.text += part
    } else if ('slot' in part) {
      const at = slots.indexOf(part.slot)
      if (at >= 0) follows(at)
    } else if ('count' in part) follows(slots.length)
    else if (!part.inner) follows(TAGS + part.tag * 2 + 1)
    else {
      follows(OPENS)
      part.inner.forEach(add)
      follows(TAGS + part.tag * 2)
    }
  }
  parts.forEach(add)
  return all
    .filter((one, i) => i === 0 || one.text || one.next !== NOTHING)
    .map((one) => `${one.next}:${clean(p, written(one.text))}`)
    .join(CUTS[2])
}

const plainOf = (parts: readonly Part[]): string =>
  parts.map((part) => (typeof part === 'string' ? part : '')).join('')

const isPlainPart = (part: Part): boolean => typeof part === 'string'

/** The message in each language. */
function messagesOf(speech: Speech, { id, source }: Pick<Spoken, 'id' | 'source'>): string[] {
  return speech.languages.map(({ code }) => {
    const entry = id === undefined ? undefined : speech.entry(code, id)
    return typeof entry === 'string' ? entry : source
  })
}

/** The value of a slot in a text: nothing for what is missing and for a flag. */
function slotText(p: Printer, code: Code): string {
  const { type } = code
  if (type.is === 'flag' || type.is === 'nothing') return p.after(code.code, '""')
  if (missing(type))
    return p.match(code, (one) => slotText(p, { ...one, type: present(one.type) }), '""')
  if (type.is === 'list' && type.of.is !== 'never') {
    const item = p.fresh('item')
    return `${code.code}.map(${item} => ${slotText(p, { code: item, type: type.of })}).join("")`
  }
  return asText(p, code)
}

const slotTexts = (p: Printer, slots: Spoken['slots']): string[] =>
  slots.map(({ value }) => slotText(p, p.value(value)))

const listed = (p: Printer, all: readonly string[]): string =>
  all.length ? `[${all.join(', ')}]` : p.empty(TEXT)

const namesOf = (slots: Spoken['slots']): string[] => slots.map(({ name }) => String(name))

/** A message as a text, for an attribute or a string. */
function textOf(p: Printer, speech: Speech, value: Spoken): Code {
  const all = messagesOf(speech, value).map((message) => partsOf(message, 0, false))
  const names = namesOf(value.slots)
  if (!names.length) return inText(p, all.map(plainOf))
  const said = readIn(
    p,
    'List<JsSaid>',
    'js_pieces_by',
    all.map((parts) => piecesOf(p, parts, names, (own) => own)),
  )
  return { code: p.js('js_say', said, listed(p, slotTexts(p, value.slots))), type: TEXT }
}

/** Statements that add a message to the page. */
export function saidLines(p: Printer, value: Spoken, to: string): string[] {
  p.here = value.at
  const speech = speechOf(p, value.at)
  const { slots, tags } = value
  const all = messagesOf(speech, value).map((message) => partsOf(message, tags.length, false))
  const before: string[] = []
  const held = slots.map(({ value: slot }) => {
    const name = p.fresh('slot')
    before.push(`var ${name} = ""`, ...p.scoped(() => child(p, slot, 'inside', name)))
    return name
  })
  if (all.every((parts) => parts.every(isPlainPart))) {
    const html = inText(
      p,
      all.map((parts) => escapeHtml(plainOf(parts))),
    )
    return [...before, `${to} += ${html.code}`]
  }
  const said = readIn(
    p,
    'List<JsSaid>',
    'js_pieces_by',
    all.map((parts) => piecesOf(p, parts, namesOf(slots), escapeHtml)),
  )
  const one = p.fresh('said')
  const cases = held.map((name, i) => `${i} ${braces([`${to} += ${name}`])}`)
  if (!tags.length)
    return [
      ...before,
      `for ${one} in ${said} ${braces([`${to} += ${one}.text`, `match ${one}.next { ${cases.join(' ')} else { } }`])}`,
    ]
  // What stands in a tag is made first, and then the tag around it.
  const [html, kept] = [p.fresh('html'), p.fresh('kept')]
  const inTags = held.map((name, i) => `${i} ${braces([`${html} += ${name}`])}`)
  const opens = `${OPENS} ${braces([`${kept}.push(${html})`, `${html} = ""`])}`
  const around = tags.flatMap((tag, i) => {
    const inner = p.fresh('inner')
    const write = (code: Code): string[] =>
      p.scoped(() => {
        p.hold(tag.name, code)
        return [...statements(p, tag.takes), ...child(p, tag.gives, 'inside', html)]
      })
    const closes = [
      `let ${inner} = ${html}`,
      `${html} = ${kept}[${kept}.len - 1]`,
      `${kept} = ${kept}.slice(0, ${kept}.len - 1)`,
      ...write({ code: inner, type: MARKUP }),
    ]
    const alone = write({ code: '""', type: MARKUP })
    return [`${TAGS + i * 2} ${braces(closes)}`, `${TAGS + i * 2 + 1} ${braces(alone)}`]
  })
  const each = [
    `${html} += ${one}.text`,
    `match ${one}.next { ${[...inTags, opens, ...around].join(' ')} else { } }`,
  ]
  return [
    ...before,
    `var ${html} = ""`,
    `var ${kept} = ${p.empty(TEXT)}`,
    `for ${one} in ${said} ${braces(each)}`,
    `${to} += ${html}`,
  ]
}

/** `plural(count, { one: '# item', other: '# items' })` */
function pluralOf(p: Printer, speech: Speech, value: Spoken): Code {
  const { id, forms, lang, slots, at } = value
  const [of] = value.of
  const count = of && there(p, p.value(of))
  if (count?.type.is !== 'number') return p.refuse(DUORYN.asText('a plural of no number'), at)
  const names = namesOf(slots)
  const own = (language: string): string =>
    speech.languages.find(({ code }) => code === language)?.pluralLocale ?? language
  const all = speech.languages.map(({ code }) => {
    const entry = id === undefined ? undefined : speech.entry(code, id)
    const isForms = Array.isArray(entry)
    const { categories, digits } = speech.plurals(own(isForms ? code : lang || speech.source))
    const said = categories.map((category, i) => {
      const form = isForms
        ? String(entry[i] ?? entry.at(-1) ?? '')
        : (forms.get(category) ?? forms.get('other') ?? '')
      // Forms that no build has looked at are plain text.
      const parts =
        id === undefined
          ? form.split('#').flatMap((part, i): Part[] => (i ? [{ count: true }, part] : [part]))
          : partsOf(form, 0, true)
      return piecesOf(p, parts, names, (own) => own)
    })
    return {
      said: said.join(CUTS[1]),
      rule: p.around.table('Bytes', `${text(digits)}.asBytes()`),
    }
  })
  const n = p.fresh('n')
  const said = readIn(
    p,
    'List<List<JsSaid>>',
    'js_forms_by',
    all.map((one) => one.said),
  )
  const rule = inLanguage(
    p,
    'Bytes',
    all.map((one) => one.rule),
  )
  const given = [...slotTexts(p, slots), asText(p, { code: n, type: NUMBER })]
  const code = p.js('js_say', `${said}[${p.js('js_plural_of', rule, n)}]`, listed(p, given))
  return { code: p.block([`let ${n} = ${count.code}`], code), type: TEXT }
}

/** What `message()` gives. */
const MESSAGE: RecordType = {
  is: 'record',
  name: 'DeferredMessage',
  fields: new Map([
    ['key', TEXT],
    ['source', TEXT],
    ['id', maybe(NUMBER, 'undefined')],
  ]),
}

/** The texts of a message in all languages, as a row of a table. */
const rowOf = (p: Printer, texts: readonly string[]): string =>
  texts.map((one) => clean(p, one)).join(CUTS[0])

/** `resolveMessage(value)` */
function resolvedOf(p: Printer, speech: Speech, of: Value | undefined): Code {
  const message = p.fresh('message')
  const value = of ? p.as(of, MESSAGE) : p.refuse(DUORYN.unfinished())
  const ids = new Map(speech.messages)
  // A document has the text itself as its key, behind what tells it from another one with the same words.
  for (const [key, id] of Object.entries(speech.texts))
    if (!ids.has(id)) ids.set(id, key.slice(key.indexOf('\u0004') + 1))
  const rows = [...ids].map(([id, source]) =>
    rowOf(
      p,
      messagesOf(speech, { id, source }).map((entry) => plainOf(partsOf(entry, 0, false))),
    ),
  )
  const table = p.around.table(
    'Map<Int, List<Text>>',
    p.js('js_texts_by', text([...ids.keys()].join(' ')), text(rows.join(CUTS[1]))),
  )
  const keys = p.around.table(
    'Map<Text, Int>',
    p.js(
      'js_places_by',
      tableOf(Object.keys(speech.texts)),
      text(Object.values(speech.texts).join(' ')),
    ),
  )
  const args = [
    table,
    keys,
    ...['id', 'key', 'source'].map((name) => `${message}.${fieldName(name)}`),
  ]
  const code = p.cut(p.js('js_resolved', ...args, language(p)))
  return { code: p.block([`let ${message} = ${value}`], code), type: TEXT }
}

/** A text of a `head`, which may be missing. */
export function headText(p: Printer, code: Code): Code {
  const heads = p.around.speech?.heads
  if (!heads?.size) return code
  if (missing(code.type) && present(code.type).is === 'text')
    return {
      ...code,
      code: p.match(code, (one) => `Some(${headText(p, one).code})`, p.none(TEXT)),
    }
  if (code.type.is !== 'text') return code
  const all = [...heads.values()].map((texts) => rowOf(p, texts))
  const table = p.js('js_lists_by', tableOf([...heads.keys()]), text(all.join(CUTS[1])))
  const texts = p.around.table('Map<Text, List<Text>>', table)
  return { code: p.js('js_in_head', texts, code.code, language(p)), type: TEXT }
}

/** The attribute of an island that says where its texts are, or an empty text. */
export function chunkOf(p: Printer, url: string): string {
  const { speech } = p.around
  const all = (speech?.languages ?? []).map(({ code }) => {
    const chunk = speech?.chunk(url, code)
    return chunk ? ` data-l="${escapeHtml(chunk)}"` : ''
  })
  return inText(p, all).code
}

/* ------------------------------------------------------------ links and languages */

/** A language as `locales` has it. */
const INFO: RecordType = {
  is: 'record',
  name: 'LocaleInfo',
  fields: new Map([
    ['code', TEXT],
    ['name', TEXT],
    ['dir', TEXT],
    ['formatLocale', maybe(TEXT, 'undefined')],
    ['pluralLocale', maybe(TEXT, 'undefined')],
    ['script', maybe(TEXT, 'undefined')],
  ]),
}

function infosOf(p: Printer, speech: Speech, at: number): Code {
  const type = listOf(INFO)
  if (!speech.translated) return { code: p.empty(INFO), type }
  const items = speech.languages.map((language) => {
    const { code, name, dir, formatLocale, pluralLocale, script } = language
    const own = { code, name, dir, formatLocale, pluralLocale, script }
    const fields = Object.entries(own).flatMap(([name, value]) =>
      value === undefined ? [] : [{ name, value: { op: 'text', value } as const }],
    )
    return { spread: false, value: { op: 'record', parts: [{ fields }], at } as const }
  })
  const code = p.as({ op: 'list', items, at }, type)
  return { code: p.around.table(p.typed(type), code), type }
}

/** `l(href, to)`: a link that is written out is worked out for each language by the build. */
function linkOf(p: Printer, speech: Speech, [href, to]: readonly Value[], at: number): Code {
  if (!href) return p.refuse(DUORYN.unfinished(), at)
  if (!speech.translated) return p.value(href)
  if (href.op === 'text' && (!to || to.op === 'text')) {
    const links = (secure: boolean): string[] =>
      speech.languages.map(({ code }) => speech.link(href.value, to?.value, code, secure))
    const all = links(false)
    if (!speech.behindProxy || String(all) === String(links(true))) return inText(p, all)
  }
  if (speech.behindProxy) return p.refuse(DUORYN.linkBehindProxy(), at)
  const link = (code: Code): Code => {
    if (code.type.is === 'nothing') return code
    if (missing(code.type)) {
      const some = p.match(code, (one) => `Some(${link(one).code})`, p.none(TEXT))
      return { ...code, code: some }
    }
    if (code.type.is !== 'text') return p.refuse(DUORYN.asText(typeText(code.type)), at)
    const lang = language(p)
    const known = to && p.value(to)
    if (!known || known.type.is === 'nothing')
      return {
        code: `linkIn(${LANGUAGES}, ${code.code}, ${lang}, ${lang}, "http:", false)`,
        type: TEXT,
      }
    const own = missing(known.type)
      ? p.match(known, (one) => asText(p, one), '""')
      : asText(p, known)
    return { code: `linkNamed(${LANGUAGES}, ${code.code}, ${own}, ${lang}, "http:")`, type: TEXT }
  }
  return link(p.value(href))
}

function formatOf(p: Printer, speech: Speech, [of]: readonly Value[]): Code {
  const formats = speech.languages.map((own) => own.formatLocale ?? own.code)
  if (!of) return inText(p, formats)
  const codes = speech.languages.map(({ code }) => code)
  const names = p.around.table(
    'Map<Text, Text>',
    p.js('js_names_by', listText(codes), listText(formats)),
  )
  const code = there(p, p.value(of))
  if (code.type.is !== 'text') return p.refuse(DUORYN.asText(typeText(code.type)))
  const name = p.fresh('code')
  return {
    code: p.block([`let ${name} = ${code.code}`], `${names}.getOr(${name}, ${name})`),
    type: TEXT,
  }
}

/** The address that `localeRoute(href)` takes apart, which only JavaScript can do with some. */
function routeOf(p: Printer, speech: Speech, of: Value | undefined, part: 'id' | 'path'): string {
  const href = of && there(p, p.value(of))
  if (href?.type.is !== 'text' || !speech.translated) return p.refuse(DUORYN.unfinished())
  return `${p.cut(`routeIn(${LANGUAGES}, ${href.code}, ${language(p)})`)}.${part}`
}

/** What a function of `fyrqo/i18n` gives. */
export function said(p: Printer, value: Spoken): Code {
  p.here = value.at
  const speech = speechOf(p, value.at)
  const { way, of, at } = value
  const codes = speech.languages.map(({ code }) => code)
  switch (way) {
    case 'code':
      return inText(p, codes)
    case 'text':
      return textOf(p, speech, value)
    case 'html': {
      const to = p.fresh('html')
      const lines = p.scoped(() => saidLines(p, value, to))
      return { code: p.block([`var ${to} = ""`, ...lines], to), type: MARKUP }
    }
    case 'plural':
      return pluralOf(p, speech, value)
    case 'resolved':
      return resolvedOf(p, speech, of[0])
    case 'escaped': {
      const own = of[0] && there(p, p.value(of[0]))
      if (own?.type.is !== 'text') return p.refuse(DUORYN.asText(own ? typeText(own.type) : ''), at)
      return { code: p.js('js_escaped', own.code), type: TEXT }
    }
    case 'link':
      return linkOf(p, speech, of, at)
    case 'format':
      return formatOf(p, speech, of)
    case 'headed':
      return of[0] ? headText(p, p.value(of[0])) : p.refuse(DUORYN.unfinished(), at)
    case 'locales':
      return infosOf(p, speech, at)
    case 'published': {
      const infos = infosOf(p, speech, at)
      if (!speech.translated) return infos
      const id = routeOf(p, speech, of[0], 'id')
      const one = p.fresh('one')
      return {
        ...infos,
        code: `languagesOf(${LANGUAGES}, ${id}).map(${one} => ${infos.code}[${one}])`,
      }
    }
    case 'routeId':
    case 'routePath':
      return { code: routeOf(p, speech, of[0], way === 'routeId' ? 'id' : 'path'), type: TEXT }
  }
}
