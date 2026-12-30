/**
 * `class NotFound extends Error { … }`: an error of the app. What is thrown is a text (`errors.ts`), so an own one has
 * the name of its class and its fields before its message. A class that does more than that stays JavaScript.
 */
import { type AnyNode, asNode, asNodes, unwrapTs } from '../ast.ts'
import type { Node } from '../rust/emit.ts'
import { ABOVE, CARRIES, type Failing } from '../rust/own-errors.ts'
import type { Fn } from '../targets/form.ts'
import { called, made, NOWHERE, named } from '../targets/made.ts'
import { ERROR, maybe, TEXT, type Type } from '../targets/types.ts'
import { type Found, isFound, linkOf, type Source } from './links.ts'
import { type Item, nameOf } from './scan.ts'

/** What the name of a class has behind it for the function that makes the text of its errors. */
export const MADE = '+made'

/** The message, where the class has no constructor. */
const MESSAGE = '__message'

/** A class of errors as the file has it. */
export interface OwnError {
  /** The class that it extends, a name of the file. */
  readonly above: string
  /** What `error.name` is. `undefined`: that of the class above. */
  readonly label: string | undefined
  /** The function that gives the fields and the message. `undefined`: that of the class above does. */
  readonly make: Node | undefined
}

const textOf = (node: unknown): string | undefined => {
  const value = asNode(node)
  const is = value && unwrapTs(value).value
  return typeof is === 'string' ? is : undefined
}

/** `this.name` of `this.name = value`. */
const ownField = (node: AnyNode | undefined): string | undefined => {
  const to = asNode(node?.left)
  return node?.type === 'AssignmentExpression' &&
    node.operator === '=' &&
    to?.type === 'MemberExpression' &&
    to.computed !== true &&
    asNode(to.object)?.type === 'ThisExpression'
    ? nameOf(to.property)
    : undefined
}

/** What `super(…)` and the statements behind it do, when they do no more than to set fields. */
function built(
  body: readonly AnyNode[],
): { above: AnyNode; sets: [string, AnyNode][] } | undefined {
  const [first, ...rest] = body.map((one) =>
    one.type === 'ExpressionStatement' ? asNode(one.expression) : undefined,
  )
  if (first?.type !== 'CallExpression' || asNode(first.callee)?.type !== 'Super') return undefined
  const sets = rest.flatMap((one): [string, AnyNode][] => {
    const [name, value] = [ownField(one), asNode(one?.right)]
    return name !== undefined && value ? [[name, value]] : []
  })
  return sets.length === rest.length ? { above: first, sets } : undefined
}

/** `constructor(readonly status: number)`: the parameter, and the field that it is. */
function param(node: AnyNode): { is: AnyNode; field?: string } | undefined {
  const is = node.type === 'TSParameterProperty' ? asNode(node.parameter) : node
  const name = is?.type === 'AssignmentPattern' ? asNode(is.left) : is
  if (!is || name?.type !== 'Identifier') return undefined
  return is === node ? { is } : { is, field: nameOf(name) }
}

/** What an error has anyway, or what would change how it is read. */
const TAKEN = new Set(['stack', 'cause', 'message', 'toString', 'constructor'])

/** The class as one of errors, when all that it does is known. `isError`: whether the name `Error` is that of JavaScript. */
export function ownErrorOf(node: AnyNode, isError: boolean): OwnError | undefined {
  const over = asNode(node.superClass)
  if (over?.type !== 'Identifier' || node.abstract === true || asNodes(node.decorators).length)
    return undefined
  const above = nameOf(over)
  const isFirst = above === 'Error'
  if (isFirst && !isError) return undefined
  const fields: [string, AnyNode][] = []
  let make: AnyNode | undefined
  for (const part of asNodes(asNode(node.body)?.body)) {
    if (part.static === true || part.computed === true) return undefined
    if (part.type === 'MethodDefinition' && part.kind === 'constructor') {
      make = asNode(part.value)
      continue
    }
    if (part.type !== 'PropertyDefinition') return undefined
    // `declare` and a field without a value that the constructor sets are types.
    const value = asNode(part.value)
    if (value) fields.push([nameOf(part.key), value])
  }
  const params = asNodes(make?.params).map(param)
  const body = make ? built(asNodes(asNode(make.body)?.body)) : undefined
  if (make && (!body || params.some((one) => !one))) return undefined
  for (const one of params) {
    const field = one?.field
    if (one && field !== undefined) fields.push([field, named(one.is, field)])
  }
  const all = new Map([...fields, ...(body?.sets ?? [])])
  const says = all.get('name')
  all.delete('name')
  const label = textOf(says)
  if (
    (says && (label === undefined || /[|\n]/.test(label))) ||
    [...all.keys()].some((name) => TAKEN.has(name))
  )
    return undefined
  if (!make && !isFirst && all.size === 0) return { above, label, make: undefined }
  // The parameters of the class above stand in another place, maybe in another file.
  if (!make && !isFirst) return undefined
  const given = asNodes(body?.above.arguments)
  if (given.some((one) => one.type === 'SpreadElement') || (isFirst && given.length > 1))
    return undefined
  const message = named({ type: 'Identifier', ...NOWHERE }, MESSAGE)
  const at = body?.above ?? node
  const first = isFirst
    ? (given[0] ?? (make ? undefined : message))
    : called(at, named(at, ABOVE), given)
  const carried = {
    ...called(at, named(at, CARRIES), [...(first ? [first] : []), ...all.values()]),
    names: [...all.keys()],
    above: !isFirst,
    says: first !== undefined,
  }
  return {
    above,
    label,
    make: made(at, {
      type: 'ArrowFunctionExpression',
      params: make ? params.flatMap((one) => (one ? [one.is] : [])) : [message],
      body: carried,
      expression: true,
    }),
  }
}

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
