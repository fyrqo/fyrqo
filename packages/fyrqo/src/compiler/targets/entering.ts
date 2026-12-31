/**
 * What `set.add()`, `map.set()` and `map.delete()` give, for targets where they are statements: `rows.filter((row) =>
 * !seen.has(row.id) && seen.add(row.id))` adds in a step of its own and then says `true`. Only what is made with
 * `new Map()` or `new Set()` in a `const` counts, as methods of these names may do anything elsewhere.
 */

import { type AnyNode, asNode, asNodes, isNode, unwrapTs } from '../ast.ts'
import { nameOf, scopeNames } from '../routes.ts'
import { LOOPS, literal } from '../rust/nodes.ts'
import { called, made, member, methodCall, NOWHERE } from './made.ts'

const NEW = /^(Map|Set)$/
/** The methods that ask their function only whether something is so. */
const ASKS = /^(filter|find|findIndex|findLast|findLastIndex|some|every)$/

/** The names that are a `Map` or a `Set` of their own here: `undefined` for another variable of such a name. */
type Known = ReadonlyMap<string, string | undefined>

/** `new Map(…)` or `new Set(…)` */
function newKeyed(node: AnyNode, known: Known): AnyNode | undefined {
  const e = unwrapTs(node)
  const name = e.type === 'NewExpression' ? nameOf(e.callee) : undefined
  return name && NEW.test(name) && !known.has(name) ? e : undefined
}

/** What a variable with this value holds: also what a chain or a `reduce()` fills that begins with a new one. */
function kindFrom(value: AnyNode, known: Known): string | undefined {
  const call = methodCall(unwrapTs(value))
  const start = (call?.name === 'reduce' ? call.args[1] : undefined) ?? value
  return nameOf(newKeyed(chainOf(start)?.on ?? start, known)?.callee)
}

function namesIn(node: AnyNode, around: Known): Known {
  const statements = asNodes(node.body)
  const bound = scopeNames(node)
  if (bound.length === 0 && !/^(Program|BlockStatement|FunctionBody)$/.test(node.type))
    return around
  const known = new Map(around)
  for (const name of bound) known.set(name, undefined)
  return withMade(statements, known)
}

function withMade(statements: readonly AnyNode[], around: Known): Known {
  const known = new Map(around)
  for (const one of statements) {
    const declaration = one.type === 'ExportNamedDeclaration' ? asNode(one.declaration) : one
    if (declaration?.type !== 'VariableDeclaration') continue
    for (const { id, init } of asNodes(declaration.declarations)) {
      const [name, value] = [nameOf(id), asNode(init)]
      if (name && value)
        known.set(name, declaration.kind === 'const' ? kindFrom(value, known) : undefined)
    }
  }
  return known
}

const kindOf = (node: AnyNode, known: Known): string | undefined => {
  const e = unwrapTs(node)
  return e.type === 'Identifier' ? known.get(nameOf(e) ?? '') : undefined
}
const isKnown = (node: AnyNode, known: Known): boolean => kindOf(node, known) !== undefined

/** `set.add(a).add(b)`: what the first is called on, and the calls. */
function chainOf(node: AnyNode): { on: AnyNode; calls: AnyNode[] } | undefined {
  const calls: AnyNode[] = []
  let on = unwrapTs(node)
  for (let call = methodCall(on); call && /^(set|add)$/.test(call.name); call = methodCall(on)) {
    calls.unshift(on)
    on = unwrapTs(call.on)
  }
  return calls.length ? { on, calls } : undefined
}

const statement = (expression: AnyNode): AnyNode =>
  made(expression, { type: 'ExpressionStatement', expression })
const block = (at: AnyNode, body: AnyNode[]): AnyNode => made(at, { type: 'BlockStatement', body })

