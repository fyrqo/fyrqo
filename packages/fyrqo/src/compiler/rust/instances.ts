/**
 * An app's own classes in Rust, which has no types to ask: `targets/classes.ts` makes functions of a class, and an instance is
 * the object of its fields. Which class a value is of, the code has to say: `new Orders(rows)`, `orders: Orders`, a
 * field with such a type. An instance goes from hand to hand only where that stays known.
 */
import { type AnyNode, asNode, asNodes, unwrapTs } from '../ast.ts'
import { nameOf } from '../routes.ts'
import { madeName, methodName, respellClasses } from '../targets/classes.ts'
import type { PortableError } from '../targets/errors.ts'
import type { Binding, Node, Scope } from './emit.ts'
import type { MethodOf, OwnFn } from './methods-of.ts'
import type { Decl, ModuleScan } from './module.ts'
import { type Exported, exported, importOf } from './reexports.ts'

/** What an instance of a class has. */
export interface Instance {
  /** The declaration of the class. */
  readonly id: Decl
  readonly name: string
  readonly method: (name: string) => MethodOf | undefined
  /** The class of a field, where it holds an instance too. */
  readonly field: (name: string) => Instance | undefined
}

/** What the code of a class says of its parts. */
export interface ClassParts {
  readonly is: ReadonlyMap<string, MethodOf['is']>
  /** The names of the types of its fields. */
  readonly fields: ReadonlyMap<string, string>
}

/** Members that JavaScript asks a value for by itself, where only its fields are left of an instance. */
const ASKED = /^(toJSON|toString|valueOf|then)$/

/** The nodes that give an instance to somebody who knows its class. */
const handedOn = new WeakSet<AnyNode>()
export const handOn = (node: unknown): void => {
  const of = asNode(node)
  if (of) handedOn.add(unwrapTs(of))
}
export const isHandedOn = (node: AnyNode): boolean => handedOn.has(node)

/** The class that a type names: `Orders` of `orders: Orders`. */
export function typeNamed(node: unknown): string | undefined {
  const type = asNode(asNode(node)?.typeAnnotation)
  return type?.type === 'TSTypeReference' && !asNode(type.typeArguments)
    ? nameOf(type.typeName)
    : undefined
}

function partsOf(node: AnyNode): ClassParts | undefined {
  const is = new Map<string, MethodOf['is']>()
  const fields = new Map<string, string>()
  const typed = (id: AnyNode | undefined): void => {
    const [name, type] = [nameOf(id), typeNamed(id?.typeAnnotation)]
    if (name && type) fields.set(name, type)
  }
  for (const part of asNodes(asNode(node.body)?.body)) {
    const name = nameOf(part.key)
    // The fields of the instance are all that JSON and `Object.keys()` would show, and these are not to be seen.
    if (asNode(part.key)?.type === 'PrivateIdentifier' || !name || ASKED.test(name))
      return undefined
    if (part.type === 'PropertyDefinition') {
      if (part.static === true) return undefined
      if (typeNamed(part.typeAnnotation)) fields.set(name, typeNamed(part.typeAnnotation) ?? '')
      continue
    }
    if (part.kind !== 'constructor') {
      const way = part.kind === 'get' ? 'getter' : 'method'
      is.set(name, part.static === true ? 'static' : way)
      continue
    }
    for (const one of asNodes(asNode(part.value)?.params)) {
      const of = one.type === 'TSParameterProperty' ? asNode(one.parameter) : undefined
      typed(of?.type === 'AssignmentPattern' ? asNode(of.left) : of)
    }
  }
  return { is, fields }
}

/** `self` in a method, with the class as its type. */
function withSelf(fn: AnyNode, name: string): void {
  const [self] = asNodes(fn.params)
  if (!self) return
  const typeName = { ...self, type: 'Identifier', name }
  const type = { ...self, type: 'TSTypeReference', typeName }
  self.typeAnnotation = { ...self, type: 'TSTypeAnnotation', typeAnnotation: type }
}

