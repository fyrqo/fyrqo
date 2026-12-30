/** Functions that a method of a list gets by their name: `rows.map(line)`, `texts.filter(Boolean)`. */
import { asNodes, isNode, unwrapTs } from '../ast.ts'
import { nameOf } from '../routes.ts'
import { called, made, member, named } from '../targets/made.ts'
import type { Node, Scope } from './emit.ts'
import { restOf } from './functions.ts'
import { memberFn, type OwnFn } from './methods-of.ts'

/** Functions of JavaScript that read their first argument alone. */
const OF_ONE = new Set(
  'Boolean Number String atob btoa decodeURI decodeURIComponent encodeURI encodeURIComponent parseFloat structuredClone'.split(
    ' ',
  ),
)
const OF_MATH = new Set(
  'abs cbrt ceil floor fround log log10 log2 round sign sqrt trunc'.split(' '),
)

const paramsOfOwn = (fn: OwnFn): number | undefined =>
  fn.stays || fn.async || restOf(fn.source?.fn) !== undefined ? undefined : fn.params

/** How many parameters the function `passed` has. `undefined`: it is none that can be called here. */
function paramsOf(passed: Node, scope: Scope): number | undefined {
  if (passed.type === 'MemberExpression') {
    const own = memberFn(passed, scope)
    if (own) return own.hasThis ? undefined : paramsOfOwn(own)
    const isMath = passed.object.name === 'Math' && !passed.computed && !scope.get('Math')
    return isMath && OF_MATH.has(nameOf(passed.property) ?? '') ? 1 : undefined
  }
  if (passed.type !== 'Identifier') return undefined
  const b = scope.get(passed.name)
  if (!b) return OF_ONE.has(passed.name) ? 1 : undefined
  if (b.kind === 'fn') return paramsOfOwn(b)
  if (b.kind !== 'closure' || b.node.async || restOf(b.node) !== undefined) return undefined
  return b.node.params.length
}

/** Whether the code of a function asks for the texts as they stand in the file, with `\\n` as two characters. */
function readsRaw(node: unknown): boolean {
  if (Array.isArray(node)) return node.some(readsRaw)
  if (!isNode(node)) return false
  if (node.type === 'MemberExpression' && nameOf(node.property) === 'raw') return true
  return Object.entries(node).some(([key, part]) => key !== 'parent' && readsRaw(part))
}

/** `` sql`select ${id}` `` as `sql(['select ', ''], id)`, for a function of the app. */
export function taggedCall(e: Node, scope: Scope): Node | undefined {
  const tag = unwrapTs(e.tag)
  const b = tag.type === 'Identifier' ? scope.get(tag.name) : undefined
  const fn = b?.kind === 'fn' ? b.source?.fn : b?.kind === 'closure' ? b.node : undefined
  if (!fn || readsRaw(fn)) return undefined
  const texts = asNodes(e.quasi.quasis).map((part) => {
    const { cooked }: Node = e.quasi.quasis.find((one: Node) => one === part)?.value ?? {}
    return typeof cooked === 'string' ? made(part, { type: 'Literal', value: cooked }) : undefined
  })
  if (texts.includes(undefined)) return undefined
  const parts = made(e, { type: 'ArrayExpression', elements: texts })
  return called(e, tag, [parts, ...asNodes(e.quasi.expressions)])
}

/** A function in place that calls `passed` with what the method gives: up to `gets` values. */
export function calling(passed: Node | undefined, scope: Scope, gets: number): Node | undefined {
  const count = passed && paramsOf(passed, scope)
  if (!passed || count === undefined || count > gets) return passed
  const names = Array.from({ length: count }, (_, i) => named(passed, `__given${i}`))
  const isMath = passed.type === 'MemberExpression' && nameOf(passed.object) === 'Math'
  const callee = isMath ? member(passed, passed.object, passed.property.name) : passed
  return made(passed, {
    type: 'ArrowFunctionExpression',
    params: names,
    body: called(passed, callee, structuredClone(names)),
  })
}
