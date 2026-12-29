/**
 * Where a value comes from. Duoryn passes copies, and JavaScript the same object: who asks `f(x) === x`, or changes what
 * `f` gave, sees which of the two it was. And an object from outside may have more fields than its type.
 */
import type { Type } from '../targets/types.ts'
import type { Code } from './code.ts'

const holds = (type: Type, isIt: (type: Type) => boolean): boolean =>
  isIt(type) || ('of' in type && holds(type.of, isIt))

/** Whether there is an object in it, whose fields are more than its type may say. */
export const holdsRecord = (type: Type): boolean =>
  holds(type, ({ is }) => /^(record|unclear)$/.test(is))
/** Whether there is something in it that has names in JSON. */
export const holdsNames = (type: Type): boolean =>
  holds(type, ({ is }) => /^(record|table|unclear)$/.test(is))
export const holdsDate = (type: Type): boolean => holds(type, ({ is }) => is === 'date')
/** Whether the address of the request may be in it. */
export const holdsAddress = (type: Type): boolean =>
  holds(type, ({ is }) => is === 'address' || is === 'search')
const holdsObject = (type: Type): boolean =>
  holds(type, ({ is }) => /^(record|list|table|unclear)$/.test(is))

/** Whether the compiled code made every object in the value, so that it has the fields of its type alone. */
export const made = ({ type, made = false }: Code): boolean => made || !holdsRecord(type)

/** Whether nobody else has the value or an object or a list in it. */
export const own = ({ type, own = false }: Code): boolean => own || !holdsObject(type)

type Origin = Required<Pick<Code, 'made' | 'own'>>

/** What is made of these, or is one of them. */
export const originOf = (...codes: readonly Code[]): Origin => ({
  made: codes.every(made),
  own: codes.every(own),
})

/** A new list with items of `list`. */
export const itemsOf = (list: Code): Origin => {
  const items = list.type.is === 'list' ? list.type.of : list.type
  return { made: made(list), own: own(list) || !holdsObject(items) }
}
