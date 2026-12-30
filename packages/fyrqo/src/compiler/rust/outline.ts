/**
 * An expression that stays JavaScript, as a function of the values it uses (RFC 0046 §4): `marked(post.text)` in a
 * compiled loader is `($0) => marked($0)`, called with `post.text`. Names of the module stay as they are, because the
 * function lies in that module. A text says why an expression can't be taken out with the same result.
 */

import { type AnyNode, asNode, asNodes, unwrapTs } from '../ast.ts'
import { codeIn, usedNames, walkCode } from '../module-parts.ts'
import { FUNCTIONS, nameOf, scopeNames } from '../routes.ts'
import { ELSEWHERE } from '../targets/comparisons.ts'
import { isData } from './constants.ts'
import type { Emitter, Node, Scope } from './emit.ts'
import { PortableError } from './errors.ts'
import type { Exported } from './reexports.ts'

export interface Outline {
  code: string
  /** The Rust values of its parameters. */
  values: string[]
  /** What each of them is in the code. */
  given: AnyNode[]
  /** The names of the module that it uses. */
  uses: string[]
  label: string
}

type Names = ReadonlySet<string>
type Origin = (name: string) => Exported | undefined

/** What gives a value that can be plain data. The others are found with what uses them: `/a/` in `/a/.test(text)`. */
const GIVING = new Set([
  'AwaitExpression',
  'BinaryExpression',
  'CallExpression',
  'ChainExpression',
  'MemberExpression',
  'TaggedTemplateExpression',
  'TemplateLiteral',
])
/** What has no meaning outside of its place, with what is said of it. */
const BOUND_TO_PLACE: ReadonlyMap<string, string> = new Map([
  ['JSXElement', 'it makes HTML'],
  ['JSXFragment', 'it makes HTML'],
  ['MetaProperty', 'it uses `import.meta`'],
  ['Super', 'it uses `super`'],
  ['ThisExpression', 'it uses `this`'],
  ['YieldExpression', 'it uses `yield`'],
])
/** Methods that change what they are called on, or their first argument. */
const CHANGES = new Set(
  'push pop shift unshift splice sort reverse fill copyWithin set add delete clear assign defineProperty defineProperties setPrototypeOf'.split(
    ' ',
  ),
)
const LABEL_WIDTH = 60

/** Whether running `node` can do more than give a value. */
function acts(node: AnyNode): boolean {
  let found = false
  walkCode(node, (n) => {
    if (FUNCTIONS.has(n.type)) return false
    if (/^(Call|New|Await|Assignment|Update|TaggedTemplate|Import)Expression$/.test(n.type))
      found = true
    return undefined
  })
  return found
}

/** What a chain goes on from: `dayjs(d)` of `dayjs(d).format`, `x` of `await x`. */
function chainedOn(node: AnyNode): AnyNode | undefined {
  const from: Record<string, unknown> = {
    AwaitExpression: node.argument,
    CallExpression: node.callee,
    ChainExpression: node.expression,
    MemberExpression: node.object,
  }
  const next = asNode(from[node.type])
  return next && unwrapTs(next)
}

/** All that a chain goes on from, the nearest first: `dayjs(d).format`, `dayjs(d)`, `dayjs`. */
export function chainOf(node: AnyNode): AnyNode[] {
  const out: AnyNode[] = []
  for (let at = chainedOn(node); at; at = chainedOn(at)) out.push(at)
  return out
}

/** The first name of a chain: `dayjs` of `dayjs(d).format('D')`. */
function rootOf(node: AnyNode | undefined): string | undefined {
  const at = node && unwrapTs(node)
  return at && nameOf(chainOf(at).at(-1) ?? at)
}

/** The value that Fyrqo gives, no plain data, that would go along with `at`: `e` in `{ error: e, at: e.message }`. */
export function specialIn(em: Emitter, at: AnyNode, scope: Scope): AnyNode | undefined {
  if (FUNCTIONS.has(at.type)) return undefined
  if (/^(Identifier|MemberExpression)$/.test(at.type) && em.special(at, scope)) return at
  // What a member or a call gives is a value of its own.
  if (/^(Member|Call)Expression$/.test(at.type)) return undefined
  for (const child of codeIn(at)) {
    const found = specialIn(em, child, scope)
    if (found) return found
  }
  return undefined
}

/** Why the expression can't go to the JavaScript. */
class Impossible extends Error {}

