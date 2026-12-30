/**
 * Lists that hold functions, `rules.every((rule) => rule(row))`, for a target where no value holds one. Each function gets
 * a name of its own and stands in the list as its number, and where code calls one, the number says which:
 * `rule === 1 ? rules_1(row) : rules_2(row)`.
 */

import { type AnyNode, asNode, asNodes, isNode, unwrapTs } from '../ast.ts'
import { nameOf, scopeNames } from '../routes.ts'
import { FUNCTIONS } from '../rust/answers.ts'
import { ELSEWHERE } from './comparisons.ts'
import { made, named } from './made.ts'
import { type Declared, type Entry, isPlain, ownCall } from './tables.ts'
import { each, readNames } from './walk.ts'

/** A list whose items are functions, or objects with the same functions in the fields `fields`. */
export interface Listed {
  /** `const rules_1 = …`, and the list with the numbers. */
  readonly declared: readonly AnyNode[]
  /** The name of the list with the numbers. */
  readonly name: string
  /** What stands for each number: of the items, or of each field. */
  readonly calls: ReadonlyMap<string, readonly Entry[]>
  /** It stands at the top of the file, where other functions read it as well. */
  readonly isShared: boolean
}

/** `free`: a name like this one that nothing has yet. `isFixed`: whether a name is the same wherever it is read. */
interface Names {
  readonly free: (name: string) => string
  readonly isFixed: (name: string) => boolean
}

/** The key in `Listed.calls` for items that are functions themselves. */
const ITEM = ''

const OF_EACH = /^(map|flatMap|filter|some|every|find|findIndex|findLast|findLastIndex|forEach)$/
const SAME_ITEMS = /^(filter|slice|toReversed)$/

const number = (at: AnyNode, value: number): AnyNode =>
  made(at, { type: 'Literal', value, raw: String(value) })

const isFunction = (e: AnyNode): boolean =>
  FUNCTIONS.has(e.type) || e.type === 'FunctionDeclaration'

/** Reads `[(row) => row.id > 1, isFresh]` or `[{ name: 'id', ok: (row) => row.id > 1 }]`. */
function listOf(
  name: string,
  { value, scope }: Declared,
  program: unknown,
  own: ReadonlyMap<string, Declared>,
  { free, isFixed }: Names,
): Listed | undefined {
  const list = unwrapTs(value)
  if (list.type !== 'ArrayExpression' || !Array.isArray(list.elements)) return undefined
  const items = list.elements.map(asNode)
  const declared: AnyNode[] = []
  const calls = new Map<string, Entry[]>()
  const isShared = scope === program
  /** The number of the function `given`. `undefined`: it is something else. `null`: it has no form. */
  const numbered = (given: AnyNode, field: string): AnyNode | undefined | null => {
    const e = unwrapTs(given)
    const other = e.type === 'Identifier' ? own.get(nameOf(e) ?? '') : undefined
    const fn = other ? unwrapTs(other.value) : e
    if (!isFunction(fn)) return undefined
    if (!isPlain(fn)) return null
    const all = calls.get(field) ?? []
    const takes = asNodes(fn.params).length
    if (other) all.push({ callee: e, takes })
    else {
      // One of the file is written into the function that calls it: what it reads has to be the same there.
      const names = new Map<string, number>()
      readNames(fn, names)
      const inner = new Set<string>()
      each(fn, (one) => {
        for (const bound of scopeNames(one)) inner.add(bound)
      })
      if (isShared && [...names.keys()].some((one) => !inner.has(one) && !isFixed(one))) return null
      const id = named(e, free(`${name}_${field}${all.length + 1}`))
      const declarator = made(e, { type: 'VariableDeclarator', id, init: fn })
      declared.push(
        made(e, { type: 'VariableDeclaration', kind: 'const', declarations: [declarator] }),
      )
      all.push({ callee: id, takes })
    }
    calls.set(field, all)
    return number(e, all.length)
  }
  const elements: AnyNode[] = []
  for (const item of items) {
    const e = item && unwrapTs(item)
    if (!e || e.type === 'SpreadElement') return undefined
    const own1 = numbered(e, ITEM)
    if (own1 === null) return undefined
    if (own1) elements.push(own1)
    else if (e.type !== 'ObjectExpression') return undefined
    else {
      const properties: AnyNode[] = []
      for (const one of asNodes(e.properties)) {
        const [field, given] = [nameOf(one.key), asNode(one.value)]
        if (one.type !== 'Property' || one.computed === true || one.kind !== 'init')
          return undefined
        if (!field || !given) return undefined
        const to = numbered(given, field)
        if (to === null) return undefined
        properties.push(to ? { ...one, value: to, shorthand: false, method: false } : one)
      }
      elements.push({ ...e, properties })
    }
  }
  // Each item has each of the functions, so one of them runs at each call.
  if (!calls.size || [...calls.values()].some((all) => all.length !== items.length))
    return undefined
  const listName = free(`${name}_all`)
  const id = named(list, listName)
  const init = { ...list, elements }
  const declarator = made(list, { type: 'VariableDeclarator', id, init })
  declared.push(
    made(list, { type: 'VariableDeclaration', kind: 'const', declarations: [declarator] }),
  )
  return { declared, name: listName, calls, isShared }
}

