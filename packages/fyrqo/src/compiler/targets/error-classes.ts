/** `class NotFound extends Error { … }`: what the code of such a class says of its errors. */
import { type AnyNode, asNode, asNodes, unwrapTs } from '../ast.ts'
import type { Node } from '../rust/emit.ts'
import { ABOVE, CARRIES } from '../rust/own-errors.ts'
import { called, made, NOWHERE, named } from './made.ts'

/** What the name of a class has behind it for the function that makes the text of its errors. */
export const MADE = '+made'

/** The message, where the class has no constructor. */
export const MESSAGE = '__message'

/** A class of errors as the file has it. */
export interface OwnError {
  /** The class that it extends, a name of the file. */
  readonly above: string
  /** What `error.name` is. `undefined`: that of the class above. */
  readonly label: string | undefined
  /** The function that gives the fields and the message. `undefined`: that of the class above does. */
  readonly make: Node | undefined
  /** The fields that it sets. */
  readonly fields: readonly string[]
}

const nameOf = (node: unknown): string => {
  const of = asNode(node)
  return typeof of?.name === 'string' ? of.name : String(of?.value)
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

/**
 * The class as one of errors, when all that it does is known. `isError`: whether the name `Error` is that of
 * JavaScript. `keepsName`: `this.name` is one of the fields, as JavaScript has it.
 */
export function ownErrorOf(
  node: AnyNode,
  isError: boolean,
  keepsName = false,
): OwnError | undefined {
  const over = asNode(node.superClass)
  if (over?.type !== 'Identifier' || node.abstract === true || asNodes(node.decorators).length)
    return undefined
  const above = nameOf(over)
  const isFirst = above === 'Error'
  if (isFirst && !isError) return undefined
  const fields: [string, AnyNode][] = []
  // Those of the parameters come first, as TypeScript and Bun set them.
  const given: [string, AnyNode][] = []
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
    if (one && field !== undefined) given.push([field, named(one.is, field)])
  }
  const all = new Map([...given, ...fields, ...(body?.sets ?? [])])
  const says = all.get('name')
  if (!keepsName) all.delete('name')
  const label = textOf(says)
  const names = [...all.keys()]
  if (
    (says && (label === undefined || /[|\n]/.test(label))) ||
    names.some((name) => TAKEN.has(name))
  )
    return undefined
  if (!make && !isFirst && all.size === 0) return { above, label, make: undefined, fields: [] }
  // The parameters of the class above stand in another place, maybe in another file.
  if (!make && !isFirst) return undefined
  const passed = asNodes(body?.above.arguments)
  if (passed.some((one) => one.type === 'SpreadElement') || (isFirst && passed.length > 1))
    return undefined
  const message = named({ type: 'Identifier', ...NOWHERE }, MESSAGE)
  const at = body?.above ?? node
  const first = isFirst
    ? (passed[0] ?? (make ? undefined : message))
    : called(at, named(at, ABOVE), passed)
  const carried = {
    ...called(at, named(at, CARRIES), [...(first ? [first] : []), ...all.values()]),
    names,
    above: !isFirst,
    says: first !== undefined,
  }
  return {
    above,
    label,
    fields: names,
    make: made(at, {
      type: 'ArrowFunctionExpression',
      params: make ? params.flatMap((one) => (one ? [one.is] : [])) : [message],
      body: carried,
      expression: true,
    }),
  }
}
