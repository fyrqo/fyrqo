/** `paginate({ items, cursor, limit })`: a part of a list, with the address of the next one in its `Link` header. */

import { PLAIN_JSON } from '../rust/request.ts'
import { held } from '../targets/form.ts'
import { ANSWER, maybe, TEXT } from '../targets/types.ts'
import type { Paged } from '../targets/web.ts'
import { addressValue } from './addresses.ts'
import type { Code } from './code.ts'
import { json } from './json.ts'
import { text } from './names.ts'
import type { Printer } from './print.ts'
import { REQUEST } from './request.ts'
import { DUORYN } from './rules.ts'
import { numeric } from './values.ts'

export function paged(p: Printer, { items, cursor, limit, at }: Paged): Code {
  p.here = at
  const all = p.value(items)
  if (all.type.is !== 'list')
    return p.refuse(DUORYN.builtin('paginate() of something else than a list'))
  const [list, next, most, link] = ['items', 'next', 'most', 'link'].map((name) => p.fresh(name))
  if (!list || !next) return p.refuse(DUORYN.unfinished())
  const type = maybe(TEXT, 'null')
  const lines = [
    p.bound(list, all),
    p.bound(next, { code: p.fit(p.value(cursor), type), type }),
    `let ${most} = ${numeric(p, p.value(limit))}`,
  ]
  const url = addressValue(p, { code: REQUEST, type: TEXT, live: true, raw: true })
  // JavaScript has an error for a limit that is none.
  const asked = p.cut(p.js('js_next_page', url, next, `${most}`, `${list}.len`, text(PLAIN_JSON)))
  p.hold(list, { ...all, code: list })
  p.hold(next, { code: next, type })
  const fields = [
    { name: 'items', value: held(list) },
    { name: 'next', value: held(next) },
  ]
  const body = json(p, p.shown({ op: 'record', parts: [{ fields }], at })).code
  const names = `["content-type", "link"].slice(0, ${link}.len)`
  const sent = p.risky(`withHeaders(textAnswer(200, ${body}), ${names}, ${link})`)
  const code = p.block([...lines, `let ${link} = ${asked}`], sent)
  return { code, type: ANSWER, made: true, own: true }
}