/** Each `add()` and `set()` of a chain as a statement, or `undefined` for one on something else than `isOne` says. */
export function enteringSteps(
  node: AnyNode,
  isOne: (on: AnyNode) => boolean,
): AnyNode[] | undefined {
  const chain = chainOf(node)
  if (!chain || !isOne(chain.on)) return undefined
  return chain.calls.map((call) => {
    const { name, args } = methodCall(call) ?? { name: '', args: [] }
    return statement(called(call, member(call, chain.on, name), args))
  })
}

const steps = (node: AnyNode, known: Known): AnyNode[] | undefined =>
  enteringSteps(node, (on) => isKnown(on, known))

/** `new Map().set(a, 1).set(b, 2)` as `new Map([[a, 1], [b, 2]])`. */
function filledAtOnce(node: AnyNode, known: Known): AnyNode | undefined {
  const chain = chainOf(node)
  const make = chain && newKeyed(chain.on, known)
  if (!chain || !make) return undefined
  const isMap = nameOf(make.callee) === 'Map'
  const [from, more] = asNodes(make.arguments)
  if (more || from?.type === 'SpreadElement') return undefined
  const items = chain.calls.map((call) => {
    const { name, args } = methodCall(call) ?? { name: '', args: [] }
    const isRight = name === (isMap ? 'set' : 'add') && args.length === (isMap ? 2 : 1)
    if (!isRight || args.some(({ type }) => type === 'SpreadElement')) return undefined
    return isMap ? made(call, { type: 'ArrayExpression', elements: args }) : args[0]
  })
  const all = items.filter((item) => item !== undefined)
  if (all.length !== items.length) return undefined
  const first = from ? [made(from, { type: 'SpreadElement', argument: from })] : []
  const list = made(make, { type: 'ArrayExpression', elements: [...first, ...all] })
  return { ...make, arguments: [list] }
}

const says = (at: AnyNode, value: boolean): AnyNode =>
  made(at, { type: 'ReturnStatement', argument: made(at, { type: 'Literal', value }) })

/** The statements that return whether `node` is so, or `undefined` when it changes nothing on the way. */
function answering(node: AnyNode, known: Known): AnyNode[] | undefined {
  const e = unwrapTs(node)
  const added = steps(e, known)
  if (added) return [...added, says(e, true)]
  const when = (test: AnyNode, then: AnyNode[]): AnyNode =>
    made(test, { type: 'IfStatement', test, consequent: block(test, then), alternate: null })
  const back = (value: AnyNode): AnyNode[] => [
    made(value, { type: 'ReturnStatement', argument: value }),
  ]
  const [left, right, test] = [asNode(e.left), asNode(e.right), asNode(e.test)]
  if (e.type === 'LogicalExpression' && left && right && e.operator !== '??') {
    const rest = answering(right, known)
    if (!rest || answering(left, known)) return undefined
    const asked = unwrapTs(left)
    const isNot = asked.type === 'UnaryExpression' && asked.operator === '!'
    const not =
      (isNot && asNode(asked.argument)) ||
      made(left, { type: 'UnaryExpression', operator: '!', prefix: true, argument: left })
    return e.operator === '&&'
      ? [when(not, [says(left, false)]), ...rest]
      : [when(left, [says(left, true)]), ...rest]
  }
  const [yes, no] = [asNode(e.consequent), asNode(e.alternate)]
  if (e.type === 'ConditionalExpression' && test && yes && no) {
    const [then, otherwise] = [answering(yes, known), answering(no, known)]
    if (!then && !otherwise) return undefined
    return [when(test, then ?? back(yes)), ...(otherwise ?? back(no))]
  }
  return undefined
}

/** The `return`s of a function that is called with each item, whose answers say only whether something is so. */
function asked(node: AnyNode): AnyNode | undefined {
  const call = methodCall(node)
  const callback = call && ASKS.test(call.name) ? call.args[0] : undefined
  const f = callback && unwrapTs(callback)
  return f && /^(Arrow)?FunctionExpression$/.test(f.type) && !f.async && !f.generator
    ? f
    : undefined
}

