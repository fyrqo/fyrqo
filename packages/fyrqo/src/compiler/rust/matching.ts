/**
 * Regular expressions where an app uses them: `/^\d+$/.test(id)`, `text.replace(WORD, '-')`. Each use is a
 * `fyrqo::js::Pattern` of its own, made once for a process. An expression is no value in Rust, and neither is what
 * `.match()` gives without the flag `g`: a list with an `index` and `groups`. Code may look at such a list, and what
 * would hand it on is refused.
 */
import { asNode, type Spanned, unwrapTs, walk } from '../ast.ts'
import { nameOf } from '../routes.ts'
import { held, type Known, leaf, type Step, type Value } from '../targets/form.ts'
import type { Method } from '../targets/methods.ts'
import type { Emitter, Node, Scope } from './emit.ts'
import { isPlain, knownOf } from './known.ts'
import { memberName, unwrapChain } from './members.ts'
import { isFn, literal } from './nodes.ts'
import { type Looks, type Translated, translate, Unmatched } from './patterns.ts'
import { applied, borrow, receiver, refer, rust, rustStr, taking } from './print.ts'
import { PATTERNS } from './rules/patterns.ts'

/** An expression as the code has it. */
export interface Written {
  source: string
  flags: string
  /** The `const` it is read from. */
  name?: string
  /** Other calls may have moved the place where JavaScript goes on in it. */
  moves?: boolean
}

/** What is known of a list that `.match()` gave. */
export interface Found {
  /** Its groups by number, or `undefined` where it may be of two expressions. */
  names: Translated['groups'] | undefined
  /** The variable for where it was found. */
  at?: string
  /** It is not the list, but its `groups`. */
  groups?: boolean
}

type Names = { get(name: string): unknown }
type MatchEmitter = Pick<
  Emitter,
  | 'arity'
  | 'bind'
  | 'body'
  | 'ctx'
  | 'fail'
  | 'fnBodyValue'
  | 'indexed'
  | 'iterated'
  | 'link'
  | 'looked'
  | 'methodOn'
  | 'uid'
  | 'value'
>

/** The methods of a text that take an expression. */
const OF_TEXT: Readonly<Record<string, Method>> = Object.fromEntries(
  (
    [
      ['match', 1],
      ['matchAll', 1],
      ['replace', 2],
      ['replaceAll', 2],
      ['search', 1],
      ['split', 2],
    ] as const
  ).map(([name, max]) => [name, { on: ['text'], max }]),
)
/** The methods of a list whose function only looks at the items: none of them gives one back. */
const LOOKING: ReadonlySet<string> = new Set(['every', 'findIndex', 'flatMap', 'map', 'some'])

const U = 'fyrqo::Value::Undefined'

/** `new RegExp(…)`, unless the app has a name of its own for it. */
const isMade = (e: Node, own: Names): boolean =>
  e.type === 'NewExpression' && nameOf(e.callee) === 'RegExp' && !own.get('RegExp')

/** A text that is written in the code, also in pieces: `'^a' + 'b$'`. */
function textOf(node: Node): string | undefined {
  const e = unwrapTs(node)
  const written = literal(e)?.value
  if (typeof written === 'string') return written
  if (e.type !== 'BinaryExpression' || e.operator !== '+') return undefined
  const [left, right] = [textOf(e.left), textOf(e.right)]
  return left === undefined || right === undefined ? undefined : left + right
}

/** The expression that is written at `node`: `/a/g`, `new RegExp('a', 'g')`. */
export function writtenPattern(node: Node, own: Names): Written | undefined {
  const e = unwrapTs(node)
  if (e.type === 'Literal' && e.regex) return { source: e.regex.pattern, flags: e.regex.flags }
  if (!isMade(e, own) || e.arguments.length === 0 || e.arguments.length > 2) return undefined
  const [source, flags = '']: (string | undefined)[] = e.arguments.map(textOf)
  return source === undefined || (e.arguments.length > 1 && flags === undefined)
    ? undefined
    : { source, flags }
}

/**
 * Whether code of the module `program` does more with the expression `name` than give it to a method of a text: only
 * then can the place where it goes on be another than the start.
 */
