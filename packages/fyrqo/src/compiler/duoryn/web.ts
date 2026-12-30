/** Objects that JavaScript has from the web platform, which code of a server makes itself. */

import { ADDRESS, listOf, nothing, TEXT, type Type } from '../targets/types.ts'
import type { WebValue } from '../targets/web.ts'
import { address } from './addresses.ts'
import { audited } from './audit.ts'
import { bytes } from './bytes.ts'
import type { Code } from './code.ts'
import { headersOf } from './headers.ts'
import { grouped } from './keyed.ts'
import { paged } from './paged.ts'
import type { Printer } from './print.ts'
import { queried } from './queries.ts'
import { REQUEST } from './request.ts'
import { DUORYN } from './rules.ts'
import { numeric } from './values.ts'

export function web(p: Printer, value: WebValue, want: Type | undefined): Code {
  switch (value.op) {
    case 'grouped':
      return grouped(p, value, want)
    case 'query':
      return queried(p, value)
    case 'asked':
      return { code: REQUEST, type: ADDRESS, live: true, raw: true }
    case 'address':
      return address(p, value)
    case 'audit':
      return audited(p, value)
    case 'paged':
      return paged(p, value)
    case 'headers':
      return headersOf(p, value)
    case 'bytes':
      return bytes(p, value)
    case 'randomId':
      p.here = value.at
      if (!p.around.outside || !p.gives) p.refuse(DUORYN.builtin('crypto.randomUUID() here'))
      return { code: p.js('js_uuid'), type: TEXT, plain: true }
    case 'places': {
      const count = numeric(p, p.value(value.count))
      const type = listOf(nothing('undefined'))
      return { code: p.cut(p.js('js_places_of', count)), type, made: true, own: true }
    }
  }
}
