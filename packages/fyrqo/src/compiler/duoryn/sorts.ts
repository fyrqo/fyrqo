/** Sorts in Duoryn. */
import type { Value } from '../targets/form.ts'
import { missing } from '../targets/types.ts'
import type { Code } from './code.ts'
import { nameIn } from './names.ts'
import { itemsOf, originOf } from './origin.ts'
import type { Printer } from './print.ts'
import { DUORYN } from './rules.ts'
import { statements } from './steps.ts'
import { asText, numeric, there } from './values.ts'

type Of<Op extends Value['op']> = Extract<Value, { op: Op }>

/** `[...items].sort((a, b) => a.price - b.price)`. Each sort leaves what is equal in its order, so the first key is last. */
export function sort(p: Printer, { of, keys, at }: Of<'sort'>): Code {
  const list = there(p, p.value(of))
  p.here = at
  const { type } = list
  if (type.is === 'unclear') p.refuse(DUORYN.type(type.what))
  if (type.is !== 'list') return p.refuse(DUORYN.method('sort'))
  // `sort` puts what is `undefined` last, without asking the comparison.
  if (!keys || missing(type.of)) return p.refuse(DUORYN.sortOrder())
  if (keys === 'text') {
    if (type.of.is === 'text') return { code: p.js('js_sorted', list.code), type, own: true }
    if (type.of.is !== 'number') return p.refuse(DUORYN.sortOrder())
    const one = p.fresh('item')
    const by = p.js('js_text_key', asText(p, { code: one, type: type.of }))
    return { code: `${list.code}.sortedBy(${one} => ${by})`, type, own: true }
  }
  const from = keys.at(-1)?.turned ? `${list.code}.reversed()` : list.code
  const code = [...keys]
    .reverse()
    .reduce((sorted, { item, takes, value, descending, compared }) => {
      const name = p.fresh(nameIn(takes, item, 'item'))
      const { risks } = p
      let isText = false
      const key = p.scoped(() => {
        p.hold(item, { code: name, type: type.of, ...originOf(list) })
        const before = statements(p, takes)
        const own = there(p, p.value(value))
        isText = compared && own.type.is === 'text'
        if (isText) return p.block(before, p.js('js_text_key', own.code))
        const by = numeric(p, own)
        // Without a `-0`, which equals `0` in JavaScript.
        return p.block(before, `(${descending ? `(-${by})` : by} + 0.0)`)
      })
      // How often JavaScript asks for it, and whether it does at all, depends on the engine.
      if (p.risks > risks) p.refuse(DUORYN.sortOrder(), at)
      // Items that are the same stay as they were.
      return isText && descending
        ? `${sorted}.reversed().sortedBy(${name} => ${key}).reversed()`
        : `${sorted}.sortedBy(${name} => ${key})`
    }, from)
  return { code, type, ...itemsOf(list) }
}
