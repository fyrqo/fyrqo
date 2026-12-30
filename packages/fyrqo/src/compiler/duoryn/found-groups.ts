/**
 * `found.groups?.year`, where `found` holds what `/(?<year>\d+)/.exec(text)` gave: the group has a number too, and by
 * that a list of texts has it. The syntax of the file is changed here once, as in `respell.ts`.
 */

import { type AnyNode, asNode, asNodes, isNode, unwrapTs } from '../ast.ts'
import { nameOf, patternNames } from '../routes.ts'
import { namesOf, writtenPattern } from '../rust/matching.ts'

/** The numbers of the groups by their names. */
type Groups = ReadonlyMap<string, number>

const NO_NAMES = { get: () => undefined }

const inner = (node: unknown): AnyNode | undefined => {
  const at = asNode(node)
  const e = at && unwrapTs(at)
  return e?.type === 'ChainExpression' ? inner(e.expression) : e
}

const memberOf = (node: AnyNode | undefined): string | undefined =>
  node?.type === 'MemberExpression' && node.computed !== true ? nameOf(node.property) : undefined

/** What only asks whether a value is there, and where it has it. */
const ASKING: ReadonlyMap<string, string> = new Map([
  ['IfStatement', 'test'],
  ['ConditionalExpression', 'test'],
  ['UnaryExpression', 'argument'],
])

/** What changes the syntax of one file. */
class Respelled {
  /** The expressions that a `const` at the top of the file holds. */
  private readonly patterns = new Map<string, AnyNode>()

  constructor(program: AnyNode) {
    for (const node of asNodes(program.body)) {
      const declared = node.type === 'ExportNamedDeclaration' ? asNode(node.declaration) : node
      if (declared?.type !== 'VariableDeclaration' || declared.kind !== 'const') continue
      for (const { id, init } of asNodes(declared.declarations)) {
        const [name, value] = [nameOf(id), asNode(init)]
        if (name !== undefined && value) this.patterns.set(name, value)
      }
    }
  }

  private groupsIn(node: unknown): Groups | undefined {
    const e = inner(node)
    const pattern = e && (this.patterns.get(nameOf(e) ?? '') ?? e)
    const written = pattern && writtenPattern(pattern, NO_NAMES)
    if (!written?.source.includes('(?<')) return undefined
    const names = namesOf(written).flatMap((name, i): [string, number][] =>
      name ? [[name, i + 1]] : [],
    )
    const groups = new Map(names)
    // Of two with one name, JavaScript gives the one that was found.
    return names.length > 0 && groups.size === names.length ? groups : undefined
  }

  /** The groups of what `node` finds: `/a/.exec(text)` or `text.match(/a/)`. `every`: of each one of `matchAll()`. */
  private found(node: unknown, every: boolean): Groups | undefined {
    const e = inner(node)
    if (every && e?.type === 'ArrayExpression') {
      const [only, more] = asNodes(e.elements)
      return only?.type === 'SpreadElement' && !more ? this.found(only.argument, true) : undefined
    }
    const callee = e?.type === 'CallExpression' ? inner(e.callee) : undefined
    const name = memberOf(callee)
    const [from] = asNodes(e?.arguments)
    if (every) return name === 'matchAll' ? this.groupsIn(from) : undefined
    return name === 'exec'
      ? this.groupsIn(callee?.object)
      : name === 'match'
        ? this.groupsIn(from)
        : undefined
  }

  visit(node: AnyNode): void {
    const body = node.type === 'SwitchCase' ? node.consequent : node.body
    const statements = Array.isArray(body) ? asNodes(body) : []
    for (const [i, statement] of statements.entries()) {
      if (statement.type !== 'VariableDeclaration') continue
      for (const { id, init } of asNodes(statement.declarations)) {
        const name = nameOf(id)
        const groups = name === undefined ? undefined : this.found(init, false)
        if (name !== undefined && groups && statement.kind === 'const')
          for (const after of statements.slice(i + 1)) this.read(after, name, groups)
      }
    }
    inPlace(node, (list) => this.found(list, false))
    if (node.type === 'ForOfStatement') {
      const [declared] = asNodes(asNode(node.left)?.declarations)
      this.each(nameOf(declared?.id), this.found(node.right, true), node.body)
    }
    const callee = node.type === 'CallExpression' ? inner(node.callee) : undefined
    const [taker] = asNodes(node.arguments)
    if (/^(map|flatMap|forEach|some|every|filter|find)$/.test(memberOf(callee) ?? '') && taker) {
      const [item] = asNodes(taker.params)
      this.each(nameOf(item), this.found(callee?.object, true), taker.body)
    }
    for (const [key, part] of Object.entries(node))
      if (key !== 'parent') for (const one of [part].flat()) if (isNode(one)) this.visit(one)
  }