export function isMoved(program: Spanned, name: string): boolean {
  let moved = false
  walk(program, (node, parent) => {
    if (nameOf(node) !== name) return !moved
    const by = parent.type === 'CallExpression' ? asNode(Reflect.get(parent, 'callee')) : undefined
    const given =
      by?.type === 'MemberExpression' && Object.hasOwn(OF_TEXT, nameOf(by.property) ?? '')
    if (!given && !(parent.type === 'VariableDeclarator' && Reflect.get(parent, 'id') === node))
      moved = true
    return !moved
  })
  return moved
}

/** The expression that `node` is or names. */
function patternIn(node: Node | undefined, scope: Scope): Written | undefined {
  const e = node && unwrapTs(node)
  if (e?.type !== 'Identifier') return e && writtenPattern(e, scope)
  const b = scope.get(e.name)
  return b?.kind === 'pattern' ? b.written : undefined
}

/** The same where it is used, which stops the build at one that nobody can tell. */
export function patternAt(
  em: Pick<Emitter, 'fail'>,
  node: Node | undefined,
  scope: Scope,
  asks = false,
): Written | undefined {
  const written = patternIn(node, scope)
  if (node && !written && isMade(unwrapTs(node), scope)) em.fail(node, PATTERNS.made())
  const { name, moves } = written ?? {}
  if (node && name !== undefined && (moves || (asks && written?.flags.includes('g'))))
    em.fail(node, PATTERNS.remembers(name))
  return written
}

/** What a regular expression as a value is refused with. */
export const asValue = (node: Node, scope: Scope) =>
  isMade(unwrapTs(node), scope) && !patternIn(node, scope) ? PATTERNS.made() : PATTERNS.leaves()

/** The block around a use of the pattern, which is `__P` in it. */
function using(em: MatchEmitter, at: Node, written: Written, looks: Looks) {
  try {
    const pattern = translate(written.source, written.flags, looks)
    const names = pattern.groups.flatMap((name, i) =>
      name ? [`(${rustStr(name)}, ${i + 1})`] : [],
    )
    const make = pattern.halves ? 'of_halves' : 'new'
    const made = `fyrqo::js::Pattern::${make}(${rustStr(pattern.rust)}, &[${names.join(', ')}])`
    const block = (code: string): string => `{ static __P: fyrqo::js::Pattern = ${made}; ${code} }`
    return { pattern, block }
  } catch (error) {
    if (error instanceof Unmatched) return em.fail(at, error.why)
    throw error
  }
}

/** `/a/.test(text)`, `text.match(/a/)` and the like, or `undefined` when no expression has a part in it. */
export function patternCall(em: MatchEmitter, e: Node, scope: Scope): string | undefined {
  const callee = unwrapTs(e.callee)
  if (callee.type !== 'MemberExpression' || callee.computed) return undefined
  const name: string = callee.property.name
  const asks = name === 'test' || name === 'exec'
  const own = patternAt(em, callee.object, scope, asks)
  const [first]: Node[] = e.arguments
  if (own) {
    if (!asks) return em.fail(callee.property, PATTERNS.member(name))
    em.arity(e, 1, `.${name}()`)
    const text = first ? refer(em.value(first, scope)) : `&${U}`
    if (name === 'exec') return foundOnce(em, e, own, (use) => use(text))
    return using(em, callee.object, own, {}).block(`fyrqo::Value::Bool(__P.test(${text}))`)
  }
  const method = Object.hasOwn(OF_TEXT, name) ? OF_TEXT[name] : undefined
  const written = method && patternAt(em, first, scope)
  if (!method || !written || !first) return undefined
  em.arity(e, method.max, `.${name}()`)
  const all = written.flags.includes('g')
  if (/All$/.test(name) && !all) em.fail(first, PATTERNS.noGlobal(name))
  /** The call on the text, which is there and has the method. */
  const call = (code: (text: string, more: string) => string): string => {
    const on = em.methodOn(em.link(callee.object, callee.optional, scope, callee), method, callee)
    const more: Node | undefined = e.arguments[1]
    const args = more && !isFn(unwrapTs(more)) ? [em.value(more, scope)] : []
    const helpers =
      on.sure || !more || args.length === 0 || isPlain(more, scope)
        ? undefined
        : { on: em.uid('__r'), args: [em.uid('__a')] }
    return applied({ on, args, helpers }, method, (_, [given = U], text) => code(text, `&${given}`))
  }
  switch (name) {
    case 'search':
      return using(em, first, written, {}).block(call((text) => `__P.search(${text})`))
    case 'split': {
      const looks = { groups: true, pieces: true, between: true, all: true }
      const { block } = using(em, first, written, looks)
      return block(call((text, limit) => `__P.split(${text}, ${limit})`))
    }
    case 'match':
      if (!all) return foundOnce(em, e, written, call)
      return using(em, first, written, { pieces: true, all }).block(
        call((text) => `__P.list(${text})`),
      )
    case 'matchAll': {
      if (!em.looked.has(e)) em.fail(e, PATTERNS.every())
      const { block } = using(em, first, written, { groups: true, pieces: true, all })
      return block(call((text) => `__P.${em.indexed.has(e) ? 'all_at' : 'all'}(${text})`))
    }
    default:
      return replaced(em, e, written, scope, call)
  }
}

