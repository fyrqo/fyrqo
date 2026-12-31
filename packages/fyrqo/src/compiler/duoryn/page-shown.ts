import { JSON_TEXT, missing, PART, present, TEXT, typeText } from '../targets/types.ts'
import type { Code } from './code.ts'
import { jsonOfFields } from './json.ts'
import { child, closing, later, opening } from './markup.ts'
import { originOf } from './origin.ts'
import type { Printer } from './print.ts'
import { fieldName } from './record-types.ts'
import { REQUEST } from './request.ts'
import { DUORYN } from './rules.ts'
import { headText } from './speech.ts'
import { statements } from './steps.ts'
import { literal, type Of } from './values.ts'

/** What a page or a layout adds to the page. Its request may set headers in the loader, which the answer has to know. */
export function part(p: Printer, { data, loader, head, shown, island, at }: Of<'part'>): Code {
  const lines: string[] = []
  if (loader) {
    const gives = p.around.types.signature(loader.at)?.gives
    if (!gives || gives.is === 'unclear')
      return p.refuse(DUORYN.type(gives?.what ?? 'a function with several forms'), loader.at)
    const name = p.fresh('data')
    const { takes, gives: given } = loader.value
    const code = p.scoped((): Code => {
      const before = statements(p, takes)
      const value = p.value(given, gives)
      const code = p.fitted(value, gives)
      return { ...originOf(value, code), code: p.block(before, code.code), type: gives }
    })
    lines.push(`let ${name} = ${code.code}`)
    p.hold(data, { ...code, code: name })
  }
  const fields = ['title: None<Text>()', 'description: None<Text>()', 'meta: ""', 'links: ""']
  if (head) {
    const name = p.fresh('head')
    const { marks } = p
    p.scoped(() => {
      // Nothing in the head is brought to life.
      p.marks = false
      const before = statements(p, head.takes)
      const code = p.value(head.gives)
      if (code.type.is !== 'record') return p.refuse(DUORYN.asText(typeText(code.type)))
      const said = [...before, `let ${name} = ${code.code}`]
      lines.push(...(p.around.slashed ? ofSlashed(p, said) : said))
      for (const [i, key] of ['title', 'description', 'meta', 'links'].entries()) {
        const type = code.type.fields.get(key)
        if (type) {
          const said = { code: `${name}.${fieldName(key)}`, type }
          fields[i] = `${key}: ${headField(p, i < 2 ? headText(p, said) : said, i < 2)}`
        }
      }
    })
    p.marks = marks
  }
  const to = p.fresh('html')
  const [open, close] = island
    ? pageIsland(p, island, loader && dataOf(p.held(data)), at)
    : ['""', []]
  lines.push(
    `var ${to} = ${open}`,
    ...p.scoped(() => [...statements(p, shown.takes), ...child(p, shown.gives, 'inside', to)]),
    ...close.map((html) => `${to} += ${html}`),
    ...(island && !island.apart && p.around.images ? [`${to} = ${later(p, to)}`] : []),
  )
  const given = p.sent ?? 'nothingGiven()'
  return {
    code: p.block(lines, `Shown { ${fields.join(', ')}, html: ${to}, given: ${given} }`),
    type: PART,
    made: true,
    own: true,
  }
}

/** A text in the code, or the request. */
const TEXT_OR_REQUEST = new RegExp(String.raw`"(?:\\.|[^"\\])*"|\b${REQUEST}\b`, 'g')

/** The `lines` of a `head` where addresses end with a slash. Duoryn has no second variable with the name of another. */
function ofSlashed(p: Printer, lines: readonly string[]): string[] {
  const name = p.fresh('slashed')
  const own = lines.map((line) =>
    line.replace(TEXT_OR_REQUEST, (found) => (found === REQUEST ? name : found)),
  )
  const asks = own.some((line, i) => line !== lines[i])
  return asks ? [`let ${name} = withItsSlash(${REQUEST})`, ...own] : own
}

/** What a loader gave, unless it always ends another way. */
const dataOf = (data: Code): Code | undefined =>
  data.type.is === 'never' || data.type.is === 'nothing' ? undefined : data

/** What stands around a page that is an island itself: it has what every page is given. */
function pageIsland(
  p: Printer,
  { name, file, apart, sent }: NonNullable<Of<'part'>['island']>,
  data: Code | undefined,
  at: number,
): [string, string[]] {
  const url = p.around.urlOf(file) ?? p.refuse(DUORYN.pagePart('A page that is an island'), at)
  const props = jsonOfFields(p, [
    ['params', { code: `paramsJson(${REQUEST})`, type: JSON_TEXT }],
    // The browser gives a page that only it draws its own address.
    ...(apart ? [] : [['url', { code: `askedHref(${REQUEST})`, type: TEXT }] as const]),
    ...(data ? [['data', data] as const] : []),
  ])
  const open = literal(p, opening(url, name))
  const all = sent === undefined ? props : `withForm(${props}, ${p.held(sent).code})`
  return [
    [
      open,
      p.js('js_html', all),
      ...closing(p, url),
      literal(p, ` data-s="load" data-u${apart ? '' : '="1"'}>`),
    ].join(' + '),
    ['"</fyrqo-island>"'],
  ]
}

/** A field of what `head` gives. `text`: a text that may be missing, and not elements. */
function headField(p: Printer, code: Code, text: boolean): string {
  const { type } = code
  if (!text) return type.is === 'markup' ? code.code : p.refuse(DUORYN.headList())
  if (present(type).is !== 'text' || missing(type) === 'null' || missing(type) === 'either')
    return type.is === 'nothing' && type.empty === 'undefined'
      ? 'None<Text>()'
      : p.refuse(DUORYN.asText(typeText(type)))
  return missing(type) ? code.code : `Some(${code.code})`
}