  private each(name: string | undefined, groups: Groups | undefined, body: unknown): void {
    if (name !== undefined && groups && isNode(body)) this.read(body, name, groups)
  }

  /** Changes what `node` reads of the groups of `name`. Code with another `name` of its own is left as it is. */
  private read(node: AnyNode, name: string, groups: Groups): void {
    if (hidden(node, name)) return
    // An expression with names always has its `groups`, so what was found says whether they are there.
    const asks =
      node.operator === undefined || node.operator === '!' ? ASKING.get(node.type) : undefined
    const from = asks && groupsOf(node[asks], name)
    if (asks && from) node[asks] = from.list
    const list = node.type === 'VariableDeclaration' ? asNodes(node.declarations) : []
    if (list.length > 0) node.declarations = list.flatMap((one) => apart(one, name, groups))
    const isOf = (of: AnyNode) => (nameOf(inner(of)) === name ? groups : undefined)
    if (inPlace(node, isOf)) return
    for (const [key, part] of Object.entries(node))
      if (key !== 'parent')
        for (const one of [part].flat()) if (isNode(one)) this.read(one, name, groups)
  }
}

/** Whether `node` gives `name` to something else. */
function hidden(node: AnyNode, name: string): boolean {
  if (asNodes(node.params).some((param) => patternNames(param, []).includes(name))) return true
  return asNodes(node.body)
    .filter(({ type }) => type === 'VariableDeclaration' || type === 'FunctionDeclaration')
    .some((one) =>
      [one, ...asNodes(one.declarations)].some(({ id }) => patternNames(id, []).includes(name)),
    )
}

/** Whether `node` is `name.groups`, and with `name?.` whether there may be none. */
function groupsOf(node: unknown, name: string): { optional: boolean; list: AnyNode } | undefined {
  const e = inner(node)
  const list = memberOf(e) === 'groups' ? asNode(e?.object) : undefined
  return list && nameOf(inner(list)) === name ? { optional: e?.optional === true, list } : undefined
}

const reading = (
  list: AnyNode,
  optional: boolean,
  at: number,
  { start, end }: AnyNode,
): AnyNode => ({
  type: 'MemberExpression',
  object: list,
  property: { type: 'Literal', value: at, raw: String(at), start, end },
  computed: true,
  optional,
  start,
  end,
})

/** Writes `found.groups?.year` with its number, `found[1]`, where `of` knows the groups of `found`. */
function inPlace(node: AnyNode, of: (list: AnyNode) => Groups | undefined): boolean {
  const chain = node.type === 'ChainExpression' ? asNode(node.expression) : undefined
  const member = chain ?? node
  const from = inner(member.object)
  const list = memberOf(from) === 'groups' ? asNode(from?.object) : undefined
  const group = list && of(list)?.get(memberOf(member) ?? '')
  if (!list || group === undefined) return false
  const at = reading(list, from?.optional === true, group, member)
  if (chain) node.expression = at
  // Without a `?.` left there is no chain.
  if (!chain || at.optional !== true) Object.assign(node, at)
  return true
}

/** `{ year, month } = name.groups` as one name after the other. */
function apart(declared: AnyNode, name: string, groups: Groups): AnyNode[] {
  const init = inner(declared.init)
  // `name?.groups ?? {}`
  const other = init?.type === 'LogicalExpression' && init.operator === '??' ? init : undefined
  const right = inner(other?.right)
  if (other && (right?.type !== 'ObjectExpression' || asNodes(right.properties).length > 0))
    return [declared]
  const from = groupsOf(other ? other.left : init, name)
  const id = asNode(declared.id)
  if (!from || id?.type !== 'ObjectPattern') return [declared]
  const parts = asNodes(id.properties).map((property): AnyNode | undefined => {
    const group = property.computed === true ? undefined : groups.get(nameOf(property.key) ?? '')
    const value = asNode(property.value)
    const isGiven = value?.type === 'AssignmentPattern'
    const to = isGiven ? asNode(value.left) : value
    if (group === undefined || to?.type !== 'Identifier') return undefined
    const { start, end } = property
    const member = reading(from.list, from.optional, group, property)
    const read: AnyNode = from.optional
      ? { type: 'ChainExpression', expression: member, start, end }
      : member
    const or = isGiven
      ? { type: 'LogicalExpression', operator: '??', left: read, right: value.right, start, end }
      : read
    return { type: 'VariableDeclarator', id: to, init: or, start, end }
  })
  const all = parts.filter((part) => part !== undefined)
  return all.length === parts.length ? all : [declared]
}

export const respellGroups = (program: AnyNode): void => new Respelled(program).visit(program)
