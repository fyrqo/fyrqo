/**
 * Route files that hand on what another file has: `export { GET } from '../features/orders.ts'` and
 * `export { AccountPage as default } from '../features/account.tsx'`. A function is written as one of the file's own that
 * calls it, and a component as one that shows it with what the page gives.
 */

import { basename } from 'node:path'
import { type AnyNode, asNode, asNodes } from '../ast.ts'
import { nameOf } from '../routes.ts'
import type { Node } from '../rust/emit.ts'
import type { Item } from './scan.ts'

const ROUTE_FILE = /^\+(page|layout|server)\.tsx?$/

/** What of a route file is given the request and nothing else. */
const OF_REQUEST = /^(GET|POST|PUT|PATCH|DELETE|loader|action)$/

/** What a component of another file can get from here. */
const GIVEN = /^(data|children)$/

/** What a page gives, in the component that shows the one of another file. */
const GIVEN_TO = 'given_props'

type Place = Pick<AnyNode, 'start' | 'end'>

const identifier = (name: string, { start, end }: Place): AnyNode => ({
  type: 'Identifier',
  name,
  start,
  end,
})

const arrow = (params: AnyNode[], body: AnyNode, { start, end }: Place): AnyNode => ({
  type: 'ArrowFunctionExpression',
  params,
  body,
  expression: true,
  async: false,
  start,
  end,
})

/** `export const GET = (ctx) => local(ctx)` */
function calling(name: string, local: string, at: Place): AnyNode {
  const { start, end } = at
  const call = {
    type: 'CallExpression',
    callee: identifier(local, at),
    arguments: [identifier('ctx', at)],
    optional: false,
    start,
    end,
  }
  const init = arrow([identifier('ctx', at)], call, at)
  const one = { type: 'VariableDeclarator', id: identifier(name, at), init, start, end }
  const declaration = {
    type: 'VariableDeclaration',
    kind: 'const',
    declarations: [one],
    start,
    end,
  }
  return { type: 'ExportNamedDeclaration', declaration, specifiers: [], source: null, start, end }
}

/** One `export { … } from`, with an import and an export for each name that a route has. */
function apart(node: AnyNode, imported: ReadonlySet<string>): AnyNode[] {
  if (node.type !== 'ExportNamedDeclaration' || node.exportKind === 'type') return [node]
  const { source, start, end } = node
  const specifiers = asNodes(node.specifiers)
  const taken: AnyNode[] = []
  const made: AnyNode[] = []
  const rest = specifiers.filter((spec) => {
    const [from, name] = [asNode(spec.local), nameOf(spec.exported) ?? '']
    const own = nameOf(from) ?? ''
    if (!from || spec.exportKind === 'type') return true
    if (!(OF_REQUEST.test(name) || (source && name === 'default'))) return true
    if (!source && !imported.has(own)) return true
    // A name in lower case would be a tag of HTML in JSX.
    const local = source ? `Taken_${name}` : own
    const at = identifier(local, from)
    if (source)
      taken.push({
        type: 'ImportSpecifier',
        imported: from,
        local: at,
        start: from.start,
        end: from.end,
      })
    made.push(
      name === 'default'
        ? { type: 'ExportDefaultDeclaration', declaration: at, start: from.start, end: from.end }
        : calling(name, local, from),
    )
    return false
  })
  if (!made.length) return [node]
  return [
    ...(taken.length ? [{ type: 'ImportDeclaration', specifiers: taken, source, start, end }] : []),
    ...(rest.length ? [{ ...node, specifiers: rest }] : []),
    ...made,
  ]
}

export function respellExports(file: string, program: AnyNode): void {
  if (!ROUTE_FILE.test(basename(file))) return
  const body = asNodes(program.body)
  const imported = new Set(
    body.flatMap((node) =>
      node.type === 'ImportDeclaration'
        ? asNodes(node.specifiers).map(({ local }) => nameOf(local) ?? '')
        : [],
    ),
  )
  program.body = body.flatMap((node) => apart(node, imported))
}

/**
 * The component `shown` of another file, which is called `local` here, as one of this file. `undefined`: it takes more than
 * can be given from here.
 */
export function showing(
  local: string,
  shown: Node,
  at: number,
  gives: { readonly loader: boolean; readonly layout: boolean },
): Item | undefined {
  const [taken, more] = asNodes(shown.params)
  if (more || /^[a-z]/.test(local)) return undefined
  // No name stands there, so nothing takes the type of the component for that of `data`.
  const place = { start: at + 1, end: at + local.length }
  const all = [...(gives.loader ? ['data'] : []), ...(gives.layout ? ['children'] : [])]
  const named =
    taken?.type === 'ObjectPattern'
      ? asNodes(taken.properties).map(({ key, computed }) => (computed ? '' : (nameOf(key) ?? '')))
      : taken && all
  if (named?.some((name) => !GIVEN.test(name))) return undefined
  const names = all.filter((name) => named?.includes(name))
  const tag = { type: 'JSXIdentifier', name: local, ...place }
  const held = (name: string): AnyNode => ({
    type: 'JSXExpressionContainer',
    expression: {
      type: 'MemberExpression',
      object: identifier(GIVEN_TO, place),
      property: identifier(name, place),
      computed: false,
      ...place,
    },
    ...place,
  })
  const attributes = names
    .filter((name) => name === 'data')
    .map((name) => ({
      type: 'JSXAttribute',
      name: { type: 'JSXIdentifier', name, ...place },
      value: held(name),
      ...place,
    }))
  const children = names.filter((name) => name === 'children').map(held)
  const openingElement = { type: 'JSXOpeningElement', name: tag, attributes, ...place }
  const element = {
    type: 'JSXElement',
    openingElement: { ...openingElement, selfClosing: !children.length },
    closingElement: children.length ? { type: 'JSXClosingElement', name: tag, ...place } : null,
    children,
    ...place,
  }
  const params = names.length ? [identifier(GIVEN_TO, place)] : []
  return { name: 'default', at, node: arrow(params, element, place) }
}
