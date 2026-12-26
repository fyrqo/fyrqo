/**
 * Which values nobody can change: a text, a number, `true`. JavaScript beside the program may get those from anywhere.
 * They are known by the types that the code writes, or by what a constant is made of.
 */
import { type AnyNode, asNode, asNodes, unwrapTs } from '../ast.ts'
import { walkCode } from '../module-parts.ts'
import { FUNCTIONS, nameOf, patternNames } from '../routes.ts'
import { Scope } from './emit.ts'
import { fieldsOf, isFixedType, itemOf, type ObjectTypes, typeOf } from './form-types.ts'
import { isFixed } from './known.ts'

/** A constant of a module: its type or what it is made with, and the object types that its module declares. */
export interface Constant {
  type: AnyNode | undefined
  init: AnyNode | undefined
  objects: ObjectTypes
}

/** What is known of a value. `init` of a constant is code of its module, whose names say nothing in another one. */
interface Known extends Constant {
  constant: boolean
  /** `ctx.params`: whatever it has is a text. */
  texts?: boolean
}

/** What leads from a value to a part of it: the name of a field, `undefined` for an item. */
type Part = string | undefined

/** What a name is: `by`, or a part of it. */
interface Made {
  by: AnyNode
  parts: readonly Part[]
}

const TEXT: AnyNode = { type: 'TSStringKeyword', start: 0, end: 0 }

/** The functions that a method of a list is given, as in `posts.map((post) => …)`, with the list. */
export function callbacksOf(node: AnyNode): { params: AnyNode[]; on: AnyNode; method: string }[] {
  const callee = node.type === 'CallExpression' ? asNode(node.callee) : undefined
  const on = callee?.type === 'MemberExpression' ? asNode(callee.object) : undefined
  if (!on) return []
  const method = nameOf(callee?.property) ?? ''
  return asNodes(node.arguments)
    .filter((arg) => FUNCTIONS.has(arg.type))
    .map((arg) => ({ params: asNodes(arg.params), on, method }))
}

/** How far a name is followed to what it is made of. */
const MOST_STEPS = 20

const CALLS = /^JSON\.stringify$|(^|\.)(searchParams|headers)\.get$/

/** `ctx.url.searchParams.get` as it is written. */
function dotted(node: AnyNode | undefined): string {
  const e = node && unwrapTs(node)
  if (e?.type !== 'MemberExpression') return nameOf(e) ?? ''
  return e.computed ? '' : `${dotted(asNode(e.object))}.${nameOf(e.property) ?? ''}`
}

/** What the code of a function says of the values in it. */
export class Fixed {
  /** The type each name is declared with. `undefined`: two have the name. */
  private readonly types = new Map<string, AnyNode | undefined>()
  /** What each `const` is made with. `undefined`: two have the name. */
  private readonly made = new Map<string, Made | undefined>()

  constructor(
    fn: AnyNode,
    private readonly objects: ObjectTypes,
    private readonly scope: Scope,
    private readonly constant: (name: string) => Constant | undefined,
  ) {
    const declared = new Set<string>()
    const names = (id: AnyNode, made?: Made): void => {
      const twice = patternNames(id, []).filter((name) => declared.has(name))
      for (const name of patternNames(id, [])) declared.add(name)
      this.typed(id)
      if (made) this.makes(id, made)
      for (const again of twice) for (const of of [this.types, this.made]) of.set(again, undefined)
    }
    const items = new Map<AnyNode, Made>()
    walkCode(fn, (node, _bound, parent) => {
      const id = node.type === 'VariableDeclarator' ? asNode(node.id) : undefined
      const init = asNode(node.init)
      if (id)
        names(
          id,
          items.get(node) ?? (init && isConst(parent) ? { by: init, parts: [] } : undefined),
        )
      const [one] = node.type === 'ForOfStatement' ? asNodes(asNode(node.left)?.declarations) : []
      const list = asNode(node.right)
      if (one && list && isConst(asNode(node.left)))
        items.set(one, { by: list, parts: [undefined] })
      // `reduce` gives its own result first.
      for (const { params, on, method } of callbacksOf(node))
        if (params[0] && !method.startsWith('reduce'))
          items.set(params[0], { by: on, parts: [undefined] })
      if (FUNCTIONS.has(node.type)) for (const p of asNodes(node.params)) names(p, items.get(p))
      return undefined
    })
  }

  private makes(id: AnyNode, { by, parts }: Made): void {
    const name = nameOf(id)
    if (name) this.made.set(name, { by, parts })
    for (const p of asNodes(id.properties)) {
      const [key, own] = [p.computed ? undefined : nameOf(p.key), asNode(p.value)]
      if (key !== undefined && own) this.makes(own, { by, parts: [...parts, key] })
    }
  }

