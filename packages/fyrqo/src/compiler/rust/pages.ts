/**
 * Pages in portable code: the Rust of JSX. Elements, fragments, components and the parts with a flow of their own
 * (`<Show>`, `<For>`, `<Await>`, `<Suspense>`, `<ErrorBoundary>`) give the exact HTML that the TypeScript
 * runtime gives. The emitter compiles the expressions in them.
 */

import { decodeEntities } from '#config/entities'
import { JSON_TYPE, KEPT_OUT } from '#config/raw-text'
import { booleanText } from '#config/text'
import { jsxAttrName, jsxName, unwrapTs } from '../ast.ts'
import {
  cleanJsxText,
  escapeAttr,
  escapeText,
  isContent,
  RAW_TEXT_ELEMENTS,
  VOID_ELEMENTS,
} from '../html.ts'
import {
  type HoldsRaw,
  held,
  itemOf,
  leaf,
  type Piece,
  type Step,
  type Value,
} from '../targets/form.ts'
import type { Refusal } from '../targets/rule.ts'
import { forComponent } from './callbacks.ts'
import type { About, EmitContext, FnState, Node, Scope } from './emit.ts'
import { deferred } from './given.ts'
import { knownOf } from './known.ts'
import { filled, pushed, type Writer, written } from './markup.ts'
import { FAILED, THROWN } from './members.ts'
import { captures, ident, variable } from './names.ts'
import { isFn, literal } from './nodes.ts'
import { record, refer, rust, rustStr, taking } from './print.ts'
import { COMPONENTS } from './rules/context.ts'
import { PAGE_PART, component as typedComponent, flow as typedFlow } from './typed-pages.ts'

/** What this module needs of the emitter. */
export interface PageEmitter {
  readonly ctx: EmitContext
  readonly fn: FnState
  /** Whether the `<select>` around what is written has a `value`, or `undefined` outside of one. */
  selecting: 'value' | 'plain' | undefined
  calls: boolean
  uid(prefix: string): string
  fail(node: Node, refusal: Refusal): never
  /** A value that the page shows at once: of a signal, what it holds. */
  visible(node: Node, scope: Scope): Value
  expr(node: Node, scope: Scope): string
  value(node: Node, scope: Scope): Value
  bind(p: Node | undefined, value: Value, scope: Scope, about?: About): Step[]
  fnBodyValue(fn: Node, scope: Scope): Value
  side(walk: () => Value): Value
  waits(node: Node | null | undefined): void
  shows(node: Node | null | undefined): void
  promised(node: Node, scope: Scope): boolean
}

/** The components that are a part of the language of pages. */
export const BUILTIN_FLOW: ReadonlySet<string> = new Set([
  'Suspense',
  'Await',
  'Show',
  'For',
  'ErrorBoundary',
])

const isComponentTag = (name: Node): boolean =>
  name.type === 'JSXMemberExpression' || (name.type === 'JSXIdentifier' && /^[A-Z]/.test(name.name))

interface Child {
  kind: 'text' | 'element' | 'expr' | 'component'
  node: Node
  text?: string
}

function children(list: Node[]): Child[] {
  const out: Child[] = []
  for (const c of list) {
    if (c.type === 'JSXText') {
      const text = cleanJsxText(c.raw ?? c.value)
      if (text) out.push({ kind: 'text', node: c, text })
    } else if (c.type === 'JSXExpressionContainer') {
      if (c.expression.type !== 'JSXEmptyExpression') out.push({ kind: 'expr', node: c })
    } else if (c.type === 'JSXElement') {
      out.push({ kind: isComponentTag(c.openingElement.name) ? 'component' : 'element', node: c })
    } else out.push({ kind: 'expr', node: c })
  }
  return out
}

export function jsx(em: PageEmitter, node: Node, scope: Scope): Value {
  if (!em.fn.async && !em.ctx.typed) em.fail(node, COMPONENTS.jsxOutside())
  if (node.type === 'JSXFragment') return fragment(em, node.children, scope, node.start)
  const name = node.openingElement.name
  if (isComponentTag(name)) return component(em, node, scope)
  return element(em, node, scope)
}

/** A fragment: each child escaped like `esc()`, so text escapes quotes too. */
export const fragment = (em: PageEmitter, list: Node[], scope: Scope, at: number): Value => ({
  op: 'markup',
  pieces: children(list).map((p) => ({ is: 'inside', value: childValue(em, p, scope) })),
  at,
})

