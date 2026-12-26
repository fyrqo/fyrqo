/**
 * A value of Fyrqo that a function of the app gets: `text(error)`, `title(all)`. Its members are checked where Fyrqo
 * gives it (`members.ts`). The function can get other values too, so what it reads there does not stop the build: a
 * member that this value does not have on the Rust runtime is a warning.
 */
import { type AnyNode, asNodes, isNode, unwrapTs, walk } from '../ast.ts'
import { scopeNames } from '../routes.ts'
import { PortableError } from '../targets/errors.ts'
import { type EmitContext, type Node, Scope } from './emit.ts'
import { memberName, refusal, type Shape, shapeAt, unwrapChain } from './members.ts'
import { variable } from './names.ts'

/** A function of the app, and where it stands. */
export interface Source {
  fn: Node
  file: string
  source: string
}

/** Warns of what the parameter `at` of `of` reads that a value of this shape does not have. */
export function warnOfPassed(of: Source, at: number, shape: Shape, ctx: EmitContext): void {
  const read = (from: Shape | undefined, name: string | undefined, node: AnyNode): void => {
    // `url.searchParams.get(name)` is portable, and any other use of it stops the build.
    const why = name === undefined || name === 'searchParams' ? undefined : refusal(from, name, ctx)
    if (why === undefined) return
    const [message] = new PortableError(why, of.file, of.source, node.start).message.split('\n')
    const warning = `${message} ${ctx.file} calls this function with one, and it reads \`undefined\` then.`
    if (!ctx.tsOnly?.includes(warning)) ctx.tsOnly?.push(warning)
  }
  /** `{ message, stack }` of the value. */
  const taken = (pattern: Node, from: Shape | undefined): void => {
    const props: Node[] = pattern.properties
    for (const prop of props) {
      const { key, computed } = prop
      if (key && !computed) read(from, key.name ?? key.value, prop)
    }
  }
  const param: Node | undefined = asNodes(of.fn.params)[at]
  const pattern: Node | undefined = param?.type === 'AssignmentPattern' ? param.left : param
  if (pattern?.type === 'ObjectPattern') taken(pattern, shape)
  if (pattern?.type !== 'Identifier') return
  const name: string = pattern.name
  const scope = new Scope()
  scope.set(name, { kind: 'value', at: variable(name), shape })
  const look = (node: AnyNode): boolean => {
    // Another value of the same name.
    if (scopeNames(node).includes(name)) return false
    const e: Node = node
    if (e.type === 'VariableDeclarator' && e.init && e.id.type === 'ObjectPattern')
      taken(e.id, shapeAt(e.init, scope))
    // A method is looked for by its call.
    const callee = e.type === 'CallExpression' ? unwrapChain(e.callee) : undefined
    if (callee?.type === 'MemberExpression') called.add(callee)
    if (e.type === 'MemberExpression' && !called.has(e))
      read(shapeAt(e.object, scope), memberName(e), e.property)
    return true
  }
  const called = new Set<AnyNode>()
  const body = isNode(of.fn.body) ? unwrapTs(of.fn.body) : undefined
  if (body && look(body)) walk(body, look)
}
