/**
 * Whether code reads a value again after it gave it to JavaScript beside the program: `pay(order); return json(order)`.
 * That gets a copy. A change which it makes to it is only missed when somebody still looks at the value here.
 */
import { type AnyNode, asNode, asNodes, unwrapTs } from '../ast.ts'
import { codeIn, walkCode } from '../module-parts.ts'
import { FUNCTIONS, nameOf, patternNames } from '../routes.ts'
import type { Scope } from './emit.ts'
import { type Constant, callbacksOf, Fixed } from './fixed.ts'
import type { ObjectTypes } from './form-types.ts'

/** A name and the fields read of it: `post.author` is `['post', 'author']`. */
type Path = readonly string[]

/** What a name is given: `from` itself where `exact`, else something made of it. */
interface Given {
  to: Path
  from: Path[]
  exact: boolean
}

/** How many names one value is followed through. */
const MOST_NAMES = 200

/** One is the other, or a part of it. */
const meet = (a: Path, b: Path): boolean =>
  a.slice(0, b.length).every((key, i) => key === b[i]) && a.length > 0 && b.length > 0

/** The path of `post.author`, as far as it is written out: `posts` of `posts[i].text`. */
function pathOf(node: AnyNode): Path | undefined {
  const at = unwrapTs(node)
  if (at.type === 'ChainExpression') return pathOf(asNode(at.expression) ?? at)
  const name = nameOf(at)
  if (at.type !== 'MemberExpression') return name === undefined ? undefined : [name]
  const object = asNode(at.object) ?? at
  const of = pathOf(object)
  const key = isWritten(at) ? nameOf(at.property) : undefined
  return of && key !== undefined ? [...of, key] : of
}

/** Whether a member names each field: `post.author.name`, not `posts[i].name`. */
function isWritten(node: AnyNode): boolean {
  const at = unwrapTs(node)
  if (at.type === 'ChainExpression') return isWritten(asNode(at.expression) ?? at)
  if (at.type !== 'MemberExpression') return true
  return at.computed !== true && isWritten(asNode(at.object) ?? at)
}

/** The code around a call, and what it knows of the types in it. */
export class Reads {
  private readonly fixed: Fixed

  constructor(
    /** The function with the call in it. */
    private readonly fn: AnyNode,
    objects: ObjectTypes,
    private readonly scope: Scope,
    /** Its parameters are of code that is compiled too, which may look at them again. */
    private readonly called: boolean,
    /** What is known of a constant of the module. */
    constant: (name: string) => Constant | undefined,
  ) {
    this.fixed = new Fixed(fn, objects, scope, constant)
  }

  /** What `node` may hold of the values with names around it. `without`: code in it that does not count. */
  private paths(node: AnyNode, without?: AnyNode): Path[] {
    if (node === without || this.fixed.has(node)) return []
    const path = pathOf(node)
    if (path) return this.ofRequest(path) ? [] : [path]
    // `load(id)`: the function itself is no value.
    const callee = node.type === 'CallExpression' ? asNode(node.callee) : undefined
    // A copy, with copies of all that is in it.
    if (callee && nameOf(callee) === 'structuredClone' && !this.scope.get('structuredClone'))
      return []
    const parts = callee && nameOf(callee) ? asNodes(node.arguments) : codeIn(node)
    return parts.flatMap((child) => this.paths(child, without))
  }

  /** The request itself, the database and the like: no plain data that a package could change. */
  private ofRequest([name = '', field]: Path): boolean {
    const b = this.scope.get(name)
    // `stays`: a constant that the JavaScript has. Compiled code gets a copy of it each time.
    if (b === undefined || b.kind === 'value' || b.kind === 'stays') return false
    return !(b.kind === 'ctx' && field === 'locals')
  }