/** What `.match()` or `.exec()` gives without the flag `g`. */
function foundOnce(
  em: MatchEmitter,
  e: Node,
  written: Written,
  call: (code: (text: string) => string) => string,
): string {
  const callee = unwrapTs(e.callee)
  if (!em.looked.has(e) && !em.iterated.has(e)) em.fail(e, PATTERNS.found(callee.property.name))
  const at = em.indexed.get(e)
  const { block } = using(em, e, written, { groups: true, pieces: true })
  const use = (text: string): string =>
    at === undefined ? `__P.found(${text})` : `__P.found_at(${text}, &mut ${at})`
  return block(call(use))
}

/** `text.replace(/a/g, 'b')`, `text.replace(/a/g, (found) => …)`. */
function replaced(
  em: MatchEmitter,
  e: Node,
  written: Written,
  scope: Scope,
  call: (code: (text: string, more: string) => string) => string,
): string {
  const [at, more]: Node[] = e.arguments
  const all = written.flags.includes('g')
  const looks = { pieces: true, between: true, all }
  const by = more && unwrapTs(more)
  const b = by?.type === 'Identifier' ? scope.get(by.name) : undefined
  const value = by?.type !== 'Identifier' || b?.kind === 'value' || by.name === 'undefined'
  if (!value && (!b || /^(builtin|closure|fn|npm|program|rust|stays)$/.test(b.kind)))
    em.fail(more ?? e, PATTERNS.replacer())
  if (!by || !isFn(by)) {
    const text = by && literal(by)?.value
    const groups = typeof text !== 'string' || text.includes('$')
    const { block } = using(em, at ?? e, written, { ...looks, groups })
    return block(call((on, given) => `__P.replace(${on}, ${given}, ${all})`))
  }
  if (by.async) em.fail(by, PATTERNS.replacer())
  const params: Node[] = by.params
  const { pattern, block } = using(em, at ?? e, written, { ...looks, groups: params.length > 1 })
  const rest = params.find((param) => param.type === 'RestElement')
  if (rest) em.fail(rest, PATTERNS.replacer())
  const count = pattern.groups.length
  // After the groups come the position and the text, then the named groups.
  if (params.length > count + 3 && pattern.groups.some((name) => name !== undefined))
    em.fail(params[count + 3] ?? by, PATTERNS.replacer())
  const [work, inner] = [em.uid('__w'), scope.child()]
  const takes = params.flatMap((param, i) => {
    const known: Known | undefined = i === 0 ? 'text' : i === count + 1 ? 'number' : undefined
    return em.bind(param, leaf(`${work}.given(${i})`), inner, { known })
  })
  const gives = rust(em.fnBodyValue(by, inner))
  const start = call((on) => `let mut ${work} = __P.replacing(${on}, ${all}, ${params.length});`)
  return block(
    `${start} while ${work}.turn() { ${taking(takes)} ${work}.put(&${gives}); } ${work}.done()`,
  )
}

/** The item `i` of the list in the helper `name`. */
const part = (name: string, i: number, { start: at }: Node): Value => ({
  op: 'field',
  of: held(name),
  known: 'some',
  name: String(i),
  at,
})

/* ---------------------------------------------------------------- what was found */