/** A literal, a name or a field of one: `row.id`. */
function isPlain(node: AnyNode): boolean {
  const e = unwrapTs(node)
  const on = e.type === 'MemberExpression' && !e.computed && !e.optional && asNode(e.object)
  return !!literal(e) || e.type === 'Identifier' || (!!on && isPlain(on))
}

/** `const had = map.delete(key)` and `if (map.delete(key))`: whether it is there, and then it is gone. */
function deleted(one: AnyNode, known: Known): AnyNode[] | undefined {
  const deleting = (node: AnyNode | undefined) => {
    const call = node && methodCall(unwrapTs(node))
    const [key, more] = call?.args ?? []
    if (!node || call?.name !== 'delete' || !key || more || !isKnown(call.on, known))
      return undefined
    // It is read twice.
    if (!isPlain(key)) return undefined
    // It stands behind the question, which reads what this changes.
    const again = called(node, member(node, { ...call.on }, 'delete'), [structuredClone(key)])
    const gone = statement({ ...again, start: node.end, end: node.end })
    return { has: called(node, member(node, call.on, 'has'), [key]), gone }
  }
  const [declarator, second] = asNodes(one.declarations)
  if (one.type === 'VariableDeclaration') {
    const step = second ? undefined : deleting(asNode(declarator?.init))
    if (!step || !declarator) return undefined
    declarator.init = step.has
    return [one, step.gone]
  }
  const part = one.type === 'IfStatement' ? 'test' : 'argument'
  if (one.type !== 'IfStatement' && one.type !== 'ReturnStatement') return undefined
  const whole = asNode(one[part])
  const not = whole?.type === 'UnaryExpression' && whole.operator === '!' ? whole : undefined
  const step = deleting(not ? asNode(not.argument) : whole)
  if (!step) return undefined
  const had = { type: 'Identifier', name: '__had', ...NOWHERE }
  const id = made(step.has, { type: 'VariableDeclarator', id: had, init: step.has })
  const held = made(step.has, { type: 'VariableDeclaration', kind: 'const', declarations: [id] })
  one[part] = not ? { ...not, argument: { ...had } } : { ...had }
  return [block(one, [held, step.gone, one])]
}

/** Whether a `return` in `code` gives something, or stands in a loop, where `continue` means that one. */
function isBound(code: unknown, inLoop = false): boolean {
  if (Array.isArray(code)) return code.some((one) => isBound(one, inLoop))
  if (!isNode(code) || /Function/.test(code.type)) return false
  if (code.type === 'ReturnStatement') return inLoop || !!code.argument
  const inside = inLoop || LOOPS.has(code.type) || code.type === 'ForInStatement'
  return Object.entries(code).some(([key, part]) => key !== 'parent' && isBound(part, inside))
}

function goOn(code: unknown): void {
  if (Array.isArray(code)) for (const one of code) goOn(one)
  if (!isNode(code) || /Function/.test(code.type)) return
  if (code.type === 'ReturnStatement')
    Object.assign(code, { type: 'ContinueStatement', argument: null, label: null })
  else for (const [key, part] of Object.entries(code)) if (key !== 'parent') goOn(part)
}

/** `map.forEach((value, key) => …)` as `for (const [key, value] of map) …`. */
function loopOver(one: AnyNode, known: Known, changes: boolean): AnyNode | undefined {
  const call = methodCall(asNode(one.expression))
  const is = call?.name === 'forEach' ? kindOf(call.on, known) : undefined
  const [callback, that] = call?.args ?? []
  const f = callback && unwrapTs(callback)
  const [value, key, more] = asNodes(f?.params)
  const body = asNode(f?.body)
  if (!call || !is || that || !f || !body || !value || more || (is === 'Set' && key))
    return undefined
  if (!/^(Arrow)?FunctionExpression$/.test(f.type) || f.async || f.generator) return undefined
  if ([value, key].some((param) => param && /^(Assignment|Rest)/.test(param.type))) return undefined
  const isBlock = /^(BlockStatement|FunctionBody)$/.test(body.type)
  if (isBlock && isBound(body.body)) return undefined
  if (changes && isBlock) goOn(body.body)
  const id = key ? made(key, { type: 'ArrayPattern', elements: [key, value] }) : value
  const declarator = made(id, { type: 'VariableDeclarator', id, init: null })
  const left = made(id, { type: 'VariableDeclaration', kind: 'const', declarations: [declarator] })
  const right = is === 'Map' && !key ? called(call.on, member(call.on, call.on, 'values')) : call.on
  const inside = isBlock ? { ...body, type: 'BlockStatement' } : block(body, [statement(body)])
  return made(one, { type: 'ForOfStatement', left, right, body: inside })
}

