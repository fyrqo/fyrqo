/**
 * `class Orders { constructor(private readonly rows: Row[]) {} total() { … } }`: an object with functions. The syntax of a
 * file is changed here once, as in `respell.ts`: the constructor and each method become functions at the top of the file, and
 * an instance is the object of its fields. Which method a call means, TypeScript knows (`Types.method`).
 */

import { type AnyNode, asNode, asNodes, isNode } from '../ast.ts'
import { nameOf as nameIn } from '../routes.ts'
import { made, NOWHERE, named } from '../targets/made.ts'

/** What stands between the name of a class and that of a method, or behind it for the constructor. */
export const OF_CLASS = '+'
/** The function that makes an instance of the class. */
export const madeName = (name: string): string => `${name}${OF_CLASS}new`
export const methodName = (name: string, method: string): string => `${name}${OF_CLASS}${method}`

const nameOf = (node: unknown): string => nameIn(node) ?? ''

/** What `this` is in a method. */
const SELF = '__self'

const isThis = (node: unknown): boolean => asNode(node)?.type === 'ThisExpression'

/** The field that `this.name` names. */
const fieldOf = (node: AnyNode | undefined): string | undefined =>
  node?.type === 'MemberExpression' && node.computed !== true && isThis(node.object)
    ? nameOf(node.property)
    : undefined

/** Calls `visit` for the nodes in `node` that have the same `this`, until one gives `false`. */
export function sameThis(node: unknown, visit: (node: AnyNode) => boolean): boolean {
  if (Array.isArray(node)) return node.every((one) => sameThis(one, visit))
  if (!isNode(node)) return true
  if (!visit(node)) return false
  if (/^(Function(Declaration|Expression)|Class(Declaration|Expression))$/.test(node.type))
    return true
  return Object.entries(node).every(([key, part]) => key === 'parent' || sameThis(part, visit))
}

/** Puts another node in the place of `node`. */
export function turn(node: AnyNode, into: AnyNode): void {
  for (const key of Object.keys(node)) Reflect.deleteProperty(node, key)
  Object.assign(node, into)
}

interface Field {
  readonly name: string
  readonly value: AnyNode
}

/** `constructor(private readonly rows: Row[])`: the parameter alone, and the field that it is. */
function paramOf(node: AnyNode): { is: AnyNode; field?: Field } | undefined {
  if (node.type !== 'TSParameterProperty') return { is: node }
  const is = asNode(node.parameter)
  const id = is?.type === 'AssignmentPattern' ? asNode(is.left) : is
  if (!is || id?.type !== 'Identifier') return undefined
  const name = nameOf(id)
  return { is, field: { name, value: named(id, name) } }
}

/** The function that makes an instance, when the constructor does no more than to work out its fields. */
function maker(node: AnyNode, name: string, id: AnyNode): AnyNode | undefined {
  const parts = asNodes(asNode(node.body)?.body)
  const fields = new Map<string, AnyNode>()
  const before: AnyNode[] = []
  const hold = (at: AnyNode, field: string, value: AnyNode): void => {
    const local = `__${field}`
    before.push(
      made(at, {
        type: 'VariableDeclaration',
        kind: 'const',
        declarations: [made(at, { type: 'VariableDeclarator', id: named(at, local), init: value })],
      }),
    )
    fields.set(field, named(at, local))
  }
  const make = asNode(
    parts.find((part) => part.type === 'MethodDefinition' && part.kind === 'constructor')?.value,
  )
  const params = asNodes(make?.params).map(paramOf)
  for (const one of params) {
    if (!one) return undefined
    if (one.field) fields.set(one.field.name, one.field.value)
  }
  const declared: string[] = []
  for (const part of parts) {
    if (part.type !== 'PropertyDefinition' || part.static === true) continue
    const [key, value] = [asNode(part.key), asNode(part.value)]
    if (part.computed === true || key?.type !== 'Identifier' || part.declare === true)
      return undefined
    declared.push(nameOf(key))
    // An arrow function in a field is a method that may be handed on: a value of its own.
    if (value && (/Function/.test(value.type) || !sameThis(value, (one) => !isThis(one))))
      return undefined
    if (value) hold(key, nameOf(key), value)
  }
  for (const one of asNodes(asNode(make?.body)?.body)) {
    const set = one.type === 'ExpressionStatement' ? asNode(one.expression) : undefined
    const field = set?.type === 'AssignmentExpression' ? fieldOf(asNode(set.left)) : undefined
    const value = asNode(set?.right)
    // Where it reads a field that it has set, this is the value of that.
    const reads = (part: AnyNode): boolean => {
      if (part.type === 'ReturnStatement') return false
      const read = fieldOf(part)
      const known = read === undefined ? undefined : fields.get(read)
      if (known) turn(part, { ...known, start: asNode(part.property)?.start ?? part.start })
      return !isThis(part)
    }
    if (field !== undefined && value && set?.operator === '=' && !fields.has(field)) {
      if (!sameThis(value, reads)) return undefined
      hold(asNode(asNode(set.left)?.property) ?? one, field, value)
    } else if (changesField(one) || !sameThis(one, reads)) return undefined
    else before.push(one)
  }
  const nothing = made(
    { type: 'Identifier', ...NOWHERE },
    { type: 'Identifier', name: 'undefined' },
  )
  const order = new Set([...params.flatMap((one) => one?.field?.name ?? []), ...declared])
  const properties = [...order, ...[...fields.keys()].filter((one) => !order.has(one))].map((one) =>
    made(id, {
      type: 'Property',
      kind: 'init',
      key: named({ type: 'Identifier', ...NOWHERE }, one),
      value: fields.get(one) ?? nothing,
      computed: false,
      shorthand: false,
      method: false,
    }),
  )
  const gives = made(id, { type: 'ObjectExpression', properties })
  return made(id, {
    type: 'FunctionDeclaration',
    id: named(id, madeName(name)),
    params: params.flatMap((one) => (one ? [one.is] : [])),
    body: made(id, {
      type: 'BlockStatement',
      body: [...before, made(id, { type: 'ReturnStatement', argument: gives })],
    }),
    async: false,
    generator: false,
  })
}

