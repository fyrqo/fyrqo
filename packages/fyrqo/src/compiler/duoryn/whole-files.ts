/**
 * `import * as prices from './prices'` as imports of what the file reads of it: `prices.total(rows)` is a call of `total`.
 * The syntax of a file is changed here once, as in `respell.ts`. A file that hands the whole of it on keeps it.
 */

import { type AnyNode, asNode, asNodes, isNode } from '../ast.ts'
import { nameOf } from '../routes.ts'
import { made, named } from '../targets/made.ts'

/** The parts of a node that run: a type has names of its own. */
function* running(node: AnyNode): Generator<AnyNode> {
  const isType = /^TS/.test(node.type) && !/^TS(As|Satisfies|NonNull)Expression$/.test(node.type)
  if (isType) return
  for (const [key, part] of Object.entries(node)) {
    if (key === 'parent') continue
    // `{ prices: 1 }` and `row.prices` are other names.
    if ((key === 'property' || key === 'key') && node.computed !== true && node.shorthand !== true)
      continue
    for (const one of [part].flat()) if (isNode(one)) yield one
  }
}

/** Where `node` reads a part of the file `name`. Nothing: it does something else with the name, or has another one. */
function partsOf(node: AnyNode, name: string): AnyNode[] | undefined {
  if (node.type === 'MemberExpression' && nameOf(node.object) === name)
    return node.computed === true || node.optional === true ? undefined : [node]
  if (/^(JSX)?Identifier$/.test(node.type) && nameOf(node) === name) return undefined
  const all: AnyNode[] = []
  for (const part of running(node)) {
    const found = partsOf(part, name)
    if (!found) return undefined
    all.push(...found)
  }
  return all
}

/** Changes the imports of whole files at the top of a file. */
export function respellWholeFiles(program: AnyNode): void {
  if (!Array.isArray(program.body)) return
  const body = asNodes(program.body)
  for (const node of body) {
    if (node.type !== 'ImportDeclaration' || node.importKind === 'type') continue
    const whole = asNodes(node.specifiers).find(({ type }) => type === 'ImportNamespaceSpecifier')
    const name = whole && nameOf(whole.local)
    if (!whole || name === undefined) continue
    const others = body.filter((one) => one !== node)
    const uses = others.map((one) => partsOf(one, name))
    if (uses.some((found) => !found)) continue
    const parts = new Map<string, AnyNode>()
    for (const use of uses.flatMap((found) => found ?? [])) {
      const property = asNode(use.property)
      const of = property && nameOf(property)
      if (!property || of === undefined) continue
      const local = `${name}__${of}`
      if (!parts.has(of))
        parts.set(
          of,
          made(property, {
            type: 'ImportSpecifier',
            imported: named(property, of),
            local: named(property, local),
          }),
        )
      for (const key of Object.keys(use)) if (key !== 'end') Reflect.deleteProperty(use, key)
      Object.assign(use, { type: 'Identifier', name: local, start: property.start })
    }
    const rest = asNodes(node.specifiers).filter((one) => one !== whole)
    node.specifiers = [...rest, ...parts.values()]
  }
}
