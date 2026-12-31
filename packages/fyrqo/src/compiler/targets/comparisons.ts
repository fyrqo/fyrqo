/**
 * Comparisons that stand somewhere else in the file: `rows.sort(byName)`, and one out of a table, `rows.sort(ways[by])`.
 * They are written in place of their names, and a table becomes one sort for each of its names, of which one runs.
 */

import { type AnyNode, asNode, asNodes, isNode, unwrapTs } from '../ast.ts'
import { nameOf, scopeNames } from '../routes.ts'
import { FUNCTIONS } from '../rust/answers.ts'
import { type Picked, pickedBy } from './choices.ts'
import { inEitherWay } from './directions.ts'
import { called, made, member, methodCall } from './made.ts'
import { calledInPlace, callsOutOf, type Tables, tablesIn } from './tables.ts'
import { each, readNames } from './walk.ts'

/** The comparisons of a file by their names, and those in a table by the names there. */
export interface Comparisons {
  readonly alone: ReadonlyMap<string, AnyNode>
  readonly tables: ReadonlyMap<string, ReadonlyMap<string, AnyNode>>
  /** `const sorter = ways[by]`: what else has a name and leads to one of them. */
  readonly picked: ReadonlyMap<string, AnyNode>
  /** Functions that the code calls out of a table. */
  readonly calls: Tables
}

/** On code that has parts of another place in the file: no piece of the source says the same. */
export const ELSEWHERE = 'elsewhere'

/** A comparison, `list` where all stays in its place, or `texts` for the order of a sort without one. */
type Compares = { readonly fn: AnyNode } | 'list' | 'texts'
type Chosen = Picked<Compares>

/**
 * `(a, b) => a.price - b.price`. It reads nothing but the two that it compares, and what is the same wherever it stands:
 * `isFixed` says so of a name.
 */
function comparison(
  value: AnyNode | undefined,
  isFixed: (name: string) => boolean,
): AnyNode | undefined {
  const fn = value && unwrapTs(value)
  if (!fn || !(FUNCTIONS.has(fn.type) || fn.type === 'FunctionDeclaration')) return undefined
  if (fn.async === true || fn.generator === true || asNodes(fn.params).length !== 2)
    return undefined
  const own = new Set(scopeNames(fn))
  const names = new Map<string, number>()
  readNames([fn.params, fn.body], names)
  if ([...names.keys()].some((name) => !own.has(name) && !isFixed(name))) return undefined
  // What is written in place has no name of its own.
  return made(fn, {
    type: 'ArrowFunctionExpression',
    params: fn.params,
    body: fn.body,
    expression: asNode(fn.body)?.type !== 'BlockStatement',
    async: false,
  })
}

/** Whether a comparison only asks for fields. Then what it compares are objects, which have no order of their own. */
function asksForFields(fn: AnyNode): boolean {
  const [all, asked] = [new Map<string, number>(), new Map<string, number>()]
  readNames(fn.body, all)
  each(fn.body, (one) => {
    const on = one.type === 'MemberExpression' && one.computed !== true ? nameOf(one.object) : ''
    if (on && nameOf(one.property) !== 'length') asked.set(on, (asked.get(on) ?? 0) + 1)
  })
  const own = new Set(scopeNames(fn))
  let calls = false
  each(fn.body, (one) => {
    const callee = asNode(one.callee)
    if (callee?.type === 'MemberExpression' && asNode(callee.object)?.type === 'Identifier')
      calls = true
  })
  return !calls && [...all].every(([name, times]) => !own.has(name) || asked.get(name) === times)
}

/** The comparisons in `{ name: byName, price: (a, b) => a.price - b.price }`, when there is nothing else in it. */
function tableOf(
  value: AnyNode | undefined,
  alone: ReadonlyMap<string, AnyNode>,
  isFixed: (name: string) => boolean,
): Map<string, AnyNode> | undefined {
  const table = value && unwrapTs(value)
  if (table?.type !== 'ObjectExpression') return undefined
  const all = new Map<string, AnyNode>()
  for (const one of asNodes(table.properties)) {
    const [key, given] = [asNode(one.key), asNode(one.value)]
    const name = nameOf(key) ?? (typeof key?.value === 'string' ? key.value : undefined)
    if (one.type !== 'Property' || one.computed === true || one.kind !== 'init') return undefined
    const own = given && unwrapTs(given)
    const fn = comparison(own, isFixed) ?? alone.get(nameOf(own) ?? '')
    if (name === undefined || all.has(name) || !fn) return undefined
    all.set(name, fn)
  }
  return all.size ? all : undefined
}

