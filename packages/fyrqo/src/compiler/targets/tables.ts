/**
 * Functions out of a table that code calls, `ops[op](4, 2)`, for a target where no value holds a function. The call becomes
 * one for each name of the table, of which one runs: `op === 'add' ? ops.add(4, 2) : ops.sub(4, 2)`.
 */

import { type AnyNode, asNode, asNodes, isNode, unwrapTs } from '../ast.ts'
import { nameOf } from '../routes.ts'
import { FUNCTIONS } from '../rust/answers.ts'
import { type Picked, pickedBy } from './choices.ts'
import { ELSEWHERE, hasFields, onlyLookedInto } from './comparisons.ts'
import { type Listed, listsIn, numberedInPlace } from './listed.ts'
import { called, made, member, methodCall, named } from './made.ts'
import { each, readNames } from './walk.ts'

/** A function of a table: what calls it, and how many values it takes. */
export interface Entry {
  readonly callee: AnyNode
  readonly takes: number
}

/** `declared`: the functions of a table that stands in another function, which become functions of that one. */
interface Table {
  readonly entries: ReadonlyMap<string, Entry>
  readonly declared: readonly { readonly name: string; readonly fn: AnyNode }[]
}

/** The tables that a statement at the top of a file can name, and what has a name and leads to one of their functions. */
export interface Tables {
  readonly tables: ReadonlyMap<string, Table>
  readonly picked: ReadonlyMap<string, AnyNode>
  readonly lists: ReadonlyMap<string, Listed>
}

/** What a name stands for, in the statement or at the top of the file. */
export interface Declared {
  readonly value: AnyNode
  readonly scope: unknown
}

/** What the code calls. `none`: there is no function of that name. */
type Chosen = Picked<Entry | 'none'>

/** Methods of a list that take a function of each item. */
const OF_EACH = /^(map|flatMap|filter|some|every|find|findIndex|findLast|findLastIndex|forEach)$/

export const isPlain = (fn: AnyNode): boolean => {
  let plain = fn.async !== true && fn.generator !== true
  plain &&= asNodes(fn.params).every((one) => one.type !== 'RestElement')
  each(fn, (one) => {
    if (one.type === 'ThisExpression' || nameOf(one) === 'arguments') plain = false
  })
  return plain
}

/** The functions in `{ add: (a, b) => a + b, sub }`, when there is nothing else in it. */
function tableOf(
  name: string,
  { value, scope }: Declared,
  program: unknown,
  own: ReadonlyMap<string, Declared>,
  free: (name: string) => string,
): Table | undefined {
  const table = unwrapTs(value)
  if (table.type !== 'ObjectExpression') return undefined
  const entries = new Map<string, Entry>()
  const declared: { name: string; fn: AnyNode }[] = []
  for (const one of asNodes(table.properties)) {
    const [key, given] = [asNode(one.key), asNode(one.value)]
    const field = nameOf(key) ?? (typeof key?.value === 'string' ? key.value : undefined)
    if (one.type !== 'Property' || one.computed === true || one.kind !== 'init') return undefined
    if (field === undefined || entries.has(field) || !given) return undefined
    const e = unwrapTs(given)
    const other = e.type === 'Identifier' ? own.get(nameOf(e) ?? '') : undefined
    const fn = other ? unwrapTs(other.value) : e
    if (!(FUNCTIONS.has(fn.type) || fn.type === 'FunctionDeclaration') || !isPlain(fn))
      return undefined
    const takes = asNodes(fn.params).length
    if (other) entries.set(field, { callee: e, takes })
    else if (scope !== program) {
      const ownName = free(`${name}_${field.replace(/\W/g, '_')}`)
      declared.push({ name: ownName, fn })
      entries.set(field, { callee: named(e, ownName), takes })
    } else if (nameOf(key)) entries.set(field, { callee: member(e, named(e, name), field), takes })
    else return undefined
  }
  return entries.size ? { entries, declared } : undefined
}

/** The tables of functions among `own`, the names that stay what they are. */
export function tablesIn(
  program: unknown,
  own: ReadonlyMap<string, Declared>,
  shared: ReadonlySet<string | undefined>,
  isFixed: (name: string) => boolean,
): Tables {
  const all = new Map<string, number>()
  readNames(program, all)
  const free = (name: string): string => {
    let one = name
    while (all.has(one)) one += '_'
    all.set(one, 1)
    return one
  }
  const tables = new Map<string, Table>()
  for (const [name, one] of own) {
    const table = shared.has(name) ? undefined : tableOf(name, one, program, own, free)
    if (table && onlyLookedInto(one.scope, name)) tables.set(name, table)
  }
  const lists = listsIn(program, own, shared, { free, isFixed })
  const picked = new Map<string, AnyNode>()
  for (const [name, { value }] of own) {
    if (tables.has(name) || value.type === 'FunctionDeclaration') continue
    const names = new Map<string, number>()
    readNames(value, names)
    const reads = [...names.keys()]
    if (!reads.some((one) => tables.has(one)) || !reads.every(isFixed)) continue
    // A field may have another value by the time of the call.
    if (hasFields(value, tables)) continue
    if (chosen(value, { tables, picked })) picked.set(name, value)
  }
  return { tables, picked, lists }
}

/** What `code` leads to. `undefined`: something else than a function of a table. */
const chosen = (code: AnyNode, known: Omit<Tables, 'lists'>): Chosen | undefined =>
  pickedBy<Entry | 'none'>(code, {
    one: () => undefined,
    table: (name) => known.tables.get(name)?.entries,
    picked: known.picked,
    none: () => 'none',
  })