  private typed(id: AnyNode): void {
    const type = typeOf(id)
    if (!type) return
    const name = nameOf(id)
    if (name) this.types.set(name, type)
    for (const p of asNodes(id.properties)) {
      const field = fieldsOf(type, this.objects).get(nameOf(p.key) ?? '')
      const own = nameOf(p.value)
      if (field && own) this.types.set(own, field)
    }
  }

  /** Whether nobody can change the value. */
  has(node: AnyNode, steps = MOST_STEPS): boolean {
    const e = unwrapTs(node)
    if (steps === 0) return false
    if (isFixed(e, this.scope)) return true
    const all = (...parts: unknown[]): boolean =>
      parts.map(asNode).every((part) => !!part && this.has(part, steps - 1))
    if (e.type === 'LogicalExpression') return all(e.left, e.right)
    if (e.type === 'ConditionalExpression') return all(e.consequent, e.alternate)
    // A text, or `null`.
    if (e.type === 'CallExpression') return CALLS.test(dotted(asNode(e.callee)))
    if (e.type !== 'Identifier' && e.type !== 'MemberExpression') return false
    if (/^(length|size)$/.test(nameOf(e.property) ?? '')) return true
    const known = this.known(e, steps)
    return !!known?.length && known.every((one) => this.isKnown(one, steps - 1))
  }

  private isKnown({ type, init, constant }: Known, steps: number): boolean {
    if (type) return isFixedType(type)
    if (!init || isCast(init)) return false
    return constant ? isFixed(init, new Scope()) : this.has(init, steps)
  }

  /** What a name or a member can be. `undefined`: that is not known. */
  private known(node: AnyNode, steps: number): Known[] | undefined {
    const e = unwrapTs(node)
    const own = (known: Partial<Known>): Known[] => [
      { type: undefined, init: undefined, objects: this.objects, constant: false, ...known },
    ]
    if (steps === 0 || isCast(node)) return undefined
    if (e.type === 'MemberExpression') {
      const object = asNode(e.object)
      const of = object && this.known(object, steps - 1)
      const key = e.computed ? undefined : nameOf(e.property)
      if (key === 'params' && this.scope.get(nameOf(object) ?? '')?.kind === 'ctx')
        return own({ texts: true })
      return of && partOf(of, key)
    }
    const name = nameOf(e)
    if (name === undefined) return own({ init: e })
    const type = this.types.get(name)
    if (type) return own({ type })
    const made = this.made.get(name)
    if (made) {
      let of = this.known(made.by, steps - 1)
      for (const part of made.parts) of = of && partOf(of, part)
      return of
    }
    const constant =
      this.made.has(name) || this.types.has(name) || !this.scope.topLevel(name)
        ? undefined
        : this.constant(name)
    return constant && [{ ...constant, constant: true }]
  }
}

const isConst = (node: AnyNode | null | undefined): boolean => node?.kind === 'const'

/** Whether code says itself what a value is: `[] as Post[]`. What is written there tells less than that. */
const isCast = (node: AnyNode): boolean =>
  /^TS(As|TypeAssertion)/.test(node.type) &&
  nameOf(asNode(asNode(node.typeAnnotation)?.typeName)) !== 'const'

/** What the field `key` of these values can be, or an item of them. */
function partOf(values: readonly Known[], key: Part): Known[] | undefined {
  const out: Known[] = []
  for (const value of values) {
    const { type, init, texts } = value
    if (texts) {
      out.push({ ...value, type: TEXT, texts: false })
      continue
    }
    if (type) {
      const part = key === undefined ? itemOf(type) : fieldsOf(type, value.objects).get(key)
      if (!part) return undefined
      out.push({ ...value, type: part })
      continue
    }
    const e = init && !isCast(init) ? unwrapTs(init) : undefined
    const parts = key === undefined ? itemsIn(e) : fieldIn(e, key)
    // A list without items says nothing of those it gets later.
    if (!parts?.length) return undefined
    out.push(...parts.map((part) => ({ ...value, init: part })))
  }
  return out
}

function itemsIn(e: AnyNode | undefined): AnyNode[] | undefined {
  if (e?.type !== 'ArrayExpression' || !Array.isArray(e.elements)) return undefined
  const items = asNodes(e.elements)
  const spread = items.some((item) => item.type === 'SpreadElement')
  return spread || items.length < e.elements.length ? undefined : items
}

function fieldIn(e: AnyNode | undefined, key: string): AnyNode[] | undefined {
  if (e?.type !== 'ObjectExpression') return undefined
  const all = asNodes(e.properties)
  if (all.some((p) => p.type !== 'Property' || p.computed === true)) return undefined
  const values = all.filter((p) => nameOf(p.key) === key).map((p) => asNode(p.value))
  return values.flatMap((value) => value ?? [])
}
