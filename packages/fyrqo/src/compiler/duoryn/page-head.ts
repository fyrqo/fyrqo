/**
 * What the `head` function of a page gives, on its way to Duoryn. Its `meta` and `links` are written as the elements that
 * they stand for: `[{ name: 'robots', content }]` is `<meta name="robots" content={content}>`, so the rules of elements
 * hold for them. A function of the app may work it out for several pages.
 */

import { isNode, unwrapTs } from '../ast.ts'
import type { Node } from '../rust/emit.ts'
import type { Refusal } from '../targets/rule.ts'
import { MARKUP, type RecordType, type Type } from '../targets/types.ts'
import { DUORYN } from './rules.ts'

type Refuse = (refusal: Refusal, at: number) => never

/** The end of the name in the form of a function that is written once more, for what a `head` gives. No code can have it. */
export const HEAD = '+head'

/** The name in the scope of the function that translates a text of a `head`. No code can have it. */
export const HEAD_TEXT = '+text'

const ELEMENTS: Readonly<Record<string, string>> = { meta: 'meta', links: 'link' }

/** A copy of `node` in which `change` has put other nodes. What it gives nothing for is looked into. */
export function rewritten(node: Node, change: (of: Node) => Node | undefined): Node {
  const inside = (part: unknown): unknown =>
    Array.isArray(part) ? part.map(inside) : isNode(part) ? rewritten(part, change) : part
  const made = change(node)
  if (made) return made
  const out: Node = { ...node }
  for (const [key, part] of Object.entries(node)) if (key !== 'parent') out[key] = inside(part)
  return out
}

/** `{ name: 'robots', content }` as an element. */
function element(tag: string, of: Node, refuse: Refuse): Node {
  /** The text of `<meta>` has a translation, as a title has. */
  const said = (name: string, value: Node): Node =>
    tag === 'meta' && name === 'content'
      ? {
          ...value,
          type: 'CallExpression',
          callee: { ...value, type: 'Identifier', name: HEAD_TEXT },
          arguments: [value],
        }
      : value
  if (of.type !== 'ObjectExpression') return refuse(DUORYN.headList(), of.start)
  const properties: Node[] = of.properties
  const attributes = properties.map((p): Node => {
    const name = p.key?.name ?? p.key?.value
    if (p.type !== 'Property' || p.computed || typeof name !== 'string')
      return refuse(DUORYN.headList(), p.start)
    return {
      ...p,
      type: 'JSXAttribute',
      name: { ...p.key, type: 'JSXIdentifier', name },
      value: { ...p.value, type: 'JSXExpressionContainer', expression: said(name, p.value) },
    }
  })
  const opening = {
    ...of,
    type: 'JSXOpeningElement',
    name: { ...of, type: 'JSXIdentifier', name: tag },
    attributes,
  }
  return { ...of, type: 'JSXElement', openingElement: opening, children: [] }
}

const shown = (expression: Node): Node => ({
  ...expression,
  type: 'JSXExpressionContainer',
  expression,
})

/** The elements of a list: one written out, one of two, or one that `map` makes of another. */
function elements(tag: string, of: Node, refuse: Refuse): Node {
  const list: Node = unwrapTs(of)
  switch (list.type) {
    case 'ArrayExpression': {
      const items: Node[] = list.elements
      const children = items.map((item) =>
        item.type === 'SpreadElement'
          ? shown(elements(tag, item.argument, refuse))
          : element(tag, unwrapTs(item), refuse),
      )
      return { ...list, type: 'JSXFragment', children }
    }
    case 'ConditionalExpression': {
      const [consequent, alternate] = [list.consequent, list.alternate].map((one: Node) =>
        elements(tag, one, refuse),
      )
      return { ...list, consequent, alternate }
    }
    case 'CallExpression': {
      const [callback, more]: Node[] = list.arguments
      const body: Node | undefined = callback?.body && unwrapTs(callback.body)
      const isMap = list.callee.type === 'MemberExpression' && list.callee.property.name === 'map'
      if (!isMap || !callback || !body || more) break
      return { ...list, arguments: [{ ...callback, body: element(tag, body, refuse) }] }
    }
    case 'Identifier':
      if (list.name === 'undefined') return { ...list, type: 'JSXFragment', children: [] }
  }
  return refuse(DUORYN.headList(), list.start)
}

const tagOf = (of: Node): string | undefined =>
  of.type === 'Property' && !of.computed ? ELEMENTS[of.key.name] : undefined

/** Each `meta` and `links` that a function gives, and each function of the app that gives it some. */
function given(fn: Node): { lists: Set<Node>; calls: Set<Node> } {
  const lists = new Set<Node>()
  const calls = new Set<Node>()
  const value = (of: Node): void => {
    const node: Node = unwrapTs(of)
    if (node.type === 'ConditionalExpression')
      for (const one of [node.consequent, node.alternate]) value(one)
    if (node.type === 'CallExpression' && node.callee.type === 'Identifier') calls.add(node.callee)
    if (node.type !== 'ObjectExpression') return
    const properties: Node[] = node.properties
    for (const p of properties)
      if (p.type === 'SpreadElement') value(p.argument)
      else if (tagOf(p)) lists.add(p)
  }
  const statement = (node: Node): void => {
    if (/Function/.test(node.type)) return
    if (node.type === 'ReturnStatement') {
      if (node.argument) value(node.argument)
      return
    }
    for (const [key, part] of Object.entries(node))
      if (key !== 'parent') for (const one of [part].flat()) if (isNode(one)) statement(one)
  }
  if (fn.body.type === 'BlockStatement') statement(fn.body)
  else value(fn.body)
  return { lists, calls }
}

/** Whether a function gives what a `head` does, with elements. */
export const givesHead = (fn: Node): boolean => given(fn).lists.size > 0

/**
 * `fn` with elements in the place of its `meta` and `links`. `named`: the name in the scope of the function of the app
 * that has them in the same way, when the name is that of one.
 */
export function withElements(
  fn: Node,
  named: (name: string) => string | undefined,
  refuse: Refuse,
): Node {
  const { lists, calls } = given(fn)
  return rewritten(fn, (of) => {
    if (calls.has(of)) {
      const name = named(of.name)
      return name === undefined ? undefined : { ...of, name }
    }
    const tag = lists.has(of) ? tagOf(of) : undefined
    if (!tag) return undefined
    const all = elements(tag, of.value, refuse)
    const value =
      all.type === 'JSXFragment' ? all : { ...all, type: 'JSXFragment', children: [shown(all)] }
    return { ...of, value }
  })
}

/** The type of what such a function gives, whose `type` in the code is one with lists. */
export function headType(type: Type): RecordType | undefined {
  if (type.is !== 'record') return undefined
  const fields = [...type.fields].map(([name, of]) => [name, ELEMENTS[name] ? MARKUP : of] as const)
  return { is: 'record', name: undefined, fields: new Map(fields) }
}