/** Takes one expression out. */
class Taking {
  readonly values: string[] = []
  readonly given: AnyNode[] = []
  readonly uses = new Set<string>()
  waits = false
  /** How many functions of the expression the walk is in. What they read, they may read later. */
  private functions = 0
  /** A call that stays was passed: a value with effects after it can't be made before it. */
  private acted = false
  private readonly edits: { start: number; end: number; text: string }[] = []

  constructor(
    private readonly em: Emitter,
    private readonly scope: Scope,
    private readonly origin: Origin,
  ) {}

  text(node: AnyNode): string {
    const { source } = this.em.ctx
    let out = source.slice(node.start, node.end)
    for (const { start, end, text } of this.edits.sort((a, b) => b.start - a.start))
      out = out.slice(0, start - node.start) + text + out.slice(end - node.start)
    return out
  }

  private parameter(at: AnyNode, code: string, key?: string): void {
    const name = `$${this.values.push(code) - 1}`
    this.given.push(at)
    this.edits.push({ start: at.start, end: at.end, text: key ? `${key}: ${name}` : name })
  }

  /** The Rust of a value that is passed on, or `undefined` for one that has none. */
  private compiled(at: AnyNode): string | undefined {
    const special = specialIn(this.em, at, this.scope)
    if (special) {
      const { source } = this.em.ctx
      const said = source.slice(special.start, special.end)
      throw new Impossible(`\`${said}\` is no plain data, so pass on what you need of it`)
    }
    // What stays inside of it goes with the whole expression, not by a call of its own.
    try {
      return this.em.inRust(at, this.scope)
    } catch (error) {
      if (error instanceof PortableError) return undefined
      throw error
    }
  }

  /** A name: of the module, or a value that is passed. `key`: it is short for `{ key: key }`. */
  private name(at: AnyNode, own: string, key?: string): void {
    const b = this.scope.get(own)
    if (own === 'arguments' || own === 'eval') throw new Impossible(`it uses \`${own}\``)
    if (!b) return
    const top = this.scope.topLevel(own)
    const from = top ? this.origin(own) : undefined
    const decl = from?.module?.locals.get(from.local)
    // A constant that is written out is the same on both sides. Another one is passed: it may hold the time.
    const written = decl?.kind === 'const' && !!decl.init && isData(decl.init)
    if (b.kind === 'value' && !written) {
      const code = this.compiled(at)
      if (code === undefined) throw new Impossible(`\`${own}\` is no plain data`)
      if (this.functions > 0 && b.mutable)
        throw new Impossible(`a function in it reads \`${own}\`, which gets other values`)
      this.parameter(at, code, key)
      return
    }
    if (b.kind === 'state') throw new Impossible(`\`${own}\` is kept in the program`)
    if (!top) throw new Impossible(`it uses \`${own}\``)
    // The object of a method, which stands for `this` there (`object-functions.ts`).
    if (this.em.ctx.source.slice(at.start, at.end) === 'this')
      throw new Impossible('it uses `this`')
    this.uses.add(own)
  }

