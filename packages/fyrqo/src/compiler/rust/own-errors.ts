/** The errors of the app's own classes in the form, which only a target with types has. */
import type { Failure, Value } from '../targets/form.ts'
import type { Node, Scope } from './emit.ts'

/** The function that `duoryn/own-errors.ts` calls for the text of an error, and the one of the class above. */
export const CARRIES = '+carries'
export const ABOVE = '+above'

/** A class of errors, for the code that throws and tests them. */
export interface Failing {
  /** `error.name` */
  readonly label: string
  /** What stands for the class in the text of an error, and for each one above it. */
  readonly marks: readonly string[]
  /** The function that makes the text, and how many arguments it takes. `undefined`: `HttpError`. */
  readonly make: { readonly path: string; readonly params: number } | undefined
}

/** `HttpError` of `fyrqo/server`, which `error()` throws. */
export const HTTP_ERROR: Failing = { label: 'Error', marks: [], make: undefined }

/** The classes of errors that JavaScript has beside `Error`, each of which stands for itself in the text of an error. */
const BUILT_IN = /^(Eval|Range|Reference|Syntax|Type|URI)Error$/
export const isBuiltInError = (name: unknown, scope: Scope): name is string =>
  typeof name === 'string' && BUILT_IN.test(name) && !scope.get(name)

/** `new RangeError('…')`, thrown. */
export function builtInFailure(em: Walk, e: Node, name: string, scope: Scope): Failure {
  const [first] = em.args(e, scope)
  const text: Value = { op: 'carries', names: [], values: [], first, above: false, at: e.start }
  return { is: 'own', label: name, marks: [name], text }
}

interface Walk {
  args(e: Node, scope: Scope): Value[]
  ownCall(
    e: Node,
    fn: { kind: 'fn'; path: string; async: boolean; params: number },
    scope: Scope,
  ): Value
}

/** `new NotFound(id)`, thrown. */
export function ownFailure(em: Walk, e: Node, of: Failing, scope: Scope): Failure | undefined {
  if (e.type !== 'NewExpression') return undefined
  if (!of.make) {
    const [status, value] = em.args(e, scope)
    return { is: 'answer', status, text: { value, sure: false, or: '' } }
  }
  const text = em.ownCall(e, { kind: 'fn', async: false, ...of.make }, scope)
  return { is: 'own', label: of.label, marks: of.marks, text }
}

/** What the function of a class gives. */
export function carried(em: Walk, e: Node, scope: Scope): Value {
  const all = em.args(e, scope)
  const first = e.says ? all[0] : undefined
  const values = e.says ? all.slice(1) : all
  return { op: 'carries', names: e.names, values, first, above: e.above === true, at: e.start }
}