/** A child as a value: text as a string, everything else compiled. */
export function childValue(em: PageEmitter, p: Child, scope: Scope): Value {
  if (p.kind === 'text') return { op: 'text', value: decodeEntities(p.text ?? '') }
  if (p.node.type === 'JSXExpressionContainer' || p.node.type === 'JSXSpreadChild') {
    em.shows(p.node.expression)
    return em.visible(p.node.expression, scope)
  }
  return jsx(em, p.node, scope)
}

/** A control or spread collects props once, then evaluates its body in the same rendering scope. */
export function elementTag(
  em: PageEmitter,
  el: Node,
  scope: Scope,
  tag: string,
  attrs: Node[],
): string {
  const skip = new Set(
    attrs.map(jsxAttrName).filter((name) => /^(?:ref$|client:|on[A-Z:])/.test(name)),
  )
  const props = propsOf(em, { ...el, children: [] }, scope, skip)
  const kids = children(el.children)
  let code = `{ let __attrs = ${props};`
  if (tag === 'select') code += ' let r = r.with_selection(&__attrs);'
  if (kids.length > 0) {
    const literal = tag === 'style' || tag === 'script'
    code += ' let __children={ let mut __h=String::new();'
    for (const kid of kids) {
      if (kid.kind === 'text') {
        const text = literal
          ? decodeEntities(kid.text ?? '')
          : escapeText(kid.text ?? '').replace(/&amp;(?=[#\w]+;)/g, '&')
        code += pushed(text)
      } else {
        const child = childValue(em, kid, scope)
        const by: Writer = RAW_TEXT_ELEMENTS.has(tag)
          ? 'fyrqo::html::text_into'
          : kid.kind === 'element'
            ? 'fyrqo::html::esc_into'
            : 'r.hole'
        code += literal ? `__h.push_str(&fyrqo::html::raw(${refer(child)}));` : written(child, by)
      }
    }
    code += ' __h };'
  }
  return `${code} __h.push_str(&r.element(${rustStr(tag)}, &__attrs, ${kids.length ? 'Some(__children)' : 'None'}, ${VOID_ELEMENTS.has(tag)})); }`
}

/** What `el` holds, for a `<style>` or a `<script>` with JSON whose text a target with types writes itself. */
function heldRaw(tag: string, el: Node): HoldsRaw | undefined {
  const kids = children(el.children)
  // What must not stand there may begin in one of two texts and end in the other.
  if (tag === 'style' && kids.length < 2) return kids[0]?.kind === 'element' ? undefined : 'style'
  const isJson = el.openingElement.attributes.some(
    (a: Node) =>
      a.type === 'JSXAttribute' &&
      jsxAttrName(a) === 'type' &&
      a.value?.type === 'Literal' &&
      JSON_TYPE.test(String(a.value.value)),
  )
  return tag === 'script' && isJson && kids.every(({ kind }) => kind !== 'element')
    ? 'json'
    : undefined
}

/** Collects what an element writes. */
class Pieces {
  readonly all: Piece[] = []

  add = (piece: Piece): void => {
    const last = this.all.at(-1)
    if (piece.is === 'html' && last?.is === 'html')
      this.all[this.all.length - 1] = { is: 'html', html: last.html + piece.html }
    else this.all.push(piece)
  }

  push = (html: string): void => this.add({ is: 'html', html })
}

/** What of its attributes an element needs once more. */
interface Read {
  /** What is written in place of its children. */
  raw?: Piece
  /** That of a field or an option. */
  value?: Value
}

/** Writes the tag of an element with its attributes. The `value` of a field that `holds` one is no attribute. */
function startTag(
  em: PageEmitter,
  { tag, attrs, holds }: { tag: string; attrs: Node[]; holds: boolean },
  scope: Scope,
  { add, push }: Pieces,
): Read {
  const read: Read = {}
  push(`<${tag}`)
  for (const attr of attrs) {
    let name = jsxAttrName(attr)
    if (name === 'ref' || name.startsWith('client:') || /^on[A-Z:]/.test(name)) continue
    if (name === 'className') name = 'class'
    if (name === 'htmlFor') name = 'for'
    const v = attr.value as Node | null
    const isValue = name === 'value'
    // Whether it counts depends on the `value` of the `<select>`.
    const asked = name === 'selected' && tag === 'option' && em.selecting === 'value'
    if (v === null) {
      if (isValue) read.value = { op: 'boolean', value: true }
      if (asked) add({ is: 'attribute', name, value: { op: 'boolean', value: true }, own: false })
      else if (!holds || !isValue) push(booleanText(name) ? ` ${name}="true"` : ` ${name}`)
      continue
    }
    if (v.type === 'Literal') {
      const text = decodeEntities(String(v.value))
      if (isContent(name)) {
        read.raw = { is: name === 'innerHTML' ? 'raw' : 'text', value: { op: 'text', value: text } }
        continue
      }
      if (isValue) read.value = { op: 'text', value: text }
      if (asked) add({ is: 'attribute', name, value: { op: 'text', value: text }, own: false })
      else if (!holds || !isValue) push(` ${name}="${escapeAttr(text)}"`)
      continue
    }
    const expr = v.type === 'JSXExpressionContainer' ? v.expression : v
    if (expr.type === 'JSXEmptyExpression') continue
    if (isContent(name)) {
      read.raw = { is: name === 'innerHTML' ? 'raw' : 'text', value: em.visible(expr, scope) }
      continue
    }
    const lit = name === 'style' || isValue || asked ? undefined : literal(expr)
    if (lit) {
      if (typeof lit.value === 'boolean' && booleanText(name)) push(` ${name}="${lit.value}"`)
      else if (lit.value === true) push(` ${name}`)
      else if (lit.value !== false && lit.value !== null)
        push(` ${name}="${escapeAttr(String(lit.value))}"`)
      continue
    }
    const value = em.visible(expr, scope)
    if (isValue) read.value = value
    if (holds && isValue) continue
    if (value.op === 'template') {
      // A text, whatever its parts are.
      push(` ${name}="`)
      filled(value).forEach(add)
      push('"')
      continue
    }
    add({ is: 'attribute', name, value, own: tag.includes('-') })
  }
  push('>')
  return read
}

/** An intrinsic element tree, written into one string. */
export function element(em: PageEmitter, node: Node, scope: Scope): Value {
  const inside = (el: Node, tag: string, to: Pieces, holds: HoldsRaw | undefined): void => {
    // Dynamic children are marked inside islands (`hole`), like the TS runtime does.
    const is = RAW_TEXT_ELEMENTS.has(tag) ? 'text' : 'child'
    for (const kid of children(el.children)) {
      if (holds)
        if (kid.kind === 'text') {
          const [from, by] = KEPT_OUT[holds]
          to.push(decodeEntities(kid.text ?? '').replaceAll(from, by))
        } else to.add({ is: 'raw', value: childValue(em, kid, scope), inside: holds })
      else if (kid.kind === 'text')
        to.push(escapeText(kid.text ?? '').replace(/&amp;(?=[#\w]+;)/g, '&'))
      else if (kid.kind === 'element') build(kid.node, to)
      else to.add({ is, value: childValue(em, kid, scope) })
    }
  }
  const build = (el: Node, to: Pieces): void => {
    const tag = jsxName(el.openingElement.name)
    const attrs: Node[] = el.openingElement.attributes
    const raw = em.ctx.typed ? heldRaw(tag, el) : undefined
    const spreads = attrs.some((a) => a.type === 'JSXSpreadAttribute')
    const holds =
      !spreads &&
      (tag === 'select' || tag === 'textarea') &&
      attrs.some((a) => jsxAttrName(a) === 'value')
    const other =
      spreads || (!raw && (tag === 'style' || (tag === 'script' && children(el.children).length)))
    if (em.ctx.typed) {
      if (other) em.fail(el, PAGE_PART(`This form of \`<${tag}>\``))
      // Only the `<select>` around it says whether it is selected, and nothing says which that is.
      if (tag === 'option' && !em.selecting)
        em.fail(el, PAGE_PART('An `<option>` that is not written inside its `<select>`'))
    } else if (other || holds || tag === 'option') {
      to.add({ is: 'rust', code: elementTag(em, el, scope, tag, attrs) })
      return
    }
    const outer = em.selecting
    if (tag === 'option' && outer === 'value') {
      const [start, held] = [new Pieces(), new Pieces()]
      const read = startTag(em, { tag, attrs, holds }, scope, start)
      if (read.raw) held.add(read.raw)
      else inside(el, tag, held, undefined)
      to.add({ is: 'option', start: start.all, value: read.value, inside: held.all })
      return
    }
    const read = startTag(em, { tag, attrs, holds }, scope, to)
    if (VOID_ELEMENTS.has(tag)) return
    if (tag === 'select') em.selecting = holds ? 'value' : 'plain'
    const part = holds && read.value ? new Pieces() : to
    if (read.raw) part.add(read.raw)
    else inside(el, tag, part, raw)
    if (part !== to && read.value)
      to.add({
        is: tag === 'select' ? 'select' : 'textarea',
        value: read.value,
        inside: part.all,
      })
    if (tag === 'select') em.selecting = outer
    to.push(`</${tag}>`)
  }
  const pieces = new Pieces()
  build(node, pieces)
  return { op: 'markup', pieces: pieces.all, at: node.start }
}

/** Component props as a JS object, in source order (spreads merged like `mergeProps`). */
export function propsOf(
  em: PageEmitter,
  node: Node,
  scope: Scope,
  skip: Set<string> = new Set(),
): string {
  const groups: string[] = []
  let entries: { name: string; code: string }[] = []
  const flush = (): void => {
    if (entries.length) groups.push(record(entries))
    entries = []
  }
  for (const attr of node.openingElement.attributes as Node[]) {
    if (attr.type === 'JSXSpreadAttribute') {
      flush()
      groups.push(em.expr(attr.argument, scope))
      continue
    }
    const name = jsxAttrName(attr)
    if (skip.has(name)) continue
    const v = attr.value as Node | null
    let value: string
    if (v === null) value = 'fyrqo::Value::Bool(true)'
    else if (v.type === 'Literal')
      value = rust({ op: 'text', value: decodeEntities(String(v.value)) })
    else {
      const expr = v.type === 'JSXExpressionContainer' ? v.expression : v
      if (expr.type === 'JSXEmptyExpression') value = 'fyrqo::Value::Undefined'
      else if (name === 'ref') continue
      else {
        const isOn = /^on[A-Z:]/.test(name)
        const given = isOn ? forComponent(expr, { scope, file: em.ctx.file }) : expr
        value = em.expr(given, scope)
      }
    }
    entries.push({ name, code: value })
  }
  const kids = children(node.children)
  if (kids.length > 0) {
    const values = kids.map((k) => rust(childValue(em, k, scope)))
    const [only = '', ...others] = values
    const code = others.length === 0 ? only : `fyrqo::Value::array(vec![${values.join(', ')}])`
    entries.push({ name: 'children', code })
  }
  flush()
  if (groups.length === 0) return 'fyrqo::Value::fields(vec![])'
  const spread = node.openingElement.attributes.some((a: Node) => a.type === 'JSXSpreadAttribute')
  if (groups.length === 1) return spread ? `fyrqo::js::props(${groups[0]})` : (groups[0] as string)
  return `fyrqo::js::merge(vec![${groups.join(', ')}])`
}

export function attrOf(node: Node, name: string): Node | null | undefined {
  for (const a of node.openingElement.attributes as Node[])
    if (a.type === 'JSXAttribute' && jsxAttrName(a) === name) {
      const v = a.value as Node | null
      if (v === null) return null
      return v.type === 'JSXExpressionContainer' ? v.expression : v
    }
  return undefined
}

/** The single render-function child of `<Await>`, `<For>`, `<Show>`. */
export function renderFn(em: PageEmitter, node: Node): Node | undefined {
  const kids = children(node.children)
  if (kids.length !== 1 || kids[0]?.node.type !== 'JSXExpressionContainer') return undefined
  const e = unwrapTs(kids[0].node.expression)
  em.shows(e)
  return isFn(e) ? e : undefined
}

/** What stands between the tags of a component: one value, or a list of them. */
function between(em: PageEmitter, node: Node, scope: Scope): Value | undefined {
  const [first, ...others] = children(node.children).map((k) => childValue(em, k, scope))
  if (!first || others.length === 0) return first
  const items = [first, ...others].map((value) => ({ spread: false, value }))
  return { op: 'list', items, at: node.start }
}

const PARTS = { attrOf, renderFn, children: between }

/** `async move` region rendered by a closure: `move |r| Box::pin(async move { Ok(...) })`. */
export function region(
  nodes: (Node | null | undefined)[],
  scope: Scope,
  body: () => string,
): string {
  const kept = captures(nodes, scope)
  return `{ ${kept.own} move |r: fyrqo::Render| -> fyrqo::BoxFuture<'static, fyrqo::Result<fyrqo::Value>> { Box::pin(async move { ${kept.lent}#[allow(unused_variables)] let r = r; Ok(${body()}) }) } }`
}

/** The same for what an `<ErrorBoundary>` shows, once for each part of its children that fails with `e`. */
export function onError(node: Node | undefined, scope: Scope, body: () => string): string {
  const kept = captures([node], scope)
  return `{ ${kept.own} move |r: fyrqo::Render, e: fyrqo::Value| -> fyrqo::BoxFuture<'static, fyrqo::Result<fyrqo::Value>> { ${kept.own} Box::pin(async move { ${kept.lent}#[allow(unused_variables)] let (r, e) = (r, e); Ok(${body()}) }) } }`
}

export function component(em: PageEmitter, node: Node, scope: Scope): Value {
  const name = jsxName(node.openingElement.name)
  const b = scope.get(name)
  if (b?.kind === 'builtin' && BUILTIN_FLOW.has(b.name))
    return em.ctx.typed ? typedFlow(em, b.name, node, scope, PARTS) : flow(em, b.name, node, scope)
  if (em.ctx.typed) return typedComponent(em, node, name, scope, PARTS)
  // `<Image>` from fyrqo/image: the same markup rules in Rust (`fyrqo::image`).
  if (b?.kind === 'builtin' && b.name === 'image.Image')
    return leaf(`fyrqo::image::render(&r, &${propsOf(em, node, scope)})`)
  if (b?.kind === 'component') {
    em.ctx.uses.add(b.path)
    em.calls = true
    return leaf(`${b.boxed ?? b.path}(r.clone(), ${propsOf(em, node, scope)}).await?`)
  }
  if (b?.kind === 'npm') em.fail(node, COMPONENTS.npm(name, b.source))
  if (b?.kind === 'closure') em.fail(node, COMPONENTS.inner(name))
  return em.fail(node, COMPONENTS.unknown(name))
}

/** `<For>`: each row as a value of a list, or written into the page one after the other. */
function rows(
  em: PageEmitter,
  node: Node,
  scope: Scope,
  fallback: (() => Value) | undefined,
): Value {
  const each = attrOf(node, 'each')
  if (!each) em.fail(node, COMPONENTS.forEach())
  const render = renderFn(em, node)
  if (!render) em.fail(node, COMPONENTS.forRender())
  const inner = scope.child()
  const arr = em.uid('__arr')
  const out = em.uid('__out')
  const i = em.uid('__i')
  const item = em.uid('__item')
  // With `key`, the browser matches rows by key and passes the item and the position as accessors
  // (RFC 0016): on the server each row renders once, so an accessor is its value, read by calling it.
  // The key itself only matters to the browser.
  const keyed = attrOf(node, 'key') !== undefined
  const param = (p: Node | undefined, value: Value, about: About = {}): Step[] => {
    if (!p || !keyed) return em.bind(p, value, inner, about)
    if (p.type !== 'Identifier') em.fail(p, COMPONENTS.forNames())
    const place = variable(ident(p.name))
    inner.set(p.name, { kind: 'accessor', variable: place.name })
    return [{ op: 'let', place, changes: false, value, at: p.start }]
  }
  const bind = taking([
    ...param(render.params[0], itemOf(item)),
    ...param(render.params[1], { op: 'position', name: i }, { known: 'number' }),
  ])
  const row = em.fnBodyValue(render, inner)
  const list = `let ${arr} = fyrqo::js::rows(${rust(em.visible(each, scope))});`
  const loop = (inside: string): string =>
    `for (${i}, ${item}) in ${arr}.items().iter().enumerate() { #[allow(unused_variables)] let ${i} = ${i}; ${bind} ${inside} }`
  const none = fallback?.()
  const write = (value: Value): string => written(value, 'fyrqo::html::esc_into')
  const all = `fyrqo::Value::array(${out})`
  const isEmpty = `if ${arr}.items().is_empty()`
  return {
    op: 'rust',
    code: `{ ${list} let mut ${out} = Vec::with_capacity(${arr}.items().len()); ${loop(`${out}.push(${rust(row)});`)} ${none ? `${isEmpty} { ${rust(none)} } else { ${all} }` : all} }`,
    writes: `${list} ${loop(write(row))}${none ? ` ${isEmpty} { ${write(none)} }` : ''}`,
  }
}

export function flow(em: PageEmitter, kind: string, node: Node, scope: Scope): Value {
  const kids = children(node.children)
  const childrenValue = (s: Scope): Value => between(em, node, s) ?? { op: 'undefined' }
  const fallbackNode = attrOf(node, 'fallback')
  em.shows(fallbackNode)
  const fallback = (s: Scope): Value =>
    fallbackNode ? em.value(fallbackNode, s) : { op: 'undefined' }
  /** As a value, and written into the page. */
  const both = (code: (give: (value: Value) => string) => string): Value => ({
    op: 'rust',
    code: code(rust),
    writes: code((value) => written(value, 'fyrqo::html::esc_into')),
  })
  switch (kind) {
    case 'Suspense': {
      const kidNodes = kids.map((k) => k.node)
      return leaf(
        `r.suspense(${region(kidNodes, scope, () => rust(childrenValue(scope)))}, ${region([fallbackNode], scope, () => rust(fallback(scope)))}).await?`,
      )
    }
    case 'Await': {
      const value = attrOf(node, 'value')
      if (!value) em.fail(node, COMPONENTS.awaitValue())
      em.waits(value)
      const render = renderFn(em, node)
      if (!render) em.fail(node, COMPONENTS.awaitRender())
      const errorFn = attrOf(node, 'error')
      em.shows(errorFn)
      const body = (s: Scope): string => {
        const inner = s.child()
        const v = em.uid('__v')
        const bind = taking(em.bind(render.params[0], { op: 'helper', name: v, last: true }, inner))
        let onErr = `Err(e) => return Err(fyrqo::other(e)),`
        if (errorFn) {
          const ef = unwrapTs(errorFn)
          if (!isFn(ef)) em.fail(errorFn, COMPONENTS.awaitError())
          const es = s.child()
          const eb = taking(
            em.bind(ef.params[0], leaf('fyrqo::answers::caught(fyrqo::other(e))'), es, {
              shape: FAILED,
              known: 'some',
            }),
          )
          onErr = `Err(e) => { ${eb} ${rust(em.fnBodyValue(ef, es))} }`
        }
        // The error of a call goes to `error`, as that of a promise in a variable does.
        const given = em.promised(value, s)
          ? deferred(em, { ...node, arguments: [value] }, s)
          : em.expr(value, s)
        return `match fyrqo::js::settle_result(${given}).await { Ok(${v}) => { ${bind} ${rust(em.fnBodyValue(render, inner))} } ${onErr} }`
      }
      if (fallbackNode === undefined) return leaf(body(scope))
      return leaf(
        `r.suspense(${region([value, render, errorFn], scope, () => body(scope))}, ${region([fallbackNode], scope, () => rust(fallback(scope)))}).await?`,
      )
    }
    case 'Show': {
      const when = attrOf(node, 'when')
      if (!when) em.fail(node, COMPONENTS.showWhen())
      const render = renderFn(em, node)
      const w = em.uid('__w')
      let bind = ''
      let then: Value
      if (render && render.params.length > 0) {
        const inner = scope.child()
        const about = { known: knownOf(when, scope) ?? 'some' } as const
        bind = taking(em.bind(render.params[0], held(w), inner, about))
        then = em.fnBodyValue(render, inner)
      } else then = childrenValue(scope)
      const test = rust(em.visible(when, scope))
      const shown = knownOf(when, scope) ? test : `fyrqo::js::read(${test})`
      const otherwise = fallback(scope)
      return both(
        (give) =>
          `{ let ${w} = ${shown}; if ${w}.truthy() { ${bind} ${give(then)} } else { ${give(otherwise)} } }`,
      )
    }
    case 'For':
      return rows(em, node, scope, fallbackNode ? () => fallback(scope) : undefined)
    case 'ErrorBoundary': {
      const f = fallbackNode ? unwrapTs(fallbackNode) : undefined
      const shown = (): string => {
        if (!f || !isFn(f)) return rust(fallback(scope))
        const es = scope.child()
        const eb = taking(em.bind(f.params[0], { op: 'helper', name: 'e', last: true }, es, THROWN))
        if (f.params[1]) es.set(f.params[1].name, { kind: 'closure', node: f })
        return `{ ${eb} ${rust(em.fnBodyValue(f, es))} }`
      }
      const kidNodes = kids.map((k) => k.node)
      return leaf(
        `r.error_boundary(${region(kidNodes, scope, () => rust(childrenValue(scope)))}, ${onError(fallbackNode ?? undefined, scope, shown)}).await?`,
      )
    }
  }
  return em.fail(node, COMPONENTS.unsupported(kind))
}