/** Declares the functions of the class `node`. `false`: it is more than an object with functions. */
export function declareClass(scan: ModuleScan, node: AnyNode, refused: PortableError): boolean {
  const name = nameOf(node.id)
  const parts = partsOf(node)
  if (!name || !parts) return false
  const program: AnyNode = { type: 'Program', start: 0, end: 0, body: [structuredClone(node)] }
  respellClasses(program)
  const made = asNodes(program.body).slice(1)
  const byName = new Map(made.map((fn) => [nameOf(fn.id) ?? '', fn]))
  const maker = byName.get(madeName(name))
  if (!maker || [...parts.is.keys()].some((of) => !byName.has(methodName(name, of)))) return false
  // What the constructor puts into a field stays an instance there.
  for (const one of asNodes(asNode(maker.body)?.body)) {
    for (const { init } of asNodes(one.declarations)) handOn(init)
    for (const { value } of asNodes(asNode(one.argument)?.properties)) handOn(value)
  }
  for (const [own, fn] of byName) {
    const of = own.slice(name.length + 1)
    const isMethod = fn !== maker && parts.is.get(of) !== 'static'
    if (isMethod) withSelf(fn, name)
    const path = fn === maker ? name : `${name}.${of}`
    scan.locals.set(own, {
      name: own,
      kind: 'fn',
      node: fn,
      fn,
      async: fn.async === true,
      params: asNodes(fn.params).length,
      of: { name, path, hasThis: isMethod, isClass: true },
    })
  }
  scan.locals.set(name, { name, kind: 'const', node, init: node, refused, parts })
  return true
}

type Bind = (scan: ModuleScan, decl: Decl) => Binding

/** The class that `decl` is, by what binds its functions. `named`: the class of a name in its module. */
export function instanceOf(
  scan: ModuleScan,
  decl: Decl,
  bind: Bind,
  named: (scan: ModuleScan, name: string) => Instance | undefined,
): Instance | undefined {
  const { parts, name } = decl
  if (!parts) return undefined
  return {
    id: decl,
    name,
    method: (method) => {
      const is = parts.is.get(method)
      const own = is && scan.locals.get(methodName(name, method))
      const fn = own ? bind(scan, own) : undefined
      if (!is || fn?.kind !== 'fn') return undefined
      return { fn: is === 'static' ? fn : { ...fn, params: fn.params - 1, before: 1 }, is }
    },
    field: (field) => {
      const type = parts.fields.get(field)
      return type === undefined ? undefined : named(scan, type)
    },
  }
}

/** The function that makes an instance of the class `decl`. */
export function makerIn(scan: ModuleScan, decl: Decl, bind: Bind): OwnFn | undefined {
  const own = scan.locals.get(madeName(decl.name))
  const fn = own && bind(scan, own)
  return fn?.kind === 'fn' ? fn : undefined
}

/** What `name` is in `scan`, as a value or as a type alone. */
export function declared(
  scan: ModuleScan,
  name: string,
  resolve: (scan: ModuleScan, source: string) => ModuleScan | undefined,
): Extract<Exported, { module: ModuleScan }> | undefined {
  if (scan.locals.has(name)) return { module: scan, local: name }
  const from = importOf(scan, name, true)
  const target = from && resolve(scan, from.source)
  const found = target && exported(target, from.imported, resolve)
  return found?.module ? found : undefined
}

/** The class of the instance that `node` gives, as far as the code around it says. */
export function instanceAt(node: Node, scope: Scope): Instance | undefined {
  const e = unwrapTs(node)
  if (e.type === 'Identifier') {
    const b = scope.get(e.name)
    return b?.kind === 'value' ? b.instance : undefined
  }
  if (e.type === 'NewExpression') {
    const b = e.callee.type === 'Identifier' ? scope.get(e.callee.name) : undefined
    return b?.kind === 'class' ? b.of : undefined
  }
  if (e.type !== 'MemberExpression' || e.computed) return undefined
  return instanceAt(e.object, scope)?.field(String(e.property.name))
}

/** The class of `new Orders(rows)`. */
export function madeOf(
  init: Node | null | undefined,
  named: (name: string) => Instance | undefined,
): Instance | undefined {
  const e = init && unwrapTs(init)
  return e?.type === 'NewExpression' && e.callee.type === 'Identifier'
    ? named(e.callee.name)
    : undefined
}