function change(node: AnyNode, other: AnyNode): void {
  for (const key of Object.keys(node)) Reflect.deleteProperty(node, key)
  Object.assign(node, other)
}

type Target = 'duoryn' | 'rust'

/** What a look at the code does, or only finds out whether there is something to do. */
interface Look {
  readonly changes: boolean
  /** Duoryn needs a step of its own for `delete()` as well, and Rust a loop for `forEach()`. */
  readonly target: Target
  found: boolean
}

function visit(code: unknown, around: Known, look: Look): void {
  if (look.found && !look.changes) return
  if (Array.isArray(code)) {
    for (const one of code) visit(one, around, look)
    if (look.target === 'rust' || !code.every(isNode)) return
    const next = code.flatMap((one) => deleted(one, around) ?? [one])
    if (next.length !== code.length || next.some((one, i) => one !== code[i])) {
      look.found = true
      code.splice(0, code.length, ...next)
    }
    return
  }
  if (!isNode(code)) return
  const known = namesIn(code, around)
  for (const [key, part] of Object.entries(code)) if (key !== 'parent') visit(part, known, look)
  const replaced = (node: AnyNode, other: AnyNode | undefined): void => {
    if (!other) return
    look.found = true
    if (look.changes) change(node, other)
  }
  if (code.type === 'ExpressionStatement') {
    const all = steps(asNode(code.expression) ?? code, known)
    if (all && all.length > 1) replaced(code, block(code, all))
    else if (look.target === 'rust') replaced(code, loopOver(code, known, look.changes))
    return
  }
  const f = asked(code)
  const body = asNode(f?.body)
  if (f && body) {
    const inside = namesIn(f, known)
    const isBlock = /^(BlockStatement|FunctionBody)$/.test(body.type)
    const all = isBlock ? undefined : answering(body, inside)
    if (all) replaced(f, { ...f, body: block(body, all), expression: false })
    if (isBlock) returning(asNodes(body.body), withMade(asNodes(body.body), inside), replaced)
  }
  if (code.type === 'CallExpression') replaced(code, filledAtOnce(code, known))
}

/** The `return`s among the statements of such a function, also in an `if`. */
function returning(
  statements: readonly AnyNode[],
  known: Known,
  replaced: (node: AnyNode, other: AnyNode | undefined) => void,
): void {
  for (const one of statements) {
    const argument = one.type === 'ReturnStatement' ? asNode(one.argument) : undefined
    const all = argument && answering(argument, known)
    if (all) replaced(one, block(one, all))
    else if (one.type === 'IfStatement')
      returning(
        [one.consequent, one.alternate].flatMap((part) => asNode(part) ?? []),
        known,
        replaced,
      )
    else if (one.type === 'BlockStatement')
      returning(asNodes(one.body), withMade(asNodes(one.body), known), replaced)
  }
}

/** The code with what stands at its top, so that the names of a list of statements are known. */
const whole = (code: unknown): unknown =>
  Array.isArray(code) ? { type: 'BlockStatement', body: code, ...NOWHERE } : code

/** Whether `entered` would write some of `code` another way. */
export function isEntered(code: unknown, target: Target): boolean {
  const look = { changes: false, target, found: false }
  visit(whole(code), new Map(), look)
  return look.found
}

/** Writes such code another way, for a target that has no form for it. */
export function entered(code: unknown, target: Target): void {
  visit(whole(code), new Map(), { changes: true, target, found: false })
}