/** Follows a list through the code `tree`, and finds where its functions are called. */
class Follower {
  /** The calls of a function, by the field that has it. */
  readonly found: { readonly call: AnyNode; readonly field: string }[] = []
  readonly lists: AnyNode[] = []
  private readonly parents = new Map<AnyNode, AnyNode>()

  constructor(
    private readonly tree: unknown,
    private readonly listed: Listed,
  ) {
    each(tree, (one) => {
      for (const [key, part] of Object.entries(one))
        if (key !== 'parent')
          for (const inner of Array.isArray(part) ? part : [part])
            if (isNode(inner)) this.parents.set(inner, one)
    })
  }

  /** Whether the code uses the list `name` only in ways that are known here. */
  follows(name: string): boolean {
    return this.names(this.tree, name).every((one) => {
      this.lists.push(one)
      return this.list(one)
    })
  }

  /** Where `name` is read in `scope`, but not where it is declared. */
  private names(scope: unknown, name: string): AnyNode[] {
    const out: AnyNode[] = []
    each(scope, (one) => {
      if (nameOf(one) !== name || one.type !== 'Identifier') return
      const above = this.parents.get(one)
      if (above?.type === 'VariableDeclarator' && above.id === one) return
      const isField =
        (above?.type === 'MemberExpression' && above.property === one) ||
        (above?.type === 'Property' && above.key === one && above.value !== one)
      if (!isField || above?.computed === true) out.push(one)
    })
    return out
  }

  /** What stands around `node`, without what only TypeScript has. */
  private around(node: AnyNode): { at: AnyNode; inner: AnyNode } | undefined {
    let [inner, at] = [node, this.parents.get(node)]
    while (at && (/^TS/.test(at.type) || /^(Parenthesized|Chain)Expression$/.test(at.type)))
      [inner, at] = [at, this.parents.get(at)]
    return at && { at, inner }
  }

  /** Whether `node`, which is the list or some of its items, is used in a known way. */
  private list(node: AnyNode): boolean {
    const { at, inner } = this.around(node) ?? {}
    if (!at) return false
    if (at.type === 'ForOfStatement' && at.right === inner && at.await !== true) {
      const [one] = asNodes(asNode(at.left)?.declarations)
      return this.bound(asNode(one?.id), at.body)
    }
    if (at.type === 'VariableDeclarator') return this.kept(at, (one) => this.list(one))
    if (at.type !== 'MemberExpression' || at.object !== inner || at.computed === true) return false
    const name = nameOf(at.property) ?? ''
    if (name === 'length') return true
    const call = this.around(at)
    if (call?.at.type !== 'CallExpression' || call.at.callee !== call.inner) return false
    if (name === 'slice' || name === 'toReversed') return this.list(call.at)
    const callback = asNode(asNodes(call.at.arguments)[0])
    const place = name === 'reduce' ? 1 : OF_EACH.test(name) ? 0 : undefined
    if (!callback || place === undefined || !FUNCTIONS.has(callback.type)) return false
    const params = asNodes(callback.params)
    // The list itself comes last.
    if (params.length > place + 2 || params.some((one) => one.type === 'RestElement')) return false
    if (params[place] && !this.bound(params[place], callback.body)) return false
    if (SAME_ITEMS.test(name)) return this.list(call.at)
    return /^find(Last)?$/.test(name) ? this.item(call.at) : true
  }

  /** The name of the item in `body`: `rule`, or `{ name, ok }`. */
  private bound(id: AnyNode | undefined, body: unknown): boolean {
    if (id?.type === 'Identifier') return this.read(nameOf(id) ?? '', body, (one) => this.item(one))
    if (id?.type !== 'ObjectPattern') return false
    return asNodes(id.properties).every((one) => {
      const [field, to] = [nameOf(one.key), asNode(one.value)]
      if (one.type !== 'Property' || one.computed === true || !field) return false
      if (!this.listed.calls.has(field)) return true
      return (
        to?.type === 'Identifier' && this.read(nameOf(to) ?? '', body, (at) => this.fn(at, field))
      )
    })
  }

