/** Functions that a method of a list gets by their name: `rows.map(line)`, `texts.filter(Boolean)`. */
import { nameOf } from '../routes.ts'
import { called, made, member, named } from '../targets/made.ts'
import type { Node, Scope } from './emit.ts'

/** Functions of JavaScript that read their first argument alone. */
const OF_ONE = new Set(
  'Boolean Number String atob btoa decodeURI decodeURIComponent encodeURI encodeURIComponent parseFloat structuredClone'.split(
    ' ',
  ),
)
const OF_MATH = new Set(
  'abs cbrt ceil floor fround log log10 log2 round sign sqrt trunc'.split(' '),
)

/** How many parameters the function `passed` has. `undefined`: it is none that can be called here. */
function paramsOf(passed: Node, scope: Scope): number | undefined {
  if (passed.type === 'MemberExpression') {
    const isMath = passed.object.name === 'Math' && !passed.computed && !scope.get('Math')
    return isMath && OF_MATH.has(nameOf(passed.property) ?? '') ? 1 : undefined
  }
  if (passed.type !== 'Identifier') return undefined
  const b = scope.get(passed.name)
  if (!b) return OF_ONE.has(passed.name) ? 1 : undefined
  if (b.kind === 'fn') return b.stays || b.async ? undefined : b.params
  if (b.kind !== 'closure' || b.node.async) return undefined
  return b.node.params.length
}

/** A function in place that calls `passed` with what the method gives: up to `gets` values. */
export function calling(passed: Node | undefined, scope: Scope, gets: number): Node | undefined {
  const count = passed && paramsOf(passed, scope)
  if (!passed || count === undefined || count > gets) return passed
  const names = Array.from({ length: count }, (_, i) => named(passed, `__given${i}`))
  const callee =
    passed.type === 'MemberExpression'
      ? member(passed, passed.object, passed.property.name)
      : passed
  return made(passed, {
    type: 'ArrowFunctionExpression',
    params: names,
    body: called(passed, callee, structuredClone(names)),
  })
}