  /** `later`: the code runs when a function is called, or only sometimes. */
  walk(at: AnyNode, bound: Names, later: boolean): void {
    const place = BOUND_TO_PLACE.get(at.type)
    if (place) throw new Impossible(place)
    if (at[ELSEWHERE]) throw new Impossible('it sorts by a comparison that stands elsewhere')
    const own = at.type === 'Identifier' ? nameOf(at) : undefined
    if (own !== undefined) {
      if (!bound.has(own)) this.name(at, own)
      return
    }
    if (!later && this.part(at, bound)) return
    // Also in `(await f())?.name`, of which only a part runs each time.
    if (at.type === 'AwaitExpression' && this.functions === 0) this.waits = true
    if (at.type === 'AssignmentExpression' || at.type === 'UpdateExpression') {
      // Only what its own functions hold: `(sum, x) => { sum.n += x; return sum }`.
      const root = rootOf(asNode(at.left) ?? asNode(at.argument))
      if (root === undefined || !bound.has(root))
        throw new Impossible(`it changes ${root === undefined ? 'a value' : `\`${root}\``}`)
    }
    if (at.type === 'BinaryExpression' && at.operator === 'instanceof') {
      // What is passed is a copy, plain data: it is of no class there.
      const root = rootOf(asNode(at.left))
      if (root === undefined || !bound.has(root))
        throw new Impossible('it asks for the class of a value, and only plain data is passed on')
    }
    if (at.type === 'CallExpression') {
      this.call(at, bound, later)
      return
    }
    const short = at.type === 'Property' && at.shorthand === true ? asNode(at.value) : undefined
    const key = short && nameOf(short)
    if (short && key !== undefined) {
      if (!bound.has(key)) this.name(short, key, key)
      return
    }
    const names = scopeNames(at)
    const inner = names.length > 0 ? new Set([...bound, ...names]) : bound
    const lazy =
      later || FUNCTIONS.has(at.type) || /^(Logical|Conditional|Chain)Expression$/.test(at.type)
    const deeper = FUNCTIONS.has(at.type) ? 1 : 0
    this.functions += deeper
    for (const child of codeIn(at)) this.walk(child, inner, lazy)
    this.functions -= deeper
    if (at.type === 'NewExpression') this.acted = true
  }

  /** Passes on a plain part of a value that itself can't be: `ctx.params.id`, `e.message`, `await response.text()`. */
  private part(at: AnyNode, bound: Names): boolean {
    if (!/^(Member|Call|Await|Chain)Expression$/.test(at.type) || (this.acted && acts(at)))
      return false
    const root = chainOf(at).find((of) => this.em.special(of, this.scope))
    if (!root || bound.has(rootOf(at) ?? '') || specialIn(this.em, at, this.scope)) return false
    const code = this.compiled(at)
    if (code === undefined) return false
    this.parameter(at, code)
    return true
  }

  private call(at: AnyNode, bound: Names, later: boolean): void {
    const callee = asNode(at.callee)
    if (!callee) throw new Impossible('it calls something without a name')
    const args = asNodes(at.arguments)
    this.changesNothing(unwrapTs(callee), args[0], bound)
    // A method is no value of its own, only what it is called on.
    const on = unwrapTs(callee)
    for (const part of on.type === 'MemberExpression' ? codeIn(on) : [callee])
      this.walk(part, bound, later)
    for (const arg of args) this.argument(arg, bound, later || at.optional === true)
    this.acted = true
  }

  /** An argument: its value where Rust can make it, else its code. */
  private argument(at: AnyNode, bound: Names, later: boolean): void {
    const names = [...usedNames(at)]
    const local = names.some((n) => this.scope.get(n) && !this.scope.topLevel(n))
    const now = !later && !(acts(at) && this.acted) && !names.some((n) => bound.has(n))
    const code = local && now && at.type !== 'SpreadElement' ? this.compiled(at) : undefined
    if (code === undefined) this.walk(at, bound, later)
    else this.parameter(at, code)
  }

  /** `list.push(x)` and `Object.assign(o, …)` of a value of the program would change a copy of it. */
  private changesNothing(callee: AnyNode, first: AnyNode | undefined, bound: Names): void {
    if (callee.type !== 'MemberExpression') return
    if (!CHANGES.has(nameOf(callee.property) ?? '')) return
    for (const on of [asNode(callee.object), first]) {
      const root = rootOf(on)
      if (root !== undefined && !bound.has(root) && this.scope.get(root)?.kind === 'value')
        throw new Impossible(`it changes \`${root}\``)
    }
  }
}

/** What `outline` makes, or why it can't. `unused`: nobody takes the value, so it may be anything. */
export function outline(
  em: Emitter,
  node: Node,
  scope: Scope,
  origin: Origin,
  unused: boolean,
): Outline | string {
  const kept = node.type === 'Identifier' && scope.get(node.name)?.kind === 'stays'
  if (!kept && !GIVING.has(node.type)) return ''
  const taking = new Taking(em, scope, origin)
  try {
    taking.walk(node, new Set(), false)
  } catch (error) {
    if (error instanceof Impossible) return error.message
    throw error
  }
  const { values, given, uses, waits } = taking
  const params = values.map((_, i) => `$${i}`).join(', ')
  const label = em.ctx.source.slice(node.start, node.end).replace(/\s+/g, ' ')
  const body = taking.text(node)
  return {
    code: `${waits ? 'async ' : ''}(${params}) => ${unused ? `{ ${body} }` : `(${body})`}`,
    values,
    given,
    uses: [...uses],
    label: label.length > LABEL_WIDTH ? `${label.slice(0, LABEL_WIDTH - 1)}…` : label,
  }
}
