/**
 * Reading oxc's syntax tree, one copy for every compiler pass (islands, transform, i18n, routes, env, server
 * exports, the Rust translator): what a node is, TypeScript-only wrappers to see through, and JSX names.
 */

import type { JSXElement, JSXFragment } from 'oxc-parser'

/** What every oxc node has. */
export interface Spanned {
  type: string
  start: number
  end: number
}

/** A node read field by field: each pass checks the shape it needs by `type`. */
export type AnyNode = Spanned & Record<string, unknown>

/** Whether `v` is a node of the tree. */
export const isNode = (v: unknown): v is AnyNode =>
  typeof v === 'object' &&
  v !== null &&
  'type' in v &&
  typeof v.type === 'string' &&
  'start' in v &&
  typeof v.start === 'number' &&
  'end' in v &&
  typeof v.end === 'number'

/** `v` if it is a node of the tree, else `undefined`. */
export const asNode = (v: unknown): AnyNode | undefined => (isNode(v) ? v : undefined)

/** The nodes of a list of them, such as a program's or a block's `body` (an empty list when `v` is not one). */
export const asNodes = (v: unknown): AnyNode[] => (Array.isArray(v) ? v.filter(isNode) : [])

/**
 * A node of oxc's typed tree (a `Program`, an `Expression`), to be read field by field. oxc's interfaces have no
 * index signature, so this checks the node rather than casting it.
 */
export function anyNode(node: Spanned): AnyNode {
  const v: unknown = node
  if (isNode(v)) return v
  throw new TypeError(`Not a syntax node: ${node.type}`)
}

/**
 * A node of the caller's node type: inside one tree, every node a pass reads has that type's shape, which
 * `isNode` checks. The one place that says so to the type checker.
 */
const sameKind = <T extends Spanned>(v: unknown, _as: T): v is T => isNode(v)

/** Expressions that only TypeScript sees (`x as T`, `x!`, `x satisfies T`, `<T>x`, `f<T>`), and parentheses. */
const WRAPPERS = new Set([
  'TSAsExpression',
  'TSSatisfiesExpression',
  'TSNonNullExpression',
  'TSTypeAssertion',
  'TSInstantiationExpression',
  'ParenthesizedExpression',
])

/** The expression inside TypeScript-only wrappers and parentheses: what runs. */
export function unwrapTs<T extends Spanned>(node: T): T {
  let e = node
  for (;;) {
    const inner: unknown = WRAPPERS.has(e.type) ? Reflect.get(e, 'expression') : undefined
    if (!sameKind(inner, e)) return e
    e = inner
  }
}

/** What code tells TypeScript to believe of the value `of`: `value!` and `value as Type`. */
export interface Claim<T> {
  readonly of: T
  /** Where the type begins. `undefined`: `value!`. */
  readonly type: number | undefined
}

const nameIn = (node: unknown): unknown => asNode(node)?.name

/**
 * Whether `node as …` tells TypeScript nothing that the compiler would have to believe: `as const`, and `e as Error`, as
 * a value has no Duoryn form where TypeScript does not know its type, but for what `catch` gives.
 */
export function isSafeClaim(node: Spanned): boolean {
  const type = nameIn(asNode(Reflect.get(node, 'typeAnnotation'))?.typeName)
  const of = asNode(Reflect.get(node, 'expression'))
  return type === 'const' || (type === 'Error' && of?.type === 'Identifier')
}

/** The outermost claim about `node`, below parentheses. */
export function claimOf<T extends Spanned>(node: T): Claim<T> | undefined {
  let e = node
  for (;;) {
    const inner: unknown = WRAPPERS.has(e.type) ? Reflect.get(e, 'expression') : undefined
    if (!sameKind(inner, e)) return undefined
    if (e.type === 'TSNonNullExpression') return { of: inner, type: undefined }
    if (e.type === 'TSAsExpression' && !isSafeClaim(e))
      return { of: inner, type: asNode(Reflect.get(e, 'typeAnnotation'))?.start }
    e = inner
  }
}

/** What `const { name }: Order = …` says that the value is. TypeScript takes its word where the value is `any`. */
export function patternType(declared: object): Spanned | undefined {
  const id = asNode(Reflect.get(declared, 'id'))
  if (!id || id.type === 'Identifier' || !Reflect.get(declared, 'init')) return undefined
  return asNode(asNode(Reflect.get(id, 'typeAnnotation'))?.typeAnnotation)
}

/** The value of a literal, and of a template without expressions. */
export function literalValue(
  expr: AnyNode,
): { value: string | number | boolean | null } | undefined {
  const e = unwrapTs(expr)
  if (e.type === 'Literal') {
    const v = e.value
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' || v === null)
      return { value: v }
  }
  if (e.type === 'TemplateLiteral' && (e.expressions as unknown[]).length === 0) {
    const quasi = (e.quasis as { value: { cooked: string | null } }[])[0]
    if (quasi?.value.cooked != null) return { value: quasi.value.cooked }
  }
  return undefined
}

const field = (o: unknown, key: string): unknown =>
  typeof o === 'object' && o !== null ? Reflect.get(o, key) : undefined

const text = (v: unknown): string => (typeof v === 'string' ? v : '')

/** A JSX element's name as written: `div`, `svg:rect`, `Ui.Button`, `this.Item`. */
export function jsxName(name: unknown): string {
  switch (field(name, 'type')) {
    case 'JSXIdentifier':
      return text(field(name, 'name'))
    case 'JSXNamespacedName':
      return `${text(field(field(name, 'namespace'), 'name'))}:${text(field(field(name, 'name'), 'name'))}`
    case 'JSXMemberExpression':
      return `${jsxName(field(name, 'object'))}.${text(field(field(name, 'property'), 'name'))}`
    default:
      return 'this'
  }
}

/** A JSX attribute's name as written: `class`, `xlink:href`. */
export const jsxAttrName = (attr: unknown): string => {
  const name = field(attr, 'name')
  return field(name, 'type') === 'JSXNamespacedName' ? jsxName(name) : text(field(name, 'name'))
}

/** Whether `test` holds for a node or one in it. */
export function some(node: AnyNode, test: (n: AnyNode) => boolean): boolean {
  if (test(node)) return true
  for (const key in node) {
    const value = node[key]
    if (Array.isArray(value)) {
      for (const item of value) if (isNode(item) && some(item, test)) return true
    } else if (isNode(value) && some(value, test)) {
      return true
    }
  }
  return false
}

/** Visits child nodes of `node` (not `node` itself). Return `false` from `fn` to skip a subtree. */
export function walk(
  node: Spanned,
  fn: (child: AnyNode, parent: Spanned) => boolean | undefined,
): void {
  for (const key in node) {
    if (key === 'parent') continue
    const value: unknown = Reflect.get(node, key)
    if (Array.isArray(value)) {
      for (const item of value) if (isNode(item) && fn(item, node) !== false) walk(item, fn)
    } else if (isNode(value) && fn(value, node) !== false) {
      walk(value, fn)
    }
  }
}

export type JSXRoot = JSXElement | JSXFragment

export const isJsx = (n: Spanned): n is JSXRoot =>
  n.type === 'JSXElement' || n.type === 'JSXFragment'
