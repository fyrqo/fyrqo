/**
 * Rows in groups. JavaScript takes the list of a group out of the `Map`, makes it when there is none, and lets it grow
 * outside. Here the list grows in the `Map`, as nobody else has it: `if (!by.has(k)) by.set(k, []); by.get(k)!.push(row)`.
 */
import { type AnyNode, asNode, asNodes, unwrapTs } from '../ast.ts'
import { nameOf } from '../routes.ts'
import { literal, namesIn } from '../rust/nodes.ts'
import { holds, methodOn, outerOf, type Path, partOf, usesOf } from '../rust/uses.ts'
import { methodCall } from './made.ts'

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

/** The methods that give the same text each time. */
const SAME = /^(charAt|padEnd|padStart|substring|toFixed|toISOString|toLowerCase|toUpperCase|trim)$/

/** `row.name.toLowerCase()` and `String(row.id)`. `slice` gives a new list each time when it is one that it cuts. */
function writtenCall(of: AnyNode, isTyped: boolean): string | undefined {
  const callee = asNode(of.callee)
  const isText = callee?.type === 'Identifier' && nameOf(callee) === 'String'
  const call = methodCall(of)
  if (!isText && !(call && (SAME.test(call.name) || (isTyped && call.name === 'slice'))))
    return undefined
  const parts = [...(call ? [call.on] : []), ...asNodes(of.arguments)]
  const all = parts.map((part) => written(part, isTyped))
  return all.includes(undefined) ? undefined : `${call?.name ?? 'String'}(${all.join()})`
}

