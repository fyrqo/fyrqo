/** `URL` in Duoryn: the address of the request, and those that the code makes. */

import type { Step } from '../targets/form.ts'
import { ADDRESS, FLAG, SEARCH, TEXT, typeText } from '../targets/types.ts'
import type { Code } from './code.ts'
import type { Printer } from './print.ts'
import { queryChange } from './queries.ts'
import { DUORYN } from './rules.ts'
import { asText, type Of, there } from './values.ts'

/** What the address of a request is made of besides its path. */
const ASKED = {
  search: () => 'askedSearch()',
  href: (of: string) => `askedHref(${of})`,
  origin: (of: string) => `${of}.site`,
  protocol: (of: string) => `askedProtocol(${of})`,
  host: (of: string) => `askedHost(${of})`,
  hostname: (of: string) => `askedHost(${of}).split(":")[0]`,
  port: (of: string) => `askedPort(${of})`,
} as const

type AskedPart = keyof typeof ASKED

export const isAddress = (part: string): part is AskedPart => Object.hasOwn(ASKED, part)

/** A part of the request's own address, of which `of` is the record. */
export const askedPart = (part: AskedPart, of: string): string => ASKED[part](of)

/** Whether some code asks where a request was sent: the main has to find that then. */
export const asksSite = (code: string): boolean =>
  /\basked(?:Host|Href|Port|Protocol)\(|\.site\b/.test(code)

const made = (code: string): Code => ({ code, type: ADDRESS, made: true, own: true })

/** `on` as a value: what a function gets for it, and what may change. */
export function addressValue(p: Printer, { code, live, raw }: Code): string {
  if (!live) return code
  p.around.helpers.add('js_address')
  const path = raw ? p.cut('askedRaw()') : `${code}.path`
  return `JsAddress { origin: ${code}.site, path: ${path}, search: askedSearch(), hash: "" }`
}

/** `new URL(from, base)` and `URL.canParse(from, base)` */
export function address(p: Printer, { from, base, asks, at }: Of<'address'>): Code {
  const given = [from, ...(base ? [base] : [])].map((value) => there(p, p.value(value)))
  p.here = at
  const [first, behind] = given
  if (!first) return p.refuse(DUORYN.builtin('new URL()'))
  for (const { type } of given)
    if (type.is !== 'text' && type.is !== 'address') p.refuse(DUORYN.asText(typeText(type)))
  if (first.type.is === 'address' && !asks) return made(addressValue(p, first))
  const read = (text: Code, on: string): string =>
    text.type.is === 'address'
      ? addressValue(p, text)
      : p.cut(p.js('js_address_read', text.code, on))
  p.around.helpers.add('js_address')
  const on = behind ? `Some(${read(behind, 'None<JsAddress>()')})` : 'None<JsAddress>()'
  const code = read(first, on)
  if (!asks) return made(code)
  // What is no address for it may be one for JavaScript, which then says so.
  return { code: p.block([`let _ = ${code}`], 'true'), type: FLAG }
}

/** `url.pathname` and `url.searchParams` */
export function addressPart(p: Printer, on: Code, name: string): Code {
  const text = (code: string): Code => ({ code, type: TEXT })
  if (name === 'searchParams') {
    if (on.live) return { code: on.code, type: SEARCH, live: true }
    return { code: p.js('js_query', `${on.code}.search`), type: SEARCH, made: true, own: true }
  }
  if (!on.live) {
    switch (name) {
      case 'pathname':
        return text(`${on.code}.path`)
      case 'origin':
        return text(`${on.code}.origin`)
      case 'search':
      case 'hash':
        return text(p.js('js_address_mark', `${on.code}.${name}`))
      case 'href':
        return text(p.js('js_address_text', on.code))
      case 'protocol':
      case 'host':
      case 'hostname':
      case 'port':
        return text(p.js(`js_address_${name}`, `${on.code}.origin`))
      default:
        return p.refuse(DUORYN.method(name))
    }
  }
  if (name === 'hash') return text(p.after(on.code, '""'))
  if (on.raw && name === 'href') return text(p.js('js_address_text', addressValue(p, on)))
  if (name === 'pathname')
    return text(on.raw ? p.after(on.code, p.cut('askedRaw()')) : `${on.code}.path`)
  return isAddress(name) ? text(askedPart(name, on.code)) : p.refuse(DUORYN.method(name))
}

export const hrefOf = (p: Printer, on: Code): string => addressPart(p, on, 'href').code

const SETS = { hash: 'js_address_hash', pathname: 'js_address_path', search: 'js_address_search' }

/** `url.search = text` */
export function addressSet(p: Printer, on: string, name: unknown, value: Code): string[] {
  if (name !== 'hash' && name !== 'pathname' && name !== 'search')
    return p.refuse(DUORYN.method(String(name)))
  const helper = SETS[name]
  const said = asText(p, there(p, value))
  if (helper === 'js_address_path') return [`${on}.path = ${p.cut(p.js(helper, said))}`]
  const code = p.js(helper === 'js_address_hash' ? 'js_address_hash' : 'js_address_search', said)
  return [`${on}.${name} = ${p.cut(code)}`]
}

/** `url.searchParams.set('page', next)` */
export function addressChange(
  p: Printer,
  on: string,
  step: Extract<Step, { op: 'enter' }>,
): string[] {
  const all = p.fresh('query')
  const text = p.js('js_query_text', all)
  return [
    `var ${all} = ${p.js('js_query', `${on}.search`)}`,
    ...queryChange(p, all, step),
    `${on}.search = if ${all}.len == 0 { "" } else { "?" + ${text} }`,
  ]
}
