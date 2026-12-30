/**
 * Rows in groups. JavaScript takes the list of a group out of the `Map`, makes it when there is none, and lets it grow
 * outside. Here the list grows in the `Map`, as nobody else has it: `if (!by.has(k)) by.set(k, []); by.get(k)!.push(row)`.
 */
import { type AnyNode, asNode, asNodes, unwrapTs } from '../ast.ts'
import { nameOf } from '../routes.ts'
import { literal, namesIn } from '../rust/nodes.ts'

/** `map.name(…)` of a variable. */
interface Call {
  readonly node: AnyNode
  readonly map: string
  readonly name: string
  readonly args: readonly AnyNode[]
}

function callOf(node: AnyNode | undefined): Call | undefined {
  const call = node && unwrapTs(node)
  const callee = call?.type === 'CallExpression' ? asNode(call.callee) : undefined
  const on = asNode(callee?.object)
  const [map, name] = [on && nameOf(unwrapTs(on)), nameOf(callee?.property)]
  if (!call || callee?.type !== 'MemberExpression' || callee.computed || callee.optional)
    return undefined
  if (call.optional || map === undefined || name === undefined || on?.type !== 'Identifier')
    return undefined
  return { node: call, map, name, args: asNodes(call.arguments) }
}

/** What a key is written as, for one that gives the same each time: a name, a field of one, or a literal. */
function written(key: AnyNode | undefined): string | undefined {
  if (!key) return undefined
  const of = unwrapTs(key)
  if (of.type === 'Identifier') return nameOf(of)
  const value = literal(of)
  if (value) return JSON.stringify(value.value)
  const on = of.type === 'MemberExpression' && !of.computed ? written(asNode(of.object)) : undefined
  return on === undefined || of.optional ? undefined : `${on}.${nameOf(of.property)}`
}

const isEmptyList = (node: AnyNode | undefined): boolean =>
  node !== undefined &&
  unwrapTs(node).type === 'ArrayExpression' &&
  asNodes(unwrapTs(node).elements).length === 0

const expressionOf = (statement: AnyNode | undefined): AnyNode | undefined =>
  statement?.type === 'ExpressionStatement' ? asNode(statement.expression) : undefined

const bodyOf = (statement: AnyNode | undefined): AnyNode[] =>
  statement?.type === 'BlockStatement' ? asNodes(statement.body) : statement ? [statement] : []

/** The list of a group that a variable takes: `const rows = by.get(k)`, or with `?? []` behind it. */
class Group {
  private constructor(
    private readonly name: string,
    private readonly from: Call,
    private readonly key: string,
    readonly hasDefault: boolean,
  ) {}

  static of(statement: AnyNode): Group | undefined {
    const [declarator, more] = asNodes(statement.declarations)
    const [id, init] = [asNode(declarator?.id), asNode(declarator?.init)]
    if (statement.type !== 'VariableDeclaration' || id?.type !== 'Identifier' || !init || more)
      return undefined
    const value = unwrapTs(init)
    const hasDefault =
      value.type === 'LogicalExpression' &&
      /^(\?\?|\|\|)$/.test(String(value.operator)) &&
      isEmptyList(asNode(value.right))
    const from = callOf(hasDefault ? asNode(value.left) : value)
    const [key, name] = [written(from?.args[0]), nameOf(id)]
    if (from?.name !== 'get' || from.args.length !== 1 || key === undefined || name === undefined)
      return undefined
    return new Group(name, from, key, hasDefault)
  }

  private knows(...nodes: readonly AnyNode[]): boolean {
    return nodes.some((node) => namesIn(node).has(this.name))
  }

  /** `by.name(k, …)`. It has no place of its own in the file, or it would seem to be in what changes the `Map`. */
  private call(name: string, ...args: AnyNode[]): AnyNode {
    const { node } = this.from
    const place = name === 'get' ? {} : { end: node.start }
    const callee = asNode(node.callee)
    const property = { ...asNode(callee?.property), name }
    const key = this.from.args.map((one) => structuredClone(one))
    return { ...node, ...place, callee: { ...callee, property }, arguments: [...key, ...args] }
  }

  /** The item that the statement adds: `rows.push(row)`. */
  private adds(statement: AnyNode | undefined): AnyNode | undefined {
    const call = callOf(expressionOf(statement))
    const [item, more] = call?.args ?? []
    const isOne = call?.name === 'push' && call.map === this.name && item && !more
    return isOne && item.type !== 'SpreadElement' && !this.knows(item) ? item : undefined
  }

  /** What `by.set(k, …)` of the same key puts there. */
  private puts(statement: AnyNode | undefined): AnyNode | undefined {
    const call = callOf(expressionOf(statement))
    const isSame = call?.name === 'set' && call.map === this.from.map && call.args.length === 2
    return isSame && written(call.args[0]) === this.key ? call.args[1] : undefined
  }

