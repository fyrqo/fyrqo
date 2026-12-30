/**
 * `const users = { find(id) { … }, count: () => rows.length }` at the top of a file: functions with a name of their own.
 * The syntax of the file is changed here once, as for a class (`classes.ts`): each becomes a function at the top of the
 * file, and `users.find(id)` is a call of it. The object stays for whoever reads something else of it.
 */

import { type AnyNode, asNode, asNodes, isNode, unwrapTs } from '../ast.ts'
import { nameOf as nameIn } from '../routes.ts'
import { methodName, sameThis, turn } from './classes.ts'
import { member, named } from './made.ts'

/** The name of the object that `users.byId.find` starts at. */
function rootOf(node: unknown): string | undefined {
  const of = asNode(node)
  if (!of) return undefined
  const inner = unwrapTs(of)
  return inner.type === 'MemberExpression' ? rootOf(inner.object) : nameIn(inner)
}

/** The names of the objects whose members the file sets, takes away or replaces. */
function changedIn(node: unknown, out = new Set<string>()): ReadonlySet<string> {
  if (Array.isArray(node)) for (const one of node) changedIn(one, out)
  if (!isNode(node)) return out
  const isDelete = node.type === 'UnaryExpression' && node.operator === 'delete'
  const isChange = isDelete || /^(Assignment|Update)Expression$/.test(node.type)
  const isCopy =
    node.type === 'CallExpression' &&
    rootOf(node.callee) === 'Object' &&
    /^(assign|defineProperty|defineProperties)$/.test(nameIn(asNode(node.callee)?.property) ?? '')
  const to = isCopy
    ? asNodes(node.arguments)[0]
    : isChange
      ? (node.left ?? node.argument)
      : undefined
  const name = rootOf(to)
  if (name) out.add(name)
  for (const [key, part] of Object.entries(node)) if (key !== 'parent') changedIn(part, out)
  return out
}

/** A function in an object at the top of a file. */
export interface ObjectFunction {
  /** Where it stands: `users.byId.find`. */
  readonly path: string
  readonly key: AnyNode
  /** The function, in which the name of the object stands for `this`. */
  readonly fn: AnyNode
  readonly hasThis: boolean
}

/** The name that the function at `path` has at the top of the file. */
export function functionName(path: string): string {
  const [first = '', ...others] = path.split('.')
  return others.reduce(methodName, first)
}

/** The function in `value`, as one that can stand by itself. */
function lifted(own: AnyNode, key: AnyNode, path: string): ObjectFunction | undefined {
  if (!/^(Arrow)?FunctionExpression$/.test(own.type) || own.generator === true) return undefined
  // The object keeps its own: in `{ ...users, all }` its `this` is another one.
  const value = structuredClone(own)
  if (asNode(value.id)) return undefined
  const isArrow = value.type === 'ArrowFunctionExpression'
  const [root = '', ...names] = path.split('.').slice(0, -1)
  let hasThis = false
  const isOwn = sameThis([value.params, value.body], (one) => {
    if (one.type !== 'ThisExpression') return one.type !== 'Super' && nameIn(one) !== 'arguments'
    if (isArrow) return false
    hasThis = true
    turn(
      one,
      names.reduce((of, name) => member(one, of, name), named(one, root)),
    )
    return true
  })
  return isOwn ? { path, key, fn: value, hasThis } : undefined
}

/** The function as a declaration at the top of the file. */
function declaration({ path, key, fn, hasThis }: ObjectFunction): AnyNode[] {
  if (asNode(fn.typeParameters)) return []
  const id = named(key, functionName(path))
  // An arrow function stays one: its body may be a value.
  return [
    fn.type === 'ArrowFunctionExpression'
      ? {
          ...key,
          type: 'VariableDeclaration',
          kind: 'const',
          declarations: [{ ...key, type: 'VariableDeclarator', id, init: fn }],
        }
      : { ...fn, type: 'FunctionDeclaration', id, hasThis },
  ]
}

/** The functions of the object `node`, which is `path`. */
function functionsIn(node: AnyNode, path: string): ObjectFunction[] {
  return asNodes(node.properties).flatMap((one) => {
    const [key, value] = [asNode(one.key), asNode(one.value)]
    if (one.type !== 'Property' || one.computed === true || one.kind !== 'init') return []
    if (key?.type !== 'Identifier' || !value || one.shorthand === true) return []
    const [own, to] = [unwrapTs(value), `${path}.${nameIn(key)}`]
    if (own.type === 'ObjectExpression') return functionsIn(own, to)
    const fn = lifted(own, key, to)
    return fn ?? []
  })
}

/** A method that does not say `this` is a value like any other: `{ count() { … } }` is `{ count: function () { … } }`. */
function asValues(node: unknown): void {
  if (Array.isArray(node)) for (const one of node) asValues(one)
  if (!isNode(node)) return
  const fn = node.type === 'Property' && node.method === true ? asNode(node.value) : undefined
  const isPlain = (one: AnyNode): boolean =>
    !/^(ThisExpression|Super)$/.test(one.type) && nameIn(one) !== 'arguments'
  if (fn && fn.generator !== true && sameThis([fn.params, fn.body], isPlain)) node.method = false
  for (const [key, part] of Object.entries(node)) if (key !== 'parent') asValues(part)
}

/** The objects at the top of a file by their names, but for those that the file changes. */
export function constantObjects(body: unknown): { name: string; object: AnyNode }[] {
  const changed = changedIn(body)
  return asNodes(body).flatMap((one) => {
    const node = one.type === 'ExportNamedDeclaration' ? asNode(one.declaration) : one
    if (node?.type !== 'VariableDeclaration' || node.kind !== 'const') return []
    return asNodes(node.declarations).flatMap(({ id, init }) => {
      const [name, value] = [nameIn(id), asNode(init)]
      const object = value && unwrapTs(value)
      if (!name || object?.type !== 'ObjectExpression' || changed.has(name)) return []
      return { name, object }
    })
  })
}

/** The functions in the objects at the top of a file. */
export const objectFunctions = (body: unknown): ObjectFunction[] =>
  constantObjects(body).flatMap(({ name, object }) => functionsIn(object, name))

export function respellObjects(program: AnyNode): void {
  if (!Array.isArray(program.body)) return
  program.body.push(...objectFunctions(program.body).flatMap(declaration))
  asValues(program.body)
}
