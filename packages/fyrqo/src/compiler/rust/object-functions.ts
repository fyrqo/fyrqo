/**
 * `const users = { find(id) { … }, limit: 20 }` at the top of a file: each function is one of the module, and the object is
 * what is left without them. So `users.find(id)` is a call like any other, and `users.limit` a value. The object as a
 * whole has no form here: no value of the program holds a function.
 */
import { type AnyNode, asNode, asNodes, unwrapTs } from '../ast.ts'
import { nameOf } from '../routes.ts'
import {
  constantObjects,
  functionName,
  type ObjectFunction,
  objectFunctions,
} from '../targets/objects.ts'
import { isCodecLiteral } from './codecs.ts'
import type { Binding, Node } from './emit.ts'
import type { OwnFn } from './methods-of.ts'
import type { Decl, ModuleScan } from './module.ts'

/** Which object a function belongs to. */
export interface OfObject {
  readonly name: string
  /** What the code calls it: `users.find`. */
  readonly path: string
  /** It says `this`, which it loses when it is handed on: `ids.map(users.find)`. */
  readonly hasThis: boolean
  /** It is of a class, or makes an instance of it. */
  readonly isClass?: true
}

/** The object without the functions whose keys are in `taken`. */
function without(node: AnyNode, taken: ReadonlySet<unknown>): AnyNode {
  const properties = asNodes(node.properties).flatMap((one) => {
    if (taken.has(asNode(one.key))) return []
    const value = asNode(one.value)
    const own = value && unwrapTs(value)
    return own?.type === 'ObjectExpression' ? { ...one, value: without(own, taken) } : one
  })
  return { ...node, properties }
}

/** The names of functions that stand as values in an object: `find` of `{ find, all: findAll }`. */
const byTheirNames = new WeakSet<AnyNode>()

/** A function of the file that an object has under a name of its own, `{ find }`. */
interface Named {
  readonly path: string
  readonly key: AnyNode
  readonly of: string
}

function namedIn(scan: ModuleScan, node: AnyNode, path: string): Named[] {
  return asNodes(node.properties).flatMap((one) => {
    const [key, value, name] = [asNode(one.key), asNode(one.value), nameOf(one.key)]
    if (one.type !== 'Property' || one.computed === true || !key || !value || !name) return []
    const own = unwrapTs(value)
    if (own.type === 'ObjectExpression') return namedIn(scan, own, `${path}.${name}`)
    const of = own.type === 'Identifier' ? nameOf(own) : undefined
    if (!of || scan.locals.get(of)?.kind !== 'fn') return []
    byTheirNames.add(own)
    return { path: `${path}.${name}`, key, of }
  })
}

/** Declares the functions in the objects of a module. What the build reads as an option of a route stays as it is. */
export function declareFunctions(scan: ModuleScan): void {
  const exported = scan.kind === 'module' ? new Set<string>() : new Set(scan.exports.values())
  const byName = new Map<string, ObjectFunction[]>()
  for (const one of objectFunctions(scan.program.body)) {
    const name = one.path.slice(0, one.path.indexOf('.'))
    byName.set(name, [...(byName.get(name) ?? []), one])
  }
  const others = new Map<string, Named[]>()
  for (const { name, object } of constantObjects(scan.program.body)) {
    const named = namedIn(scan, object, name)
    if (named.length) others.set(name, named)
  }
  for (const name of new Set([...byName.keys(), ...others.keys()])) {
    const [all, named] = [byName.get(name) ?? [], others.get(name) ?? []]
    const decl = scan.locals.get(name)
    if (!decl?.init || exported.has(name) || isCodecLiteral(decl.init)) continue
    decl.whole = decl.init
    decl.init = without(unwrapTs(decl.init), new Set([...all, ...named].map(({ key }) => key)))
    decl.named = new Map(named.map(({ path, of }) => [path, of]))
    for (const { path, key, fn, hasThis } of all) {
      const own = functionName(path)
      scan.locals.set(own, {
        name: own,
        kind: 'fn',
        node: key,
        fn,
        async: fn.async === true,
        params: asNodes(fn.params).length,
        of: { name, path, hasThis },
      })
    }
  }
}

/** Finds the functions of an object by their names. */
export function functionsOf(
  scan: ModuleScan,
  decl: Decl,
  bind: (scan: ModuleScan, decl: Decl) => Binding,
): (names: readonly string[]) => OwnFn | undefined {
  return (names) => {
    const path = [decl.name, ...names].join('.')
    const other = decl.named?.get(path)
    const own = scan.locals.get(other ?? functionName(path))
    const b = own && (other || own.of) ? bind(scan, own) : undefined
    return b?.kind === 'fn' ? { ...b, hasThis: own?.of?.hasThis === true } : undefined
  }
}

/** Whether what `names` lead to in an object with functions is a value without any: `limit` of `users.limit`. */
export function isOwnData(whole: Node, [name, ...names]: readonly string[]): boolean {
  if (whole.type !== 'ObjectExpression') return !holdsFunction(whole)
  if (name === undefined) return false
  const field = asNodes(whole.properties).find((one) => nameOf(one.key) === name)
  const value = field?.type === 'Property' ? asNode(field.value) : undefined
  if (!value) return false
  return !holdsFunction(value) || isOwnData(unwrapTs(value), names)
}

function holdsFunction(node: unknown): boolean {
  const of = asNode(node)
  const e = of && unwrapTs(of)
  if (!e) return false
  if (/Function/.test(e.type) || byTheirNames.has(e)) return true
  return asNodes(e.properties).some((one) => holdsFunction(one.value) || one.type !== 'Property')
}
