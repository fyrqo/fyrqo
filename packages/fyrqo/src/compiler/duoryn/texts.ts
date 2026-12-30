/** Functions of JavaScript for texts that Duoryn has under other names, or needs a helper for. */
import { listOf, maybe, NUMBER, TEXT, typeText } from '../targets/types.ts'
import type { Code } from './code.ts'
import { json } from './json.ts'
import type { Printer } from './print.ts'
import { DUORYN } from './rules.ts'
import { asText, numeric, type Of, there } from './values.ts'

const HELPERS = {
  atob: 'js_atob',
  btoa: 'js_btoa',
  decodeURI: 'js_uri_unread',
  decodeURIComponent: 'js_uri_read',
} as const
const isHelped = (way: string): way is keyof typeof HELPERS => way in HELPERS

export function texts(p: Printer, { way, args, at }: Of<'texts'>): Code {
  const [value, second] = args
  if (!value) return p.refuse(DUORYN.builtin(`${way}()`), at)
  const on = way === 'indented' ? p.shown(value) : p.value(value)
  p.here = at
  if (way === 'indented') {
    const by = second ? p.value(second).code : '""'
    return { code: p.js('js_indented', json(p, on).code, by), type: TEXT }
  }
  if (way === 'fromCharCode') {
    const units = p.fit(on, listOf(NUMBER))
    return { code: p.cut(p.js('js_from_units', units)), type: TEXT }
  }
  if (way === 'encodeURI') return { code: p.js('js_uri_whole', asText(p, on)), type: TEXT }
  if (isHelped(way)) return { code: p.cut(p.js(HELPERS[way], asText(p, on))), type: TEXT }
  there(p, on)
  if (on.type.is !== 'text') return p.refuse(DUORYN.type(`${typeText(on.type)} with \`${way}()\``))
  if (way === 'plain') return { code: p.cut(p.js('js_without_marks', on.code)), type: TEXT }
  if (way === 'normalize') return { code: p.cut(p.js('js_normal', on.code)), type: TEXT }
  const place = second ? numeric(p, p.value(second)) : '0.0'
  if (way === 'charCodeAt') return { code: p.js('js_code_at', on.code, place), type: NUMBER }
  return { code: p.js('js_point_at', on.code, place), type: maybe(NUMBER, 'undefined') }
}
