/** Whether code of the form always shows something, and never nothing at all: `null`, `false` or an empty text. */
import type { Fn, Step, Value } from '../targets/form.ts'

/** The values that a function returns, also in its callbacks. */
function returned(form: unknown): Value[] {
  if (typeof form !== 'object' || form === null) return []
  return isReturn(form) ? [form.value] : Object.values(form).flatMap(returned)
}

const isReturn = (form: object): form is Extract<Step, { op: 'return' }> =>
  Reflect.get(form, 'op') === 'return'

/** `find`: the function of a path. */
export function draws(
  value: Value,
  find: (path: string) => Fn | undefined,
  around: readonly string[] = [],
): boolean {
  if (value.op === 'text') return value.value !== ''
  // Several children are a list, which is something even when each of them is nothing.
  if (value.op === 'list') return value.items.length > 1
  if (value.op === 'markup' || value.op === 'island') return true
  if (value.op === 'choice')
    return draws(value.then, find, around) && draws(value.otherwise, find, around)
  if (value.op !== 'component' || around.includes(value.to)) return false
  const does = find(value.to)?.body.does
  if (!does) return false
  const all = 'gives' in does ? [does.gives] : returned(does.steps)
  return all.length > 0 && all.every((one) => draws(one, find, [...around, value.to]))
}
