/** Functions of JavaScript for texts that Duoryn has under other names, or needs a helper for. */
import { maybe, NUMBER, TEXT, typeText } from '../targets/types.ts'
import type { Code } from './code.ts'
import { json } from './json.ts'
import type { Printer } from './print.ts'
import { DUORYN } from './rules.ts'
import { asText, numeric, type Of, there } from './values.ts'

const HELPERS = {
  atob: 'js_atob',
  btoa: 'js_btoa',
  decodeURIComponent: 'js_uri_read',
} as const

export function texts(p: Printer, { way, args, at }: Of<'texts'>): Code {
  const [value, second] = args
  if (!value) return p.refuse(DUORYN.builtin(`${way}()`), at)
  const on = way === 'indented' ? p.shown(value) : p.value(value)
  p.here = at
  if (way === 'indented') {
    const by = second ? p.value(second).code : '""'
    return { code: p.js('js_indented', json(p, on).code, by), type: TEXT }
  }
  if (way !== 'charCodeAt' && way !== 'codePointAt')
    return { code: p.cut(p.js(HELPERS[way], asText(p, on))), type: TEXT }
  there(p, on)
  if (on.type.is !== 'text') return p.refuse(DUORYN.type(`${typeText(on.type)} with \`${way}()\``))
  const place = second ? numeric(p, p.value(second)) : '0.0'
  if (way === 'charCodeAt') return { code: p.js('js_code_at', on.code, place), type: NUMBER }
  return { code: p.js('js_point_at', on.code, place), type: maybe(NUMBER, 'undefined') }
}