/** Notes that code only looks at what `node` gives: a member of it, or whether it is there. */
export function look(em: Pick<Emitter, 'looked'>, node: Node): void {
  const e = unwrapTs(node)
  em.looked.add(e)
  if (e.type === 'ChainExpression') look(em, e.expression)
  const sides: Record<string, string[]> = {
    ConditionalExpression: ['consequent', 'alternate'],
    LogicalExpression: ['left', 'right'],
  }
  for (const side of sides[e.type] ?? []) look(em, e[side])
}

/** The same for `const { year } = node`, which reads fields. A list that was found has other ones in JavaScript. */
export function lookInto(em: Pick<Emitter, 'looked'>, node: Node, scope: Scope): void {
  if (!foundIn(node, scope)) look(em, node)
}

/** The method when `e` calls one that gives such a list. */
function givesFound(e: Node, scope: Scope): Written | undefined {
  const callee = e.type === 'CallExpression' ? unwrapTs(e.callee) : undefined
  if (callee?.type !== 'MemberExpression' || callee.computed) return undefined
  if (callee.property.name === 'exec') return patternIn(callee.object, scope)
  const written = callee.property.name === 'match' ? patternIn(e.arguments[0], scope) : undefined
  return written?.flags.includes('g') ? undefined : written
}

/** The names of the groups by their places. What is refused is said where the expression is used. */
export function namesOf({ source, flags }: Written): Translated['groups'] {
  try {
    return translate(source, flags, { groups: true }).groups
  } catch (error) {
    if (error instanceof Unmatched) return []
    throw error
  }
}

/** What is known of the list that `node` may give, or `undefined` when it gives something else. */
function foundIn(node: Node, scope: Scope): Found | undefined {
  const e = unwrapChain(node)
  if (e.type === 'Identifier') {
    const b = scope.get(e.name)
    return b?.kind === 'value' && !b.found?.groups ? b.found : undefined
  }
  if (e.type === 'LogicalExpression' || e.type === 'ConditionalExpression') {
    const a = foundIn(e.left ?? e.consequent, scope)
    const b = foundIn(e.right ?? e.alternate, scope)
    return a && b ? { names: undefined } : (a ?? b)
  }
  const written = givesFound(e, scope)
  return written && { names: namesOf(written) }
}

/** `found.index` and `found.groups`. `undefined` for any other value, and for what is read as of each list. */
export function foundMember(em: MatchEmitter, e: Node, scope: Scope): string | undefined {
  const name = memberName(e)
  if (patternIn(e.object, scope)) return em.fail(e.property, PATTERNS.member(name ?? '[…]'))
  const found = foundIn(e.object, scope)
  if (!found) return undefined
  if (name === 'length' || /^\d+$/.test(name ?? '')) return undefined
  if (name === undefined && knownOf(e.property, scope) === 'number') return undefined
  const { names, at } = found
  const named = names?.flatMap((group, i) => (group ? [`(${rustStr(group)}, ${i + 1})`] : []))
  const isGroups = name === 'groups' && named !== undefined && named.length > 0
  if (!isGroups && (name !== 'index' || at === undefined))
    return em.fail(e.property, PATTERNS.field(name ?? '[…]'))
  // It has no `toString`, so it is no text either: only its fields are the same.
  if (isGroups && !em.looked.has(e)) return em.fail(e.property, PATTERNS.field(name))
  const on = borrow(receiver(em.link(e.object, e.optional, scope, e).value))
  return isGroups
    ? `fyrqo::js::groups(${on}, &[${named.join(', ')}])?`
    : `{ (${on}).there("found.index")?; ${at}.clone() }`
}

/** Whether `node` may give the `groups` of such a list: `found?.groups ?? {}`. */
function givesGroups(node: Node, scope: Scope): boolean {
  const e = unwrapChain(node)
  if (e.type === 'Identifier') {
    const b = scope.get(e.name)
    return b?.kind === 'value' && b.found?.groups === true
  }
  if (e.type === 'LogicalExpression' || e.type === 'ConditionalExpression')
    return givesGroups(e.left ?? e.consequent, scope) || givesGroups(e.right ?? e.alternate, scope)
  return e.type === 'MemberExpression' && memberName(e) === 'groups' && !!foundIn(e.object, scope)
}

/** What is wrong with a name that holds something found, where code hands it on. */
export const handedOn = (found: Found) =>
  found.groups ? PATTERNS.field('groups') : PATTERNS.found('match')