  private read(name: string, body: unknown, use: (one: AnyNode) => boolean): boolean {
    let again = false
    each(body, (one) => {
      if (scopeNames(one).includes(name)) again = true
    })
    return !again && this.names(body, name).every(use)
  }

  /** `const broken = …`, whose name has the items or one of them. */
  private kept(declarator: AnyNode, use: (one: AnyNode) => boolean): boolean {
    const name = nameOf(declarator.id)
    const kind = this.parents.get(declarator)?.kind
    if (!name || kind !== 'const') return false
    let times = 0
    each(this.tree, (one) => {
      if (one.type === 'VariableDeclarator' && nameOf(one.id) === name) times++
    })
    return times === 1 && this.names(this.tree, name).every(use)
  }

  /** Whether an item is only asked for its fields, or whether it is there, or called. */
  private item(node: AnyNode): boolean {
    if (this.listed.calls.has(ITEM)) return this.fn(node, ITEM)
    const { at, inner } = this.around(node) ?? {}
    if (!at) return false
    if (at.type === 'VariableDeclarator') return this.kept(at, (one) => this.item(one))
    if (/^(If|Conditional)/.test(at.type)) return at.test === inner
    if (at.type === 'UnaryExpression') return at.operator === '!'
    if (at.type !== 'MemberExpression' || at.object !== inner || at.computed === true) return false
    const field = nameOf(at.property) ?? ''
    return !this.listed.calls.has(field) || (at.optional !== true && this.fn(at, field))
  }

  /** Whether the function `node` is called. */
  private fn(node: AnyNode, field: string): boolean {
    const { at, inner } = this.around(node) ?? {}
    if (at?.type !== 'CallExpression' || at.callee !== inner || at.optional === true) return false
    this.found.push({ call: at, field })
    return true
  }
}

/** The lists of functions among `own`, the names that stay what they are. */
export function listsIn(
  program: unknown,
  own: ReadonlyMap<string, Declared>,
  shared: ReadonlySet<string | undefined>,
  { free, isFixed }: Names,
): Map<string, Listed> {
  const lists = new Map<string, Listed>()
  for (const [name, one] of own) {
    const listed = shared.has(name) ? undefined : listOf(name, one, program, own, { free, isFixed })
    if (listed && new Follower(one.scope, listed).follows(name)) lists.set(name, listed)
  }
  return lists
}

const isDeclaration = (one: unknown, name: string): boolean => {
  const [first, more] =
    isNode(one) && one.type === 'VariableDeclaration' ? asNodes(one.declarations) : []
  return !more && nameOf(first?.id) === name
}

/** Writes the lists in `tree` with numbers, and the functions as functions of their own. */
export function numberedInPlace(tree: AnyNode[], lists: ReadonlyMap<string, Listed>): void {
  for (const [name, listed] of lists) {
    const names = new Map<string, number>()
    readNames(tree, names)
    if (!names.has(name)) continue
    const follower = new Follower(tree, listed)
    if (!follower.follows(name)) continue
    for (const { call, field } of follower.found) {
      const callee = asNode(call.callee)
      const all = listed.calls.get(field) ?? []
      const last = all.at(-1)
      if (!callee || !last) continue
      const args = asNodes(call.arguments)
      const which = unwrapTs(callee)
      const other = all.slice(0, -1).reduceRight<AnyNode>(
        (alternate, fn, i) => {
          const right = number(call, i + 1)
          const test = made(call, { type: 'BinaryExpression', operator: '===', left: which, right })
          const consequent = ownCall(call, fn, args)
          return made(call, { type: 'ConditionalExpression', test, consequent, alternate })
        },
        ownCall(call, last, args),
      )
      const own = { ...structuredClone(other), [ELSEWHERE]: true }
      for (const key of Object.keys(call)) Reflect.deleteProperty(call, key)
      Object.assign(call, own)
    }
    for (const one of follower.lists) one.name = listed.name
    const declared = structuredClone([...listed.declared])
    const put = (body: unknown): void => {
      const at = Array.isArray(body) ? body.findIndex((one) => isDeclaration(one, name)) : -1
      if (Array.isArray(body) && at >= 0) body.splice(at, 1, ...declared)
    }
    if (listed.isShared) tree.unshift(...declared)
    else {
      put(tree)
      each(tree, (one) => {
        if (one.type === 'BlockStatement' || one.type === 'FunctionBody') put(one.body)
      })
    }
  }
}
