/** Other names for a part of an object, which the code behind them changes where it is. */

import type { Step } from '../targets/form.ts'
import type { View } from '../targets/view.ts'
import type { Code, Loop } from './code.ts'
import { reached } from './parts.ts'
import type { Printer } from './print.ts'
import { DUORYN } from './rules.ts'
import { braces, looped, statements } from './steps.ts'
import { wholeNumber } from './whole.ts'

/** A loop that changes the items where they are: `for (const line of order.lines) line.total = line.price * line.count`. */
export function loopIn(p: Printer, step: Extract<Step, { op: 'loop' }>, view: View): string[] {
  const { helpers, takes } = step
  p.here = step.at
  const { lines, on } = reached(p, view.place, view.through)
  if (on.type.is !== 'list') return p.refuse(DUORYN.computedField(), step.at)
  const item: Code = { ...on, type: on.type.of }
  const index = p.fresh('at')
  const loop: Loop = { label: step.label, callback: helpers.index !== undefined }
  const body = p.scoped(() => {
    p.hold(view.name, { ...item, code: `${on.code}[${index}]` })
    if (helpers.index) p.hold(helpers.index, wholeNumber(index))
    return p.within(loop, () => [...statements(p, takes), ...statements(p, step.steps)])
  })
  return [...lines, ...looped(p, loop, [`for ${index} in 0..${on.code}.len ${braces(body)}`])]
}

/** `const row = rows[i]`: what the name means is where it is. */
export function named(p: Printer, { name, place, through }: View, at: number): readonly string[] {
  p.here = at
  const { lines, on } = reached(p, place, through)
  p.hold(name, on)
  return lines
}
