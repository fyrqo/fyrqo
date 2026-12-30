/** The functions that `classes.ts` made of the classes of an app, for the code that calls them. */
import { asNodes } from '../ast.ts'
import type { MethodOf, OwnFn } from '../rust/methods-of.ts'
import type { Method } from '../targets/checker.ts'
import { madeName, methodName } from './classes.ts'
import type { Found, Source } from './links.ts'

/** The one name that a function has in the form. */
type PathOf = (found: Found) => string
/** Which parameters of the function at an offset are the context of a request. */
type Contexts = (source: Source, at: number) => ReadonlySet<number>

function functionAt(found: Found, pathOf: PathOf, contexts: Contexts): OwnFn | undefined {
  const fn = found.in.scan.functions.get(found.name)
  if (!fn) return undefined
  const context = contexts(found.in, fn.at)
  const params = asNodes(fn.node.params).length - context.size
  return { kind: 'fn', path: pathOf(found), async: fn.node.async === true, context, params }
}

/** What makes an instance of the class `found`. */
export const makerOf = (found: Found, pathOf: PathOf, contexts: Contexts): OwnFn | undefined =>
  functionAt({ ...found, name: madeName(found.name) }, pathOf, contexts)

/** The function of a method. `source`: the file with its class. */
export function methodIn(
  source: Source,
  { of, name, is }: Method,
  pathOf: PathOf,
  contexts: Contexts,
): MethodOf | undefined {
  const fn = functionAt({ in: source, name: methodName(of, name) }, pathOf, contexts)
  if (!fn || is === 'static') return fn && { fn, is }
  // The instance is given apart from the arguments.
  const context = new Set([...(fn.context ?? [])].map((i) => i - 1))
  return { fn: { ...fn, params: fn.params - 1, context }, is }
}