/** `Object.keys(ways)` and `by in ways`, which need the names of a table alone. */
function namesOnly(node: AnyNode): AnyNode | undefined {
  const call = methodCall(node)
  const [of, more] = call?.args ?? []
  if (call && of && !more && call.name === 'keys' && nameOf(call.on) === 'Object') return of
  return node.type === 'BinaryExpression' && node.operator === 'in' ? asNode(node.right) : undefined
}

/** Whether the code in `scope` only looks into the table `name`, `ways[by]`, and writes nothing there. */
export function onlyLookedInto(scope: unknown, name: string): boolean {
  const all = new Map<string, number>()
  readNames(scope, all)
  let looks = 0
  each(scope, (one) => {
    if (one.type === 'MemberExpression' && nameOf(one.object) === name) looks++
    if (nameOf(namesOnly(one)) === name) looks++
    const to = /^(Assignment|Update)Expression$/.test(one.type)
      ? asNode(one.left ?? one.argument)
      : one.type === 'UnaryExpression' && one.operator === 'delete'
        ? asNode(one.argument)
        : undefined
    if (to && nameOf(asNode(unwrapTs(to).object)) === name) looks = Number.NaN
  })
  // Once more where it is declared.
  return all.get(name) === looks + 1
}

/** The comparisons that the statement `part` at the top of a file can name, in it or at the top. */
function comparisonsIn(part: AnyNode, program: AnyNode): Comparisons {
  const declared = new Map<string, number>()
  const values = new Map<string, { value: AnyNode; scope: unknown }>()
  const declares = (names: readonly string[]): void => {
    for (const name of names) declared.set(name, (declared.get(name) ?? 0) + 1)
  }
  const top = asNodes(program.body)
  declares(scopeNames({ ...program, type: 'BlockStatement', body: top.map(exportedIn) }))
  for (const one of top)
    for (const of of asNodes(one.specifiers)) declares([nameOf(of.local) ?? ''])
  const takes = (one: AnyNode, scope: unknown): void => {
    const name = nameOf(one.id)
    const init = one.type === 'VariableDeclarator' ? asNode(one.init) : undefined
    const value = one.type === 'FunctionDeclaration' ? one : init
    if (name && value) values.set(name, { value, scope })
  }
  for (const one of top.map(exportedIn))
    for (const own of [one, ...asNodes(one.declarations)]) takes(own, program)
  each(part, (one) => {
    declares(scopeNames(one))
    if (!values.has(nameOf(one.id) ?? '')) takes(one, part)
  })
  const shared = new Set(
    top.flatMap((one) =>
      asNodes(asNode(one.declaration)?.declarations).map((own) => nameOf(own.id)),
    ),
  )
  const changed = new Set<string>()
  each(program, (one) => {
    const to = nameOf(asNode(one.left ?? one.argument))
    if (/^(Assignment|Update)Expression$/.test(one.type) && to) changed.add(to)
  })
  // One that nothing declares is JavaScript's own, such as `Math`.
  const isFixed = (name: string): boolean => (declared.get(name) ?? 1) === 1 && !changed.has(name)
  const own = [...values].filter(([name]) => isFixed(name))
  const alone = new Map<string, AnyNode>()
  for (const [name, { value }] of own) {
    const fn = comparison(value, isFixed)
    if (fn) alone.set(name, fn)
  }
  const tables = new Map<string, ReadonlyMap<string, AnyNode>>()
  for (const [name, { value, scope }] of own) {
    const table = tableOf(value, alone, isFixed)
    // Another file may change what this one exports.
    if (table && !shared.has(name) && onlyLookedInto(scope, name)) tables.set(name, table)
  }
  const picked = new Map<string, AnyNode>()
  for (const [name, { value }] of own) {
    if (alone.has(name) || tables.has(name) || value.type === 'FunctionDeclaration') continue
    const names = new Map<string, number>()
    readNames(value, names)
    const reads = [...names.keys()]
    if (reads.some((one) => tables.has(one)) && reads.every(isFixed) && !hasFields(value, tables))
      picked.set(name, value)
  }
  return { alone, tables, picked, calls: tablesIn(program, new Map(own), shared, isFixed) }
}

