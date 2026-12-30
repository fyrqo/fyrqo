/**
 * `return redirect('/login')`, `return notFound()` and `return error(403)` in the loader of a page or a layout: the
 * visitor gets that answer, as if it had been thrown. Here it is thrown, so that the loader gives data alone.
 */
import { basename } from 'node:path'
import { type AnyNode, asNode, asNodes, isNode, unwrapTs } from '../ast.ts'
import { nameOf } from '../routes.ts'
import { ANSWERS, FUNCTIONS } from '../rust/answers.ts'
import { made } from '../targets/made.ts'

const WITH_LOADER = /^\+(page|layout)\.tsx?$/

/** The names that `error`, `notFound` and `redirect` have in a file. */
function answersIn(body: readonly AnyNode[]): Set<string> {
  const names = new Set<string>()
  for (const node of body)
    if (node.type === 'ImportDeclaration' && asNode(node.source)?.value === 'fyrqo/server')
      for (const { imported, local } of asNodes(node.specifiers))
        if (ANSWERS.has(nameOf(imported) ?? '')) names.add(nameOf(local) ?? '')
  return names
}

/** The function that a file exports as its loader. */
function loaderIn(body: readonly AnyNode[]): AnyNode | undefined {
  const own = body.flatMap((node) => {
    const of = node.type === 'ExportNamedDeclaration' ? (asNode(node.declaration) ?? node) : node
    return [of]
  })
  const exported = own.flatMap(({ type, specifiers }) =>
    type === 'ExportNamedDeclaration' ? asNodes(specifiers) : [],
  )
  const spec = exported.find((one) => nameOf(one.exported) === 'loader')
  const name = spec ? nameOf(spec.local) : 'loader'
  for (const node of own) {
    if (node.type === 'FunctionDeclaration' && nameOf(node.id) === name) return node
    const one = asNodes(node.declarations).find(({ id }) => nameOf(id) === name)
    const init = asNode(one?.init)
    if (init) return FUNCTIONS.has(unwrapTs(init).type) ? unwrapTs(init) : undefined
  }
  return undefined
}

/** `return value` where some of what `value` may be is an answer. `undefined`: none is. */
function leaving(value: AnyNode, names: ReadonlySet<string>): AnyNode | undefined {
  const of = unwrapTs(value)
  if (of.type === 'CallExpression' && names.has(nameOf(of.callee) ?? ''))
    return made(value, { type: 'ThrowStatement', argument: of })
  const [one, other] = [asNode(of.consequent), asNode(of.alternate)]
  if (of.type !== 'ConditionalExpression' || !one || !other) return undefined
  const [first, second] = [leaving(one, names), leaving(other, names)]
  if (!first && !second) return undefined
  const gives = (of: AnyNode): AnyNode => made(of, { type: 'ReturnStatement', argument: of })
  return made(value, {
    type: 'IfStatement',
    test: of.test,
    consequent: first ?? gives(one),
    alternate: second ?? gives(other),
  })
}

/** Changes the answers that `part` of the loader returns. Tells whether there were any. */
function thrown(part: unknown, names: ReadonlySet<string>): boolean {
  if (Array.isArray(part)) return part.map((one) => thrown(one, names)).includes(true)
  if (!isNode(part) || FUNCTIONS.has(part.type)) return false
  // What is returned in a `try` is not caught there.
  if (part.type === 'TryStatement') return thrown(part.handler, names)
  const value = part.type === 'ReturnStatement' ? asNode(part.argument) : undefined
  const other = value && leaving(value, names)
  if (other) {
    for (const key of Object.keys(part)) Reflect.deleteProperty(part, key)
    Object.assign(part, other)
    return true
  }
  const inside = Object.entries(part).filter(([key]) => key !== 'parent')
  return inside.map(([, one]) => thrown(one, names)).includes(true)
}

/** Whether `fn` is a loader whose answers were changed: its data is what it gives without them. */
export const givesAnswers = (fn: AnyNode): boolean => fn.givesAnswers === true

export function respellLoader(file: string, program: AnyNode): void {
  if (!WITH_LOADER.test(basename(file))) return
  const body = asNodes(program.body)
  const names = answersIn(body)
  const loader = names.size ? loaderIn(body) : undefined
  const own = asNode(loader?.body)
  if (!loader || !own) return
  const isBlock = own.type === 'BlockStatement'
  const all = isBlock
    ? own
    : made(own, {
        type: 'BlockStatement',
        body: [made(own, { type: 'ReturnStatement', argument: own })],
      })
  if (!thrown(all, names)) return
  loader.givesAnswers = true
  if (!isBlock) Object.assign(loader, { body: all, expression: false })
}
