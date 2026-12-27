/**
 * Whether a file's hooks are what the build reads: `route()`, `implement()` and `background()` are Fyrqo's, and
 * nothing in the file changes a list of hooks or a hook in it. A Rust server would run without what it does not see.
 */

import { type AnyNode, anyNode, asNode, isNode, unwrapTs } from '../ast.ts'
import { nameOf, patternNames, scopeNames } from '../routes.ts'
import { PortableError } from '../targets/errors.ts'
import type { Refusal } from '../targets/rule.ts'
import type { Scope } from './emit.ts'
import type { ModuleScan } from './module.ts'
import { MODULES } from './rules/modules.ts'

/** The builtin that each name has to be, and where it comes from. */
const FROM: Readonly<Record<string, { builtin: string; module: string }>> = {
  route: { builtin: 'openapi.route', module: '`fyrqo/openapi`' },
  implement: { builtin: 'openapi.implement', module: '`fyrqo/openapi`' },
  background: { builtin: 'background', module: '`fyrqo/server`' },
}

/** Calls `use` for each place in `node` that reads or writes the name `of` of the module's own top level. */
function eachUse(node: AnyNode, of: string, use: (at: AnyNode, written: boolean) => void): void {
  const type = node.type
  if (type === 'Identifier') {
    if (nameOf(node) === of) use(node, false)
    return
  }
  // The names in these are no values, and what a function or a block declares itself is another one.
  if (/^(ImportDeclaration|Export(Specifier|All))/.test(type) || scopeNames(node).includes(of))
    return
  const left = type === 'AssignmentExpression' ? asNode(node.left) : undefined
  if (left && patternNames(unwrapTs(left), []).includes(of)) use(node, true)
  for (const key in node) {
    if ((key === 'key' || key === 'property') && node.computed === false) continue
    const value = node[key]
    if ((key === 'id' && nameOf(value)) || key === 'label') continue
    if (/[tT]ype(Annotation|Parameters|Arguments)$/.test(key)) continue
    for (const child of Array.isArray(value) ? value : [value])
      if (isNode(child)) eachUse(child, of, use)
  }
}

/** Stops at a file whose hooks may be others than those the build reads. */
export function checkHooks(scan: ModuleScan, scope: Scope): void {
  const fail = (why: Refusal, at: { start: number }): never => {
    throw new PortableError(why, scan.file, scan.source, at.start)
  }
  const isOwn = (name: string, at: { start: number }): void => {
    const [from, bound] = [FROM[name], scope.get(name)]
    if (from && !(bound?.kind === 'builtin' && bound.name === from.builtin))
      fail(MODULES.ownFunction(name, from.module), at)
  }
  const lists = [scan.options, ...Object.values(scan.options.methods ?? {})]
  const hooks = lists.flatMap((l) => [...(l.before ?? []), ...(l.after ?? [])])
  for (const d of scan.locals.values()) {
    // The handler of a `route()` is the function in it, not the value of the constant.
    const init = d.kind === 'fn' ? asNode(d.node.init) : undefined
    const call = init && unwrapTs(init)
    const callee = call?.type === 'CallExpression' ? asNode(call.callee) : undefined
    if (callee) isOwn(nameOf(unwrapTs(callee)) ?? '', d.node)
  }
  const program = anyNode(scan.program)
  if (hooks.some((h) => h.background)) isOwn('background', program)
  for (const list of ['before', 'after'] as const) {
    const local = scan.options[list] && scan.exports.get(list)
    if (local) eachUse(program, local, (at) => fail(MODULES.hooksChanged(list), at))
  }
  for (const { name } of hooks)
    eachUse(program, name, (at, written) => {
      if (written) fail(MODULES.hookAssigned(name), at)
    })
}
