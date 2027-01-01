/**
 * Components, `<Show>` and `<For>` for a target that has a type for every value (`EmitContext.typed`). They are forms of
 * their own there (`targets/form.ts`), and what has none yet is refused, so the page stays JavaScript.
 */

import { decodeEntities } from '#config/entities'
import { jsxAttrName } from '../ast.ts'
import {
  type Field,
  held,
  itemOf,
  type RecordPart,
  type Step,
  type Value,
} from '../targets/form.ts'
import { inComponent, refused } from '../targets/rule.ts'
import { forComponent } from './callbacks.ts'
import type { Binding, Node, Scope } from './emit.ts'
import { ident, variable } from './names.ts'
import type { PageEmitter } from './pages.ts'
import { COMPONENTS } from './rules/context.ts'

/** What of a page a target with types has no form for. */
export const PAGE_PART = refused(
  'parts of a page such as `<Await>` and elements with spread attributes',
  inComponent(
    "import { Await } from 'fyrqo'\nconst later = async () => 1\nexport default function Page() { return <Await value={later()}>{(n) => <b>{n}</b>}</Await> }",
  ),
  (what: string) => `${what} has no Duoryn form yet.`,
)

/** What a page's own writer gives this one: an attribute by its name, and what stands between two tags. */
interface Parts {
  attrOf(node: Node, name: string): Node | null | undefined
  renderFn(em: PageEmitter, node: Node): Node | undefined
  children(em: PageEmitter, node: Node, scope: Scope): Value | undefined
}

type RecordForm = Extract<Value, { op: 'record' }>

/** The properties of a component, with `children` when something stands between its tags. */
function propsOf(em: PageEmitter, node: Node, scope: Scope, parts: Parts): RecordForm {
  const out: RecordPart[] = []
  let fields: Field[] = []
  const flush = (): void => {
    if (fields.length) out.push({ fields })
    fields = []
  }
  const attributes: Node[] = node.openingElement.attributes
  for (const attr of attributes) {
    if (attr.type === 'JSXSpreadAttribute') {
      flush()
      out.push({ spread: em.value(attr.argument, scope) })
      continue
    }
    const name = jsxAttrName(attr)
    if (name.startsWith('client:')) continue
    const written: Node | null = attr.value
    if (written === null) {
      fields.push({ name, value: { op: 'boolean', value: true } })
      continue
    }
    if (written.type === 'Literal') {
      fields.push({
        name,
        value: { op: 'text', value: decodeEntities(String(written.value)) },
      })
      continue
    }
    const expr: Node = written.type === 'JSXExpressionContainer' ? written.expression : written
    if (expr.type === 'JSXEmptyExpression') continue
    if (name === 'ref') continue
    const isOn = /^on[A-Z:]/.test(name)
    const given = isOn ? forComponent(expr, { scope, file: em.ctx.file }) : expr
    fields.push({ name, value: em.value(given, scope) })
  }
  const children = parts.children(em, node, scope)
  if (children) fields.push({ name: 'children', value: children })
  flush()
  return { op: 'record', parts: out, at: node.start }
}

/** The name of a tag, `Icon` or `props.icon`, as the expression that it is. */
const asExpression = (name: Node): Node =>
  name.type === 'JSXMemberExpression'
    ? {
        ...name,
        type: 'MemberExpression',
        object: asExpression(name.object),
        property: { ...name.property, type: 'Identifier' },
        computed: false,
        optional: false,
      }
    : { ...name, type: 'Identifier' }

/** A component of the app, called where it stands. */
export function component(
  em: PageEmitter,
  node: Node,
  name: string,
  scope: Scope,
  parts: Parts,
): Value {
  const b = scope.get(name)
  if (b?.kind === 'fn') {
    em.ctx.uses.add(b.path)
    em.calls = true
    const props = propsOf(em, node, scope, parts)
    return { op: 'component', to: b.path, props, at: node.start }
  }
  if (b?.kind === 'image') return image(em, node, b.path, propsOf(em, node, scope, parts))
  if (b?.kind === 'island') return island(em, node, b, propsOf(em, node, scope, parts))
  if (b?.kind === 'stays' && b.shared) return em.fail(node, b.shared)
  if (b?.kind === 'npm') return em.fail(node, PAGE_PART(`\`<${name}>\` of \`${b.source}\``))
  if (b?.kind === 'closure' && !b.use) return em.fail(node, COMPONENTS.inner(name))
  const tag: Node = node.openingElement.name
  if (b?.kind === 'closure' || b?.kind === 'value' || tag.type === 'JSXMemberExpression') {
    const props = propsOf(em, node, scope, parts)
    const isBare = props.parts.length === 0
    return {
      op: 'apply',
      fn: em.value(asExpression(tag), scope),
      args: isBare ? [] : [props],
      loose: true,
      why: COMPONENTS.unknown(name),
      at: node.start,
    }
  }
  return em.fail(node, COMPONENTS.unknown(name))
}

