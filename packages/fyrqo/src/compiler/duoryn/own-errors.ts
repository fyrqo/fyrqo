/**
 * `class NotFound extends Error { … }`: an error of the app. What is thrown is a text (`errors.ts`), so an own one has
 * the name of its class and its fields before its message. A class that does more than that stays JavaScript.
 */
import type { Node } from '../rust/emit.ts'
import type { Failing } from '../rust/own-errors.ts'
import { MADE, MESSAGE, type OwnError, ownErrorOf } from '../targets/error-classes.ts'
import type { Fn } from '../targets/form.ts'
import { ERROR, maybe, TEXT, type Type } from '../targets/types.ts'
import { type Found, isFound, linkOf, type Source } from './links.ts'
import type { Item } from './scan.ts'

/** The types of what the function that makes the text of an error takes. */
export const madeTypes = (make: Node, typeAt: (at: number) => Type): Type[] =>
  make.params.map((param: Node) => {
    const { name, start } = param.type === 'AssignmentPattern' ? param.left : param
    return name === MESSAGE ? maybe(TEXT, 'undefined') : typeAt(start)
  })

/** The class `item` of a file. */
export function ownErrorIn({ scan }: Source, { node }: Item): OwnError | undefined {
  const all = [scan.imports, scan.functions, scan.constants, scan.lets, scan.others]
  return ownErrorOf(node, !all.some((names) => names.has('Error')))
}

/** What the class `found` is to code that throws and tests its errors. `seen`: the classes that extend it. */
export function failingOf(
  found: Found,
  pathOf: (found: Found) => string,
  seen: readonly string[] = [],
): Failing | undefined {
  const { in: source, name } = found
  const path = pathOf(found)
  const item = source.scan.classes.get(name)
  const own = item && !seen.includes(path) ? ownErrorIn(source, item) : undefined
  if (!own) return undefined
  const { above, label, make } = own
  const link = source.scan.imports.has(above) ? linkOf(source, above) : { in: source, name: above }
  const over =
    above !== 'Error' && link && isFound(link)
      ? failingOf(link, pathOf, [...seen, path])
      : undefined
  if (above !== 'Error' && !over) return undefined
  return {
    label: label ?? over?.label ?? 'Error',
    marks: [path, ...(over?.marks ?? [])],
    make: make ? { path: path + MADE, params: make.params.length } : over?.make,
  }
}

/** Whether something in a function asks for the class of an error. */
const testsErrors = (form: unknown): boolean =>
  typeof form === 'object' &&
  form !== null &&
  (/^is(Own|Error)$/.test(String(Reflect.get(form, 'op'))) || Object.values(form).some(testsErrors))

/**
 * The types of the parameters of a function such as `(e: unknown) => e instanceof NotFound`: TypeScript has `unknown` for
 * what a `catch` gives.
 */
export const withErrors = (fn: Fn, types: readonly Type[]): readonly Type[] =>
  types.some(({ is }) => is === 'unclear') && testsErrors(fn)
    ? types.map((type) => (type.is === 'unclear' && type.what === '`unknown`' ? ERROR : type))
    : types