/** Whether `node` sets a field of `this`. */
const changesField = (node: unknown): boolean =>
  !sameThis(node, (one) => {
    const to = one.type === 'UpdateExpression' ? one.argument : one.left
    const sets = /^(Assignment|Update)Expression$/.test(one.type)
    return !(sets && fieldOf(asNode(to)) !== undefined)
  })

/** The function of a method, whose first parameter is the instance. */
function method(node: AnyNode, id: AnyNode): AnyNode | undefined {
  const [key, fn] = [asNode(node.key), asNode(node.value)]
  const isPlain = node.computed !== true && node.kind !== 'set' && !asNodes(node.decorators).length
  if (!isPlain || key?.type !== 'Identifier' || !fn || !asNode(fn.body)) return undefined
  if (fn.generator === true || asNode(fn.typeParameters)) return undefined
  const isStatic = node.static === true
  const isOwn = sameThis([fn.params, fn.body], (one) => {
    if (one.type === 'Super') return false
    if (!isThis(one)) return true
    if (isStatic) return false
    turn(one, named(one, SELF))
    return true
  })
  if (!isOwn) return undefined
  // Where the name of the class stands, TypeScript says what an instance is.
  const self = named(id, SELF)
  return made(key, {
    ...fn,
    type: 'FunctionDeclaration',
    id: named(key, methodName(nameOf(id), nameOf(key))),
    params: isStatic ? asNodes(fn.params) : [self, ...asNodes(fn.params)],
  })
}

/** `#rows` as a name like others, with its mark. */
function namedPrivate(node: unknown): void {
  if (Array.isArray(node)) for (const one of node) namedPrivate(one)
  if (!isNode(node)) return
  if (node.type === 'PrivateIdentifier') turn(node, named(node, `#${node.name}`))
  for (const [key, part] of Object.entries(node)) if (key !== 'parent') namedPrivate(part)
}

/** Puts functions in the place of the classes at the top of a file that are no more than objects with functions. */
export function respellClasses(program: AnyNode): void {
  if (!Array.isArray(program.body)) return
  const more: AnyNode[] = []
  for (const one of asNodes(program.body)) {
    const node = one.type.startsWith('Export') ? asNode(one.declaration) : one
    const id = asNode(node?.id)
    if (node?.type !== 'ClassDeclaration' || !id || node.superClass || node.abstract === true)
      continue
    if (asNode(node.typeParameters) || asNodes(node.decorators).length || node.declare === true)
      continue
    const body = asNode(node.body)
    const parts = asNodes(body?.body)
    if (parts.some(({ type }) => !/^(MethodDefinition|PropertyDefinition)$/.test(type))) continue
    const name = nameOf(id)
    namedPrivate(body)
    // A method that changes the instance: its class stays as it is.
    const changes = ({ kind, value }: AnyNode): boolean => {
      const fn = kind === 'constructor' ? undefined : asNode(value)
      return changesField(fn?.params) || changesField(fn?.body)
    }
    if (parts.some(changes)) continue
    const make = maker(node, name, id)
    if (!make) continue
    const methods = parts.filter((p) => p.type === 'MethodDefinition' && p.kind !== 'constructor')
    more.push(make, ...methods.flatMap((part) => method(part, id) ?? []))
    if (body) body.body = []
  }
  program.body.push(...more)
}