/** `const ways = …` of `export const ways = …`. */
const exportedIn = (one: AnyNode): AnyNode => asNode(one.declaration) ?? one

/** Finds the comparisons that the code at a place of a file can name. */
export function comparisonsOf(tree: unknown): (at: AnyNode) => Comparisons | undefined {
  const program = asNode(tree)
  const known = new Map<AnyNode, Comparisons>()
  return (at) => {
    const part = asNodes(program?.body).find(
      (one) => Number(one.start) <= Number(at.start) && Number(at.end) <= Number(one.end),
    )
    if (!program || !part) return undefined
    const own = known.get(part) ?? comparisonsIn(part, program)
    known.set(part, own)
    return own
  }
}

/** Whether all code that reads the list `name` at the top of a file gets one with numbers in its place: see `listed.ts`. */
export function isListed(
  tree: unknown,
  name: string,
  comparisons: ((at: AnyNode) => Comparisons | undefined) | undefined,
): boolean {
  let found = false
  return (
    asNodes(asNode(tree)?.body).every((part) => {
      const names = new Map<string, number>()
      readNames(part, names)
      if (!names.has(name)) return true
      found = true
      return comparisons?.(part)?.calls.lists.has(name) === true
    }) && found
  )
}

/** Whether `code` reads a field of something else than of a table: it may have another value later. */
export function hasFields(code: AnyNode, tables: ReadonlyMap<string, unknown>): boolean {
  let found = false
  each(code, (one) => {
    if (one.type === 'MemberExpression' && !tables.has(nameOf(one.object) ?? '')) found = true
  })
  return found
}

/** What `code` gives a sort. `undefined`: nobody can tell. */
const chosen = (code: AnyNode, known: Comparisons): Chosen | undefined =>
  pickedBy<Compares>(code, {
    one: (e) => {
      const fn = FUNCTIONS.has(e.type) ? e : known.alone.get(nameOf(e) ?? '')
      return fn && { fn }
    },
    table: (name) => {
      const table = known.tables.get(name)
      return table && new Map([...table].map(([key, fn]) => [key, { fn }]))
    },
    picked: known.picked,
    // Without a comparison JavaScript orders by the texts of the items, and those of objects are all the same.
    none: (table) =>
      [...table.values()].every((one) => typeof one !== 'string' && asksForFields(one.fn))
        ? 'list'
        : 'texts',
  })

/** `rows.sort(ways[by])` with the comparisons in place. */
function sortedBy(node: AnyNode, known: Comparisons): AnyNode | undefined {
  const call = methodCall(node)
  const [callback, more] = call?.args ?? []
  if (!call || !/^(sort|toSorted)$/.test(call.name) || !callback || more) return undefined
  if (FUNCTIONS.has(unwrapTs(callback).type)) return undefined
  const all = chosen(callback, known)
  if (!all) return undefined
  const sorted = (one: Chosen): AnyNode => {
    if (one === 'list') {
      const spread = made(call.on, { type: 'SpreadElement', argument: call.on })
      return call.name === 'sort'
        ? call.on
        : made(call.on, { type: 'ArrayExpression', elements: [spread] })
    }
    if (one === 'texts') return called(node, member(node, call.on, call.name))
    if ('test' in one) {
      const { test, yes, no } = one
      const [consequent, alternate] = [sorted(yes), sorted(no)]
      return made(node, { type: 'ConditionalExpression', test, consequent, alternate })
    }
    const own = called(node, member(node, call.on, call.name), [one.fn])
    return inEitherWay(own) ?? own
  }
  // Each side is code of its own, which is changed further.
  return { ...structuredClone(sorted(all)), [ELSEWHERE]: true }
}

/** The names of a table in the place of the table, where the code needs no more of it. */
function namesInPlace(node: AnyNode, known: Comparisons): void {
  const of = namesOnly(node)
  const name = nameOf(of) ?? ''
  const names = known.tables.get(name) ?? known.calls.tables.get(name)?.entries
  if (!of || !names) return
  const properties = [...names.keys()].map((name) => {
    const key = made(of, { type: 'Literal', value: name, raw: JSON.stringify(name) })
    const value = made(of, { type: 'Literal', value: 0, raw: '0' })
    return made(of, { type: 'Property', kind: 'init', key, value, computed: false })
  })
  Object.assign(of, { type: 'ObjectExpression', name: undefined, properties })
}

