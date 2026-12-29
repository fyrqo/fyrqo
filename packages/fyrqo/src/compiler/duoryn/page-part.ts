/**
 * A route file of a page on its way to Duoryn: what `+page.tsx` or `+layout.tsx` adds to a page, as one function of the
 * request. Its loader, its `head` and its component run in it one after the other, so that no value is passed on between
 * them. The document around it is not here (`cli/duo-pages.ts`).
 */

import { isNode, unwrapTs } from '../ast.ts'
import { type EmitContext, Emitter, type Node, type Scope } from '../rust/emit.ts'
import { bindBehind } from '../rust/request.ts'
import { type Fn, held, type Step, type Taken, type Value } from '../targets/form.ts'
import type { Refusal } from '../targets/rule.ts'
import { DUORYN } from './rules.ts'
import type { Item, Scan } from './scan.ts'

/** What the build knows of a route file of a page from running it. */
export interface PageFile {
  readonly kind: 'page' | 'layout'
  /** It exports a loader. */
  readonly loader: boolean
  /** Its `head` is a function. Any other is the same for all requests, so the build has it. */
  readonly head: boolean
}

/** The name in the form of what a page or a layout adds. No code can have it. */
export const PAGE_PART_NAME = '+part'

type PartValue = Extract<Value, { op: 'part' }>

type Refuse = (refusal: Refusal, at: number) => never

/** The exports that a part is made of, which have to be functions of the file itself. */
interface Parts {
  readonly shown: Item
  readonly loader: Item | undefined
  readonly head: Item | undefined
}

export function partsIn(scan: Scan, file: PageFile, refuse: Refuse): Parts {
  const item = (name: string): Item => {
    const local = scan.exports.get(name)
    const found = local === undefined ? undefined : scan.functions.get(local)
    if (found) return found
    const at = local === undefined ? undefined : scan.constants.get(local)?.at
    return refuse(DUORYN.pageFunction(name), at ?? 0)
  }
  return {
    shown: item('default'),
    loader: file.loader ? item('loader') : undefined,
    head: file.head ? item('head') : undefined,
  }
}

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

/** `node` with each `props.data` as a name of its own, which `props` alone does not have in a form. */
const withFields = (node: Node, props: string, fields: readonly string[]): Node =>
  rewritten(node, (of) => {
    if (of.type !== 'MemberExpression' || of.computed) return undefined
    const { object, property } = of
    const isField =
      object.type === 'Identifier' && object.name === props && fields.includes(property.name)
    return isField ? { ...property, name: fieldOf(props, property.name), end: of.end } : undefined
  })

const fieldOf = (props: string, field: string): string => `${props}.${field}`

/**
 * Binds what a component or a `head` function is given. `values`: the fields that are values here. The others are parts of
 * the request.
 */
function given(
  em: Emitter,
  fn: Node,
  scope: Scope,
  values: Readonly<Record<string, Value>>,
  refuse: Refuse,
): { takes: Step[]; fn: Node } {
  const [pat, more] = fn.params
  if (more) refuse(DUORYN.builtin('this form of the properties'), more.start)
  if (!pat) return { takes: [], fn }
  if (pat.type === 'Identifier') {
    scope.set(pat.name, { kind: 'ctx', variable: 'ctx' })
    const takes = Object.entries(values).map(([field, value]): Step => {
      const name = fieldOf(pat.name, field)
      const place = { is: 'variable', name, kept: 'copied' } as const
      scope.set(name, { kind: 'value', at: place })
      return { op: 'keep', name, value }
    })
    return { takes, fn: withFields(fn, pat.name, Object.keys(values)) }
  }
  if (pat.type !== 'ObjectPattern')
    return refuse(DUORYN.builtin('this form of the properties'), pat.start)
  const properties: Node[] = pat.properties
  const isValue = (p: Node): boolean =>
    p.type !== 'RestElement' && !p.computed && Object.hasOwn(values, String(p.key?.name))
  const takes = properties.filter(isValue).flatMap((p) => {
    const value = values[p.key.name]
    return value ? em.bind(p.value, value, scope) : []
  })
  const others = properties.filter((p) => !isValue(p))
  for (const p of others)
    if (p.type === 'RestElement') refuse(DUORYN.builtin('`...rest` of the properties'), p.start)
  return {
    takes: [...takes, ...(bindBehind(em, { ...pat, properties: others }, '', scope) ?? [])],
    fn,
  }
}

const ELEMENTS: Readonly<Record<string, string>> = { meta: 'meta', links: 'link' }

/**
 * `head` with its `meta` and `links` as the elements that they stand for: `[{ name: 'robots', content }]` is
 * `<meta name="robots" content={content}>`, so the rules of elements hold for them.
 */
function withElements(node: Node, refuse: Refuse): Node {
  const element = (tag: string, of: Node): Node => {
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
        value: { ...p.value, type: 'JSXExpressionContainer', expression: p.value },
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
  return rewritten(node, (of) => {
    const tag = of.type === 'Property' && !of.computed ? ELEMENTS[of.key.name] : undefined
    if (!tag) return undefined
    const list: Node = unwrapTs(of.value)
    if (list.type !== 'ArrayExpression') return refuse(DUORYN.headList(), of.start)
    const items: Node[] = list.elements
    const children = items.map((item) => element(tag, unwrapTs(item)))
    return { ...of, value: { ...list, type: 'JSXFragment', children } }
  })
}

/** What a page or a layout adds to the page, as a function that is given the page inside of it. */
export function partOf(
  ctx: EmitContext,
  scope: Scope,
  { shown, loader, head }: Parts,
  { kind, island }: Pick<PageFile, 'kind'> & Pick<PartValue, 'island'>,
  refuse: Refuse,
): Fn {
  const inner = scope.child()
  inner.set('\0ctx', { kind: 'ctx', variable: 'ctx' })
  const em = new Emitter(ctx, { async: true, ret: [{ kind: 'own' }], island: !!island })
  const data = em.uid('__data')
  const body = (fn: Node, values: Readonly<Record<string, Value>>): Taken => {
    const own = inner.child()
    const bound = given(em, fn, own, values, refuse)
    return { takes: bound.takes, gives: em.fnBodyValue(bound.fn, own) }
  }
  const load = (of: Node): Taken => {
    const own = inner.child()
    const [context, more] = of.params
    if (more) refuse(DUORYN.builtin('this form of the context'), more.start)
    const takes = context ? (bindBehind(em, context, '', own) ?? []) : []
    return { takes, gives: em.fnBodyValue(of, own) }
  }
  const loaded: Value = loader ? held(data) : { op: 'undefined' }
  const props: Readonly<Record<string, Value>> =
    kind === 'page'
      ? { data: loaded, form: { op: 'undefined' } }
      : { data: loaded, children: { op: 'helper', name: 'children', last: true } }
  const gives: Value = {
    op: 'part',
    data,
    loader: loader && { value: load(loader.node), at: loader.at },
    head: head && body(withElements(head.node, refuse), { data: loaded }),
    shown: body(shown.node, props),
    island,
    at: shown.at,
  }
  return {
    name: PAGE_PART_NAME,
    params: kind === 'layout' ? ['children'] : [],
    body: { takes: [], does: { gives, ending: { from: 'function' } }, calls: true },
    waits: false,
    at: shown.at,
  }
}