  /** Each name that a declaration, an assignment or a loop gives a value, with what the value is made of. */
  private given(call: AnyNode): Given[] {
    const out: Given[] = []
    const add = (target: unknown, value: unknown): void => {
      const [id, init] = [asNode(target), asNode(value)]
      if (!id || !init) return
      const of = pathOf(init)
      if (id.type === 'ObjectPattern' && of)
        for (const p of asNodes(id.properties)) {
          const key = nameOf(p.key)
          const exact = key !== undefined && p.computed !== true && isWritten(init)
          const from = exact ? [...of, key] : of
          for (const name of patternNames(p, [])) out.push({ to: [name], from: [from], exact })
        }
      else {
        const from = this.paths(init, call)
        const to = pathOf(id)
        for (const path of to ? [to] : patternNames(id, []).map((name) => [name]))
          out.push({ to: path, from, exact: isWritten(init) && of !== undefined })
      }
    }
    walkCode(this.fn, (node) => {
      if (node.type === 'VariableDeclarator') add(node.id, node.init)
      if (node.type === 'AssignmentExpression') add(node.left, node.right)
      const left = node.type === 'ForOfStatement' ? asNode(node.left) : undefined
      if (left) add(asNodes(left.declarations)[0]?.id ?? left, node.right)
      // `posts.map((post) => …)`: an item of the list.
      for (const { params, on } of callbacksOf(node)) for (const p of params) add(p, on)
      return undefined
    })
    return out
  }

  /** The names under which code may still hold `value` or something it is a part of. */
  private held(value: AnyNode, call: AnyNode): Path[] {
    const held = this.paths(value)
    const given = held.length > 0 ? this.given(call) : []
    /** What was followed from a name to what that was made of. The way back would lead to all of the name. */
    const back = new Set<Given>()
    for (const path of held)
      for (const one of given) {
        const { to, from, exact } = one
        const next: Path[] = []
        if (meet(to, path)) {
          back.add(one)
          next.push(...from.map((f) => (exact ? [...f, ...path.slice(to.length)] : f)))
        } else if (!back.has(one))
          for (const f of from)
            if (meet(f, path)) next.push(exact ? [...to, ...path.slice(f.length)] : to)
        for (const p of next)
          if (!held.some((h) => h.join('.') === p.join('.')) && held.length < MOST_NAMES)
            held.push(p)
      }
    return held
  }

  /**
   * The name under which `value`, which `call` gives away, is read again, if it is. A constant of the module always is,
   * by the next request.
   */
  again(value: AnyNode, call: AnyNode): string | undefined {
    const held = this.held(value, call)
    if (held.length === 0) return undefined
    const own = this.called ? asNodes(this.fn.params).flatMap((p) => patternNames(p, [])) : []
    const kept = held.find(([name = '']) => own.includes(name) || this.scope.topLevel(name))
    if (kept) return kept[0]
    const { rounds, start } = this.around(call)
    let found: string | undefined
    walkCode(this.fn, (node, _bound, parent) => {
      if (found !== undefined) return false
      const path =
        parent?.type === 'VariableDeclarator' && parent.id === node ? undefined : pathOf(node)
      if (!path) return undefined
      const [name = ''] = path
      const inside = (outer: AnyNode): boolean => node.start >= outer.start && node.end <= outer.end
      const again = rounds.some((round) => inside(round) && !declares(round, name))
      const later = node.start >= (inside(call) ? call.end : start)
      if ((later || again) && held.some((h) => meet(h, path))) found = name
      // The object of a member is a part of the same path. What is in `[…]` is code of its own.
      return isWritten(node) ? false : undefined
    })
    return found
  }

  /**
   * What runs more than once with `call` in it, and where the expression starts that the call is a part of: what that
   * has read before, `{ ...post, html: render(post) }`, it still holds.
   */
  private around(call: AnyNode): { rounds: AnyNode[]; start: number } {
    const rounds: AnyNode[] = []
    let { start } = call
    walkCode(this.fn, (node, _bound, parent) => {
      if (node.start > call.start || node.end < call.end) return false
      if (node === this.fn) return undefined
      const body = asNode(node.body)
      // The list of `for (const x of xs)` is read once.
      if (/^For(Of|In)Statement$/.test(node.type) && body) rounds.push(body)
      else if (/^(For|While|DoWhile)Statement$/.test(node.type) || FUNCTIONS.has(node.type))
        rounds.push(node)
      if (/Statement$|Declaration$/.test(node.type) || FUNCTIONS.has(parent?.type ?? ''))
        start = node.start
      return undefined
    })
    return { rounds, start }
  }
}

/** Whether `node` declares `name`, so that each round has one of its own. */
function declares(node: AnyNode, name: string): boolean {
  let found = false
  walkCode(node, (at) => {
    const ids =
      at.type === 'VariableDeclarator' ? [at.id] : FUNCTIONS.has(at.type) ? asNodes(at.params) : []
    if (ids.some((id) => patternNames(id, []).includes(name))) found = true
    return found ? false : undefined
  })
  return found
}