/** Whether a name of `known` stands in `code`. */
export function comparesByName(code: unknown, known: Comparisons): boolean {
  if (callsOutOf(code, known.calls)) return true
  if (!known.alone.size && !known.tables.size) return false
  const { alone, tables, picked } = known
  const names = new Map<string, number>()
  readNames(code, names)
  return [...names.keys()].some((name) => alone.has(name) || tables.has(name) || picked.has(name))
}

/**
 * `const sorter = ways[by]`, of which the code only asks whether there is one: the name stands for the function. An
 * object has some functions that nobody wrote, such as `toString`.
 */
function namedInstead(
  tree: unknown,
  known: {
    readonly picked: ReadonlyMap<string, AnyNode>
    readonly tables: ReadonlyMap<string, ReadonlyMap<string, unknown>>
  },
): void {
  const tests = new Map<string, number>()
  const tested = (node: unknown): void => {
    const name = nameOf(asNode(node))
    if (name) tests.set(name, (tests.get(name) ?? 0) + 1)
  }
  each(tree, (one) => {
    if (one.type === 'UnaryExpression' && one.operator === '!') tested(one.argument)
    if (/^(If|While)Statement$|^ConditionalExpression$/.test(one.type)) tested(one.test)
  })
  const all = new Map<string, number>()
  readNames(tree, all)
  each(tree, (one) => {
    const name = one.type === 'VariableDeclarator' ? (nameOf(one.id) ?? '') : ''
    const [picks, init] = [known.picked.get(name), asNode(one.init)]
    const of = picks && unwrapTs(picks)
    const by = asNode(of?.property)
    const table = known.tables.get(nameOf(of?.object) ?? '')
    if (!init || !by || !table || of?.computed !== true || by.type !== 'Identifier') return
    if (all.get(name) !== (tests.get(name) ?? 0) + 1) return
    const text = (value: string): AnyNode =>
      made(by, { type: 'Literal', value, raw: JSON.stringify(value) })
    const is = (operator: string, right: AnyNode, then: string, alternate: AnyNode): AnyNode => {
      const test = made(by, { type: 'BinaryExpression', operator, left: by, right })
      return made(by, { type: 'ConditionalExpression', test, consequent: text(then), alternate })
    }
    const none = made(by, { type: 'ObjectExpression', properties: [] })
    const other = is('in', none, 'other', made(by, { type: 'Identifier', name: 'undefined' }))
    one.init = structuredClone(
      [...table.keys()].reduceRight(
        (alternate, key) => is('===', text(key), key || 'other', alternate),
        other,
      ),
    )
  })
}

/**
 * Writes the comparisons of `known` in place, and takes out what nothing reads any more. `isTyped`: a function is a value
 * for the target.
 */
export function comparedInPlace(
  tree: AnyNode | AnyNode[],
  known: Comparisons,
  isTyped: boolean,
): void {
  each(tree, (one) => {
    const other = one.type === 'CallExpression' ? sortedBy(one, known) : undefined
    if (!other) namesInPlace(one, known)
    if (!other) return
    for (const key of Object.keys(one)) Reflect.deleteProperty(one, key)
    Object.assign(one, other)
  })
  let left = new Map<string, number>()
  const isUnread = (one: AnyNode): boolean => {
    const [first, more] = one.type === 'VariableDeclaration' ? asNodes(one.declarations) : []
    const name = nameOf(first?.id)
    return (
      !more &&
      name !== undefined &&
      (known.tables.has(name) || known.picked.has(name) || known.calls.picked.has(name)) &&
      left.get(name) === 1
    )
  }
  const cleared = (body: unknown): void => {
    if (Array.isArray(body) && body.some((one) => isNode(one) && isUnread(one)))
      body.splice(0, body.length, ...asNodes(body).filter((one) => !isUnread(one)))
  }
  if (!isTyped) {
    const { tables, picked } = known.calls
    calledInPlace(tree, known.calls)
    const names = new Map<string, ReadonlyMap<string, unknown>>(known.tables)
    for (const [name, { entries }] of tables) names.set(name, entries)
    namedInstead(tree, { picked: new Map([...known.picked, ...picked]), tables: names })
  }
  // First what was picked from a table, then the table.
  for (let turn = 0; turn < 2; turn++) {
    left = new Map()
    readNames(tree, left)
    cleared(tree)
    each(tree, (one) => {
      if (one.type === 'BlockStatement' || one.type === 'FunctionBody') cleared(one.body)
    })
  }
}
