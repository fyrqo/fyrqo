/**
 * Other ways to take the checked input of `route()`: `(ctx, input) => input.body` and `(ctx, { body: { title } }) => …`
 * as `(ctx, { body }) => …`. The syntax of the file is changed here once, as in `respell.ts`.
 */

import { type AnyNode, asNode, asNodes, isNode, unwrapTs } from '../ast.ts'
import { nameOf, patternNames } from '../routes.ts'

const PART = /^(params|query|body)$/

/** The names that `route()` and `implement()` have in this file. */
function takersIn(program: AnyNode): Set<string> {
  const names = new Set<string>()
  for (const node of asNodes(program.body)) {
    if (node.type !== 'ImportDeclaration' || asNode(node.source)?.value !== 'fyrqo/openapi')
      continue
    for (const { imported, local } of asNodes(node.specifiers))
      if (/^(route|implement)$/.test(nameOf(imported) ?? '')) names.add(nameOf(local) ?? '')
  }
  return names
}

const keyIn = (property: AnyNode): string | undefined =>
  property.type === 'Property' && property.computed !== true ? nameOf(property.key) : undefined

const isPattern = ({ type }: AnyNode): boolean => /^(Object|Array)Pattern$/.test(type)

/** One function and the parts that it takes. */
class Taker {
  /** The names of the parts, and where the type of each is known. */
  private readonly parts = new Map<string, { name: string; at: AnyNode }>()

  constructor(
    private readonly fn: AnyNode,
    /** Every name of the file. */
    private readonly names: ReadonlySet<string>,
  ) {}

  /** The name of a part here, whose type is that of the node `at`. */
  private named(part: string, at: AnyNode): AnyNode {
    const { start, end } = at
    let name = `given_${part}`
    while (this.names.has(name)) name += '_'
    const made = { type: 'Identifier', name, start, end, ofPattern: isPattern(at) }
    if (!this.parts.has(part)) this.parts.set(part, { name, at: { ...made } })
    return made
  }

  /** The input under one name. `false`: something else than a part of it is read. */
  whole(input: string): boolean {
    const uses: (() => void)[] = []
    if (!this.look(this.fn.body, input, uses)) return false
    for (const use of uses) use()
    this.take([])
    return true
  }

  /** Finds the uses of `input` in `node`, and what each is to be. */
  private look(node: unknown, input: string, uses: (() => void)[]): boolean {
    if (Array.isArray(node)) return node.every((one) => this.look(one, input, uses))
    if (!isNode(node)) return true
    if (node.type === 'Identifier') return nameOf(node) !== input
    const member = node.type === 'MemberExpression' && node.computed !== true ? node : undefined
    const property = asNode(member?.property)
    if (member && property && nameOf(asNode(member.object)) === input) {
      const part = nameOf(property) ?? ''
      uses.push(() => become(member, this.named(part, property)))
      return PART.test(part)
    }
    if (node.type === 'VariableDeclaration')
      return asNodes(node.declarations).every((one) => this.declared(node, one, input, uses))
    const made = [...asNodes(node.params), ...asNodes([node.id])]
    if (made.some((pattern) => patternNames(pattern, []).includes(input))) return false
    return Object.entries(node).every(([key, part]) => {
      const isName = (key === 'property' || key === 'key') && node.computed !== true
      return key === 'parent' || (isName && node.shorthand !== true) || this.look(part, input, uses)
    })
  }

  /** `const { body } = input` */
  private declared(around: AnyNode, one: AnyNode, input: string, uses: (() => void)[]): boolean {
    const [id, init] = [asNode(one.id), asNode(one.init)]
    if (patternNames(id, []).includes(input)) return false
    if (!init || nameOf(unwrapTs(init)) !== input)
      return this.look(id, input, uses) && this.look(init, input, uses)
    const properties = id?.type === 'ObjectPattern' ? asNodes(id.properties) : []
    if (!properties.length || !properties.every((of) => PART.test(keyIn(of) ?? ''))) return false
    uses.push(() => {
      const apart = properties.map((of) => this.apart(of))
      around.declarations = asNodes(around.declarations).flatMap((of) =>
        of === one ? apart : [of],
      )
    })
    return true
  }

  /** `body: { title }` as a declaration of its own: `{ title } = given_body`. */
  private apart(property: AnyNode): AnyNode {
    const key = asNode(property.key) ?? property
    const { start, end } = property
    const value = asNode(property.value) ?? key
    const init = this.named(nameOf(key) ?? '', isPattern(value) ? value : key)
    return { type: 'VariableDeclarator', id: value, init, start, end }
  }

  /** The input that is taken apart in the parameter, with a pattern inside of it. */
  inside(pattern: AnyNode): void {
    const properties = asNodes(pattern.properties)
    const deep = properties.filter((of) => isPattern(asNode(of.value) ?? of))
    if (!deep.length || !properties.every((of) => PART.test(keyIn(of) ?? ''))) return
    const declarations = deep.map((of) => this.apart(of))
    const { start, end } = pattern
    this.begin({ type: 'VariableDeclaration', kind: 'const', declarations, start, end })
    this.take(properties.filter((of) => !deep.includes(of)))
  }

  /** Puts a statement before all others. */
  private begin(first: AnyNode): void {
    const body = asNode(this.fn.body) ?? this.fn
    const { start, end } = body
    const isBlock = body.type === 'BlockStatement'
    const rest = isBlock
      ? asNodes(body.body)
      : [{ type: 'ReturnStatement', argument: body, start, end }]
    this.fn.body = { type: 'BlockStatement', body: [first, ...rest], start, end }
    this.fn.expression = false
  }

  /** The parameter takes these parts, and those that got a name here. */
  private take(others: readonly AnyNode[]): void {
    const [context, input] = asNodes(this.fn.params)
    if (!context || !input) return
    const { start, end } = input
    const named = [...this.parts].map(([part, { at }]) => ({
      type: 'Property',
      key: { type: 'Identifier', name: part, start: at.start, end: at.end },
      value: at,
      computed: false,
      shorthand: false,
      start: at.start,
      end: at.end,
    }))
    this.fn.params = [
      context,
      { type: 'ObjectPattern', properties: [...others, ...named], start, end },
    ]
  }
}

/** Makes `node` the node `other`. */
function become(node: AnyNode, other: AnyNode): void {
  for (const key of Object.keys(node)) if (key !== 'parent') delete node[key]
  Object.assign(node, other)
}

function namesIn(node: unknown, names = new Set<string>()): Set<string> {
  if (Array.isArray(node)) for (const one of node) namesIn(one, names)
  if (!isNode(node)) return names
  if (node.type === 'Identifier') names.add(nameOf(node) ?? '')
  for (const [key, part] of Object.entries(node)) if (key !== 'parent') namesIn(part, names)
  return names
}

export function respellInput(program: AnyNode): void {
  const takers = takersIn(program)
  if (!takers.size) return
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) for (const one of node) visit(one)
    if (!isNode(node)) return
    const fn = node.type === 'CallExpression' ? asNodes(node.arguments)[1] : undefined
    if (fn && takers.has(nameOf(node.callee) ?? '') && /Function/.test(fn.type)) {
      const input = asNodes(fn.params)[1]
      const taker = new Taker(fn, namesIn(program))
      if (input?.type === 'Identifier') taker.whole(nameOf(input) ?? '')
      else if (input?.type === 'ObjectPattern') taker.inside(input)
    }
    for (const [key, part] of Object.entries(node)) if (key !== 'parent') visit(part)
  }
  visit(program.body)
}