  private isIt = (node: AnyNode | undefined): boolean =>
    node !== undefined &&
    unwrapTs(node).type === 'Identifier' &&
    nameOf(unwrapTs(node)) === this.name

  /** `rows = []` */
  private isMade(node: AnyNode | undefined): boolean {
    const set = node && unwrapTs(node)
    return (
      set?.type === 'AssignmentExpression' &&
      set.operator === '=' &&
      this.isIt(asNode(set.left)) &&
      isEmptyList(asNode(set.right))
    )
  }

  /** Whether the statement is `if (!rows) { rows = []; by.set(k, rows) }`. */
  makes(statement: AnyNode | undefined): boolean {
    if (statement?.type !== 'IfStatement' || statement.alternate || this.asks(statement) !== false)
      return false
    const [first, second, more] = bodyOf(asNode(statement.consequent))
    const put = this.puts(second ?? first)
    if (!second) return this.isMade(put)
    return !more && this.isMade(expressionOf(first)) && this.isIt(put)
  }

  /** What `if (rows)` and `if (!rows)` ask: whether there is one, or whether there is none. */
  private asks(statement: AnyNode): boolean | undefined {
    const test = asNode(statement.test)
    const of = test && unwrapTs(test)
    if (this.isIt(of)) return true
    return of?.type === 'UnaryExpression' && of.operator === '!' && this.isIt(asNode(of.argument))
      ? false
      : undefined
  }

  /** `if (rows) rows.push(row); else by.set(k, [row])`, also the other way round. */
  either(statement: AnyNode | undefined): AnyNode | undefined {
    const isThere = statement?.type === 'IfStatement' ? this.asks(statement) : undefined
    if (!statement || isThere === undefined) return undefined
    const sides = [asNode(statement.consequent), asNode(statement.alternate)]
    const [there, away] = isThere ? sides : sides.reverse()
    const [grows, more] = bodyOf(there)
    const item = this.adds(grows)
    if (!grows || !item || more || !away || this.knows(away)) return undefined
    return {
      ...statement,
      test: this.call('has'),
      consequent: this.grown(grows, item),
      alternate: away,
    }
  }

  private grown(statement: AnyNode, item: AnyNode): AnyNode {
    const push = asNode(statement.expression)
    const list = this.call('get')
    const callee = { ...asNode(push && unwrapTs(push).callee), object: list }
    return { ...statement, expression: { ...push, callee, arguments: [item] } }
  }

  /** The statements that let the list grow in the `Map`, and how many of `behind` they stand for. */
  within(at: AnyNode, behind: readonly AnyNode[]): { steps: AnyNode[]; count: number } | undefined {
    const either = this.hasDefault ? undefined : this.either(behind[0])
    if (either) return this.unless(behind, 1, [either])
    const isMade = !this.hasDefault && this.makes(behind[0])
    if (!this.hasDefault && !isMade) return undefined
    const steps: AnyNode[] = []
    let [count, isPut] = [isMade ? 1 : 0, isMade]
    for (const statement of behind.slice(count)) {
      const item = this.adds(statement)
      const puts = !isPut && this.isIt(this.puts(statement))
      if (!item && !puts) break
      if (item) steps.push(this.grown(statement, item))
      isPut ||= puts
      count++
    }
    if (!isPut || steps.length === 0) return undefined
    const { start, end } = at
    const list = { type: 'ArrayExpression', elements: [], start, end }
    const none = { type: 'UnaryExpression', operator: '!', prefix: true, start, end }
    const make = { type: 'ExpressionStatement', expression: this.call('set', list), start, end }
    const test = { ...none, argument: this.call('has') }
    const first = { type: 'IfStatement', test, consequent: make, alternate: null, start, end }
    return this.unless(behind, count, [first, ...steps])
  }

  /** Nothing behind these statements may know the variable, which is gone. */
  private unless(
    behind: readonly AnyNode[],
    count: number,
    steps: AnyNode[],
  ): { steps: AnyNode[]; count: number } | undefined {
    return this.knows(...behind.slice(count)) ? undefined : { steps, count }
  }
}

/** The statements of a block, in which the groups of a `Map` grow where they are. */
export function regrouped(statements: readonly AnyNode[]): AnyNode[] {
  const out: AnyNode[] = []
  for (let i = 0; i < statements.length; i++) {
    const statement = statements[i]
    if (!statement) continue
    const found = Group.of(statement)?.within(statement, statements.slice(i + 1))
    out.push(...(found?.steps ?? [statement]))
    i += found?.count ?? 0
  }
  return out
}
