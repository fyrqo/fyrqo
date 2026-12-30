/** The functions that `classes.ts` made of the classes of an app, for the code that calls them. */
import { asNodes } from '../ast.ts'
import type { MethodOf, OwnFn } from '../rust/methods-of.ts'
import { answersTaken } from '../rust/web-objects.ts'
import type { Contexts, Method } from '../targets/checker.ts'
import { madeName, methodName } from '../targets/classes.ts'
import type { Found, Source } from './links.ts'

/** The one name that a function has in the form. */
type PathOf = (found: Found) => string
/** Which parameters of the function at an offset are the context of a request. */
type ContextsOf = (source: Source, at: number) => Contexts

function functionAt(found: Found, pathOf: PathOf, contexts: ContextsOf): OwnFn | undefined {
  const fn = found.in.scan.functions.get(found.name)
  if (!fn) return undefined
  const context = contexts(found.in, fn.at)
  const params = asNodes(fn.node.params).length - context.size
  const how = { async: fn.node.async === true, hasThis: fn.node.hasThis === true }
  return { kind: 'fn', path: pathOf(found), ...how, context, params, takes: answersTaken(fn.node) }
}

/** What makes an instance of the class `found`. */
export const makerOf = (found: Found, pathOf: PathOf, contexts: ContextsOf): OwnFn | undefined =>
  functionAt({ ...found, name: madeName(found.name) }, pathOf, contexts)

/** The function `names` of an object at the top of a file (`objects.ts`): `['find']` for `users.find`. */
export const memberOf =
  (found: Found, pathOf: PathOf, contexts: ContextsOf) =>
  (names: readonly string[]): OwnFn | undefined =>
    functionAt({ ...found, name: names.reduce(methodName, found.name) }, pathOf, contexts)

/** The function of a method. `source`: the file with its class. */
export function methodIn(
  source: Source,
  { of, name, is }: Method,
  pathOf: PathOf,
  contexts: ContextsOf,
): MethodOf | undefined {
  const fn = functionAt({ in: source, name: methodName(of, name) }, pathOf, contexts)
  if (!fn || is === 'static') return fn && { fn, is }
  // The instance is given apart from the arguments.
  const context = new Map([...(fn.context ?? [])].map(([i, part]) => [i - 1, part]))
  return { fn: { ...fn, params: fn.params - 1, context }, is }
}