/** What a key is written as, for one that gives the same each time: a name, a field of one, a literal, a text of them. */
function written(key: AnyNode | undefined, isTyped: boolean): string | undefined {
  if (!key) return undefined
  const of = unwrapTs(key)
  if (of.type === 'Identifier') return nameOf(of)
  const value = literal(of)
  if (value) return JSON.stringify(value.value)
  if (of.type === 'CallExpression') return writtenCall(of, isTyped)
  if (of.type === 'UnaryExpression' && of.operator === 'typeof') {
    const what = written(asNode(of.argument), isTyped)
    return what && `typeof ${what}`
  }
  if (of.type === 'TemplateLiteral') {
    const parts = asNodes(of.expressions).map((part) => written(part, isTyped))
    const texts = asNodes(of.quasis).map((part) => JSON.stringify(part.value))
    return parts.includes(undefined) ? undefined : `\`${texts.join()}${parts.join()}\``
  }
  const on =
    of.type === 'MemberExpression' && !of.computed ? written(asNode(of.object), isTyped) : undefined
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
    private readonly isTyped: boolean,
  ) {}

  static of(statement: AnyNode, isTyped: boolean): Group | undefined {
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
    const [key, name] = [written(from?.args[0], isTyped), nameOf(id)]
    if (from?.name !== 'get' || from.args.length !== 1 || key === undefined || name === undefined)
      return undefined
    return new Group(name, from, key, hasDefault, isTyped)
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
    return isSame && written(call.args[0], this.isTyped) === this.key ? call.args[1] : undefined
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

  /** `const group = by.get(k)!`, for the lines that change it where it is. */
  private taken(at: AnyNode): AnyNode {
    const [declarator] = asNodes(at.declarations)
    const place = { start: declarator?.start ?? at.start, end: declarator?.end ?? at.end }
    const init = { type: 'TSNonNullExpression', expression: this.call('get'), ...place }
    return { ...at, kind: 'const', declarations: [{ ...declarator, init, ...place }] }
  }

  /** Whether the statements change a part of what the variable holds, and never the variable. */
  private changes(statements: readonly AnyNode[]): boolean {
    const paths = usesOf(this.name, statements)
    const isSet = (path: Path): boolean => {
      const { names, at } = partOf(path, false)
      const [on, around] = [path[at], path[outerOf(path, at)]]
      const target = asNode(around?.left) ?? asNode(around?.argument)
      const isTarget = /^(Assignment|Update)Expression$/.test(around?.type ?? '')
      return isTarget && !!on && !!target && holds(target, on) && names.length > 0
    }
    const isGone = (path: Path): boolean => {
      const around = path[outerOf(path, path.length - 1)]
      return around?.type === 'AssignmentExpression' && this.isIt(asNode(around.left))
    }
    const grows = (path: Path): boolean => methodOn(path, partOf(path, false).at)?.method === 'push'
    return !!paths && paths.some((path) => isSet(path) || grows(path)) && !paths.some(isGone)
  }

  /** `if (group) group.count += 1; else by.set(k, { count: 1 })`: it is asked for, and then taken. */
  private changedIn(at: AnyNode, statement: AnyNode | undefined): AnyNode | undefined {
    const isThere = statement?.type === 'IfStatement' ? this.asks(statement) : undefined
    if (!statement || isThere === undefined) return undefined
    const [then, otherwise] = [asNode(statement.consequent), asNode(statement.alternate)]
    const [there, away] = isThere ? [then, otherwise] : [otherwise, then]
    if (!there || (away && this.knows(away)) || !this.changes(bodyOf(there))) return undefined
    const { start, end } = there
    const body = { type: 'BlockStatement', body: [this.taken(at), ...bodyOf(there)], start, end }
    const has = this.call('has')
    if (isThere) return { ...statement, test: has, consequent: body }
    const test = { ...asNode(statement.test), argument: has }
    return { ...statement, test, alternate: body }
  }

  /** What `if (!group) { group = { count: 0 }; by.set(k, group) }` puts there. */
  private first(statement: AnyNode | undefined): AnyNode | undefined {
    if (statement?.type !== 'IfStatement' || statement.alternate || this.asks(statement) !== false)
      return undefined
    const [made, put, more] = bodyOf(asNode(statement.consequent))
    const set = expressionOf(made)
    if (more || set?.type !== 'AssignmentExpression' || set.operator !== '=') return undefined
    const value = this.isIt(asNode(set.left)) ? asNode(set.right) : undefined
    return value && this.isIt(this.puts(put)) && !this.knows(value) ? value : undefined
  }

  /** The statements that change what is in the `Map` there, by a name for it. */
  private named(
    at: AnyNode,
    behind: readonly AnyNode[],
  ): { steps: AnyNode[]; count: number } | undefined {
    const either = this.changedIn(at, behind[0])
    if (either) return this.unless(behind, 1, [either])
    const value = this.first(behind[0])
    if (!value || !this.changes(behind.slice(1))) return undefined
    return { steps: [this.unlessThere(at, value), this.taken(at)], count: 1 }
  }

  /** `if (!by.has(k)) by.set(k, value)` */
  private unlessThere({ start, end }: AnyNode, value: AnyNode): AnyNode {
    const none = { type: 'UnaryExpression', operator: '!', prefix: true, start, end }
    const make = { type: 'ExpressionStatement', expression: this.call('set', value), start, end }
    const test = { ...none, argument: this.call('has') }
    return { type: 'IfStatement', test, consequent: make, alternate: null, start, end }
  }

  /** The statements that let the list grow in the `Map`, and how many of `behind` they stand for. */
  within(at: AnyNode, behind: readonly AnyNode[]): { steps: AnyNode[]; count: number } | undefined {
    const isNamed = this.isTyped && !this.hasDefault
    return this.growing(at, behind) ?? (isNamed ? this.named(at, behind) : undefined)
  }

  private growing(
    at: AnyNode,
    behind: readonly AnyNode[],
  ): { steps: AnyNode[]; count: number } | undefined {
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
    return this.unless(behind, count, [this.unlessThere(at, list), ...steps])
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

/** `const sum = (sums[kind] ??= { count: 0 })`: the assignment, and the name for what is there then. */
function madeFirst(statement: AnyNode): AnyNode[] | undefined {
  const [declarator, more] = asNodes(statement.declarations)
  const set = asNode(declarator?.init)
  const makes = set && unwrapTs(set)
  if (statement.type !== 'VariableDeclaration' || !declarator || more) return undefined
  if (makes?.type !== 'AssignmentExpression' || makes.operator !== '??=') return undefined
  const target = asNode(makes.left)
  if (target?.type !== 'MemberExpression' || !written(asNode(target.property), true))
    return undefined
  if (!written(asNode(target.object), true)) return undefined
  const { start, end } = makes
  const init = { type: 'TSNonNullExpression', expression: structuredClone(target), start, end }
  return [
    { type: 'ExpressionStatement', expression: makes, start, end },
    { ...statement, declarations: [{ ...declarator, init }] },
  ]
}

/**
 * The statements of a block, in which the groups of a `Map` grow where they are. `isTyped`: the target knows the types,
 * and has a form for another name of a part of an object that changes.
 */
export function regrouped(statements: readonly AnyNode[], isTyped = true): AnyNode[] {
  const out: AnyNode[] = []
  for (let i = 0; i < statements.length; i++) {
    const statement = statements[i]
    if (!statement) continue
    const found = Group.of(statement, isTyped)?.within(statement, statements.slice(i + 1))
    out.push(...(found?.steps ?? (isTyped ? madeFirst(statement) : undefined) ?? [statement]))
    i += found?.count ?? 0
  }
  return out
}