const DOES = /^(Await|Assignment|Update|Call|New|Yield)Expression$/

/** What JavaScript does with a call of nothing: it works out `args`, then it throws. */
function thrown(at: AnyNode, args: readonly AnyNode[]): AnyNode {
  const text = `${nameOf(asNode(at.callee)) ?? 'it'} is not a function`
  const message = made(at, { type: 'Literal', value: text, raw: JSON.stringify(text) })
  const error = { callee: named(at, 'TypeError'), arguments: [message] }
  const body = [
    ...args
      .filter((one) => DOES.test(unwrapTs(one).type))
      .map((expression) => made(at, { type: 'ExpressionStatement', expression })),
    made(at, { type: 'ThrowStatement', argument: made(at, { type: 'NewExpression', ...error }) }),
  ]
  const fn = { params: [], body: made(at, { type: 'BlockStatement', body }), expression: false }
  return called(
    at,
    made(at, { type: 'ArrowFunctionExpression', async: false, generator: false, ...fn }),
  )
}

/** The call of one function. JavaScript works out what it does not take as well, and no other target has a place for it. */
export function ownCall(
  node: AnyNode,
  { callee, takes }: Entry,
  args: readonly AnyNode[],
): AnyNode {
  const own = called(node, callee, args.slice(0, takes))
  const more = args.slice(takes).filter((one) => !isIdle(one))
  return more.length ? made(node, { type: 'SequenceExpression', expressions: [...more, own] }) : own
}

/** Whether nobody can tell that `code` ran. */
const isIdle = (code: AnyNode): boolean => {
  let does = false
  each(code, (one) => {
    if (DOES.test(one.type)) does = true
  })
  return !does
}

/** The call `node` of what `all` leads to. */
function callOf(node: AnyNode, all: Chosen, args: readonly AnyNode[]): AnyNode {
  if (all === 'none') return thrown(node, args)
  if ('callee' in all) return ownCall(node, all, args)
  const [consequent, alternate] = [callOf(node, all.yes, args), callOf(node, all.no, args)]
  return made(node, { type: 'ConditionalExpression', test: all.test, consequent, alternate })
}

const most = (all: Chosen): number =>
  all === 'none' ? 0 : 'callee' in all ? all.takes : Math.max(most(all.yes), most(all.no))

/** `ops[op](4, 2)`, or `rows.map(show[as])`, with the functions in place. */
function calledBy(node: AnyNode, known: Tables): AnyNode | undefined {
  if (node.type !== 'CallExpression') return undefined
  const [callee, args] = [asNode(node.callee), asNodes(node.arguments)]
  if (!callee || node.optional === true) return undefined
  const all = chosen(callee, known)
  if (all) {
    let waits = false
    for (const one of args)
      each(one, (part) => {
        if (/^(AwaitExpression|SpreadElement)$/.test(part.type)) waits = true
      })
    return waits ? undefined : callOf(node, all, args)
  }
  const call = methodCall(node)
  const [callback, more] = call?.args ?? []
  if (!call || !callback || more || !OF_EACH.test(call.name)) return undefined
  const from = chosen(callback, known)
  if (!from) return undefined
  // JavaScript gives each function the item, its place and the list.
  const takes = Math.max(1, most(from))
  if (takes > 2) return undefined
  const given = ['item__', 'at__'].slice(0, takes).map((name) => named(callback, name))
  const body = callOf(made(callback, { type: 'CallExpression', callee: callback }), from, given)
  const fn = { params: given, body, expression: true, async: false, generator: false }
  return called(node, member(node, call.on, call.name), [
    made(callback, { type: 'ArrowFunctionExpression', ...fn }),
  ])
}

/** Whether a name of `known` stands in `code`. */
export function callsOutOf(code: unknown, known: Tables): boolean {
  if (!known.tables.size && !known.lists.size) return false
  const names = new Map<string, number>()
  readNames(code, names)
  return [...names.keys()].some((name) =>
    [known.tables, known.picked, known.lists].some((all) => all.has(name)),
  )
}

/** Writes the calls of functions out of the tables of `known` in place, and the tables as functions of their own. */
export function calledInPlace(tree: unknown, known: Tables): void {
  if (Array.isArray(tree)) numberedInPlace(tree, known.lists)
  each(tree, (one) => {
    const other = calledBy(one, known)
    if (!other) return
    const own = { ...structuredClone(other), [ELSEWHERE]: true }
    for (const key of Object.keys(one)) Reflect.deleteProperty(one, key)
    Object.assign(one, own)
  })
  const cleared = (body: unknown): void => {
    if (!Array.isArray(body)) return
    const statements = body.filter(isNode).flatMap((one) => {
      const [first, more] = one.type === 'VariableDeclaration' ? asNodes(one.declarations) : []
      const table = more ? undefined : known.tables.get(nameOf(first?.id) ?? '')
      if (!table) return [one]
      return table.declared.map(({ name, fn }) => {
        const id = named(fn, name)
        const own = made(fn, { type: 'VariableDeclarator', id, init: structuredClone(fn) })
        return made(one, { type: 'VariableDeclaration', kind: 'const', declarations: [own] })
      })
    })
    if (statements.length !== body.length || statements.some((one, i) => one !== body[i]))
      body.splice(0, body.length, ...statements)
  }
  cleared(tree)
  each(tree, (one) => {
    if (one.type === 'BlockStatement' || one.type === 'FunctionBody') cleared(one.body)
  })
}
