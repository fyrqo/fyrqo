/**
 * `title.normalize('NFD').replace(/[\u0300-\u036f]/g, '')`, a text without accents, as the address of a page needs it.
 * The program has no tables for what `normalize()` alone gives, but this pair is one step in Duoryn.
 */
import type { AnyNode } from '../ast.ts'
import { literal } from '../rust/nodes.ts'
import { called, made, member, methodCall } from '../targets/made.ts'

/** What stands for the pair, as a form of `normalize()`. JavaScript has none of this name. */
export const WITHOUT_MARKS = 'without marks'

/** The marks above and below letters, as code names them. All three are the same for the letters of `js_without_marks`. */
const MARKS = /^(\[(\\u0300|\u0300)-(\\u036[fF]|\u036f)\]|\\p\{(M|Mn|Mark|Nonspacing_Mark)\})\+?$/

export function withoutMarks(node: AnyNode): AnyNode | undefined {
  const call = methodCall(node)
  const [marks, none, more] = call?.args ?? []
  if (!call || !/^replace(All)?$/.test(call.name) || !marks || !none || more) return undefined
  const regex =
    marks.type === 'Literal' && typeof marks.regex === 'object' ? { ...marks.regex } : {}
  const { pattern, flags }: { pattern?: unknown; flags?: unknown } = regex
  if (!MARKS.test(String(pattern)) || !/^g[iuv]*$/.test([...String(flags)].sort().join('')))
    return undefined
  const parts = methodCall(call.on)
  const [form, other] = parts?.args ?? []
  if (parts?.name !== 'normalize' || !form || other || literal(form)?.value !== 'NFD')
    return undefined
  if (literal(none)?.value !== '') return undefined
  const plain = made(form, { type: 'Literal', value: WITHOUT_MARKS, raw: `'${WITHOUT_MARKS}'` })
  return called(node, member(node, parts.on, 'normalize'), [plain])
}