/** The fields of a component's properties, when all of them are written out. */
function fieldsOf(
  em: PageEmitter,
  node: Node,
  { parts }: RecordForm,
  what: string,
): readonly Field[] {
  const [first, ...more] = parts
  const fields = first && 'fields' in first ? first.fields : []
  if (more.length || (first && !('fields' in first)))
    return em.fail(node, PAGE_PART(`${what} with spread attributes`))
  return fields
}

/** `<Image>` of `fyrqo/image`. */
function image(em: PageEmitter, node: Node, to: string, form: RecordForm): Value {
  const props = fieldsOf(em, node, form, 'An `<Image>`')
  const src = props.find(({ name }) => name === 'src')?.value
  if (!src) return em.fail(node, PAGE_PART('An `<Image>` without a `src`'))
  em.ctx.uses.add(to)
  em.calls = true
  return { op: 'image', to, src, props: props.filter(({ name }) => name !== 'src'), at: node.start }
}

const CLIENT = 'client:'

/** A component that the browser brings to life: it gets its properties as JSON. */
function island(
  em: PageEmitter,
  node: Node,
  { path, name, file }: Extract<Binding, { kind: 'island' }>,
  form: RecordForm,
): Value {
  const { at } = form
  const props = fieldsOf(em, node, form, 'An island')
  if (props.some((prop) => prop.name === 'url'))
    return em.fail(node, PAGE_PART('An island with a `url`'))
  let strategy = 'visible'
  const attributes: Node[] = node.openingElement.attributes
  for (const attr of attributes) {
    const said = jsxAttrName(attr)
    if (!said.startsWith(CLIENT)) continue
    if (attr.value || said === 'client:only') return em.fail(attr, PAGE_PART(`\`${said}\``))
    strategy = said.slice(CLIENT.length)
  }
  em.ctx.uses.add(path)
  em.calls = true
  return { op: 'island', to: path, props, name, file, strategy, at }
}

/** `<Show>`, `<For>`, `<Suspense>` and `<ErrorBoundary>`. */
export function flow(em: PageEmitter, kind: string, node: Node, scope: Scope, parts: Parts): Value {
  const fallbackNode = parts.attrOf(node, 'fallback')
  const none = (): Value =>
    fallbackNode ? em.side(() => em.value(fallbackNode, scope)) : { op: 'undefined' }
  if (kind === 'Show') {
    const when = parts.attrOf(node, 'when')
    if (!when) return em.fail(node, COMPONENTS.showWhen())
    const render = parts.renderFn(em, node)
    const test = em.value(when, scope)
    if (!render?.params.length) {
      const then = em.side(() =>
        render
          ? em.fnBodyValue(render, scope.child())
          : (parts.children(em, node, scope) ?? { op: 'undefined' }),
      )
      return { op: 'choice', test, then, otherwise: none() }
    }
    const inner = scope.child()
    const name = em.uid('__w')
    const takes = em.bind(render.params[0], held(name), inner, { known: 'some' })
    const then = em.fnBodyValue(render, inner)
    return { op: 'shown', when: test, name, takes, then, otherwise: none(), at: node.start }
  }
  if (kind === 'Suspense' || kind === 'ErrorBoundary') {
    const render = parts.renderFn(em, node)
    const value = render
      ? em.fnBodyValue(render, scope.child())
      : (parts.children(em, node, scope) ?? { op: 'undefined' })
    return { op: 'region', kind, value, at: node.start }
  }
  if (kind !== 'For') return em.fail(node, PAGE_PART(`\`<${kind}>\``))
  const each = parts.attrOf(node, 'each')
  if (!each) return em.fail(node, COMPONENTS.forEach())
  const render = parts.renderFn(em, node)
  if (!render) return em.fail(node, COMPONENTS.forRender())
  const list = em.value(each, scope)
  const inner = scope.child()
  const helpers = {
    list: em.uid('__arr'),
    out: em.uid('__out'),
    index: em.uid('__i'),
    item: em.uid('__item'),
    total: undefined,
  }
  // With `key` the browser gets accessors. Each row is written once here, so one is its value (RFC 0016).
  const keyed = parts.attrOf(node, 'key') !== undefined
  const param = (p: Node | undefined, value: Value): Step[] => {
    if (!p || !keyed) return em.bind(p, value, inner)
    if (p.type !== 'Identifier') return em.fail(p, COMPONENTS.forNames())
    const place = variable(ident(p.name))
    inner.set(p.name, { kind: 'accessor', variable: place.name })
    return [{ op: 'let', place, changes: false, value, at: p.start, accessor: true }]
  }
  const takes = [
    ...param(render.params[0], itemOf(helpers.item)),
    ...param(render.params[1], { op: 'position', name: helpers.index }),
  ]
  const rows: Value = {
    op: 'each',
    way: 'map',
    on: { value: list, known: 'list', sure: true, shown: 'each' },
    helpers,
    takes,
    gives: em.fnBodyValue(render, inner),
    start: undefined,
    at: node.start,
  }
  return fallbackNode ? { op: 'rows', rows, none: none(), at: node.start } : rows
}