/** Whether code in `nodes` reads `name.index`. */
function readsIndex(nodes: readonly Node[], name: string): boolean {
  let reads = false
  for (const node of nodes)
    walk(node, (n) => {
      const of = n.type === 'MemberExpression' ? asNode(n.object) : undefined
      if (of && memberName(n) === 'index' && nameOf(unwrapTs(of)) === name) reads = true
      return !reads
    })
  return reads
}

/**
 * Before `const id = init`: lets the name have what `init` found, and gives what to note of the name. `undefined` when
 * it finds nothing.
 */
export function namesFound(
  em: MatchEmitter,
  id: Node,
  init: Node,
  scope: Scope,
  mutable: boolean,
): { found: Found; before: Step[] } | undefined {
  if (id.type !== 'Identifier') return undefined
  if (givesGroups(init, scope)) {
    look(em, init)
    return { found: { names: undefined, groups: true }, before: [] }
  }
  const found = foundIn(init, scope)
  if (!found) return undefined
  look(em, init)
  // Another list may get this name later.
  if (mutable) return { found: { names: undefined }, before: [] }
  const call = unwrapChain(init)
  if (call.type !== 'CallExpression' || !readsIndex(em.body ?? [], id.name))
    return { found, before: [] }
  const at = em.uid('__at')
  em.indexed.set(call, at)
  return { found: { ...found, at }, before: [{ op: 'rust', code: `let mut ${at} = ${U};` }] }
}

/** The call of `.matchAll()` that `node` is, or is a copy of: `[...text.matchAll(/a/g)]`. */
function everyFound(node: Node, scope: Scope): { call: Node; written: Written } | undefined {
  const e = unwrapTs(node)
  if (e.type === 'ArrayExpression') {
    const [only, more]: (Node | null)[] = e.elements
    return only?.type === 'SpreadElement' && !more ? everyFound(only.argument, scope) : undefined
  }
  const callee = e.type === 'CallExpression' ? unwrapTs(e.callee) : undefined
  if (callee?.type !== 'MemberExpression' || callee.computed) return undefined
  const written = callee.property.name === 'matchAll' && patternIn(e.arguments[0], scope)
  return written ? { call: e, written } : undefined
}

/**
 * Binds `id` to one of what `.matchAll()` found, where `over` is that: in a loop, or in the function `way` is given.
 * `inside`: the code that has the name.
 */
export function bindFound(
  em: MatchEmitter,
  id: Node | undefined,
  over: Node,
  item: string,
  scope: Scope,
  inside: Node,
  way = 'map',
): Step[] | undefined {
  const every = em.ctx.typed || !LOOKING.has(way) ? undefined : everyFound(over, scope)
  if (!every) return undefined
  em.looked.add(every.call)
  if (id?.type === 'ObjectPattern') em.fail(id, PATTERNS.found('matchAll'))
  if (id?.type !== 'Identifier') return em.bind(id, held(item), scope)
  const at = readsIndex([inside], id.name) ? em.uid('__at') : undefined
  if (at !== undefined) em.indexed.set(every.call, at)
  const steps = em.bind(id, at === undefined ? held(item) : part(item, 0, id), scope)
  const b = scope.get(id.name)
  const found = { names: namesOf(every.written), ...(at === undefined ? {} : { at }) }
  if (b?.kind === 'value') scope.set(id.name, { ...b, found })
  return at === undefined
    ? steps
    : [...steps, { op: 'rust', code: `let ${at} = ${item}.get("1");` }]
}

/** What a call with an expression always gives. */
export function knownMatch(e: Node, scope: Scope): Known | undefined {
  const callee = unwrapTs(e.callee)
  const name = nameOf(callee.property)
  if (name === 'test') return patternIn(callee.object, scope) && 'boolean'
  if (!patternIn(e.arguments[0], scope)) return undefined
  if (name === 'search') return 'number'
  return name === 'replace' ? 'text' : undefined
}

/** Notes the `const` with the name `id` that holds an expression. */
export function patternConst(id: Node, init: Node, scope: Scope): boolean {
  const written = id.type === 'Identifier' ? writtenPattern(init, scope) : undefined
  if (written) scope.set(id.name, { kind: 'pattern', written: { ...written, name: id.name } })
  return written !== undefined
}
