import type {
  Expression,
  JSXAttributeItem,
  JSXChild,
  JSXElement,
  JSXFragment,
  Program,
} from 'oxc-parser'
import { parseSync } from 'oxc-parser'
import { booleanText, delegated } from '#config/text'
import { type AnyNode, isNode, jsxAttrName, jsxName, type Spanned, unwrapTs } from './ast.ts'
import { type ChildPart, isComponentName, meaningfulChildren } from './children.ts'
import type { CodeFiles } from './code-files.ts'
import { devSignals } from './dev-signals.ts'
import { SourceEdits } from './edits.ts'
import { type EnvOptions, inlineEnv, mayReadEnv } from './env.ts'
import {
  canBeFilled,
  DOM_PROPERTIES,
  decodeEntities,
  escapeAttr,
  escapeText,
  RAW_TEXT_ELEMENTS,
  SVG_ELEMENTS,
  VOID_ELEMENTS,
} from './html.ts'
import { type ExtractedMessage, type LocalizeOptions, localize } from './i18n.ts'
import { findIslands, type Islands, nameDefault } from './islands.ts'
import type { ReactiveLookup } from './reactive-imports.ts'
import {
  inlineHref,
  isRouteModule,
  type RouteFileId,
  type RouteIdIssue,
  routeIdIssues,
} from './routes.ts'
import { browserPart } from './server-exports.ts'
import { ALONE, boundAttr, meetsOthers, templateAttr, templateTexts } from './templates.ts'

export type CompileMode = 'dom' | 'ssr'

export interface CompileOptions {
  /** `dom` emits client code (templates + bindings, which also hydrate); `ssr` emits string rendering. */
  mode: CompileMode
  /** Only the live dev server instruments local signals. It keeps the lines, too. */
  live?: boolean
  /** Leave every statement on its line of the source, for a source map by lines. */
  keepLines?: boolean
  /** Stable module id used for island lookup, usually the path relative to the project root. */
  id?: string
  /** Module the dom-mode helpers are imported from. */
  domRuntime?: string
  /** Module the ssr-mode helpers are imported from. */
  ssrRuntime?: string
  /** This module is a route file: check that the route ids in its types name it. */
  routeFile?: RouteFileId
  /** `i18n` is on: extract this module's messages and compile them to lookups (RFC 0007). */
  i18n?: LocalizeOptions
  /** Inline the public environment variables this module reads (RFC 0015). */
  env?: EnvOptions
  /** Says whether an imported hook uses reactive state. Both modes need the same one. */
  reactive?: ReactiveLookup
  /** A route file in `dom` mode that no other browser module imports: its islands and what they need, nothing else. */
  islandsOnly?: boolean
  /** The app's modules of this build, for `islandsOnly`. */
  files?: CodeFiles
}

export interface CompileResult extends Omit<Islands, 'sites'> {
  code: string
  /** Local names of components that need client JavaScript. */
  islands: string[]
  /** `PageProps<'/x'>` and friends naming another route (with `routeFile`). */
  routeIdIssues?: RouteIdIssue[]
  /** With `i18n`: the module's messages. */
  messages?: ExtractedMessage[]
  /** With `env`: the reads of variables that are not public (`process.env.SECRET`), after server exports are removed. */
  serverEnv?: string[]
}

export class CompileError extends Error {
  override name = 'CompileError'
}

type JSXRoot = JSXElement | JSXFragment

/** Visits child nodes of `node` (not `node` itself). Return `false` from `fn` to skip a subtree. */
export function walk(
  node: Spanned,
  fn: (child: AnyNode, parent: Spanned) => boolean | undefined,
): void {
  for (const key in node) {
    if (key === 'parent') continue
    const value: unknown = Reflect.get(node, key)
    if (Array.isArray(value)) {
      for (const item of value) if (isNode(item) && fn(item, node) !== false) walk(item, fn)
    } else if (isNode(value) && fn(value, node) !== false) {
      walk(value, fn)
    }
  }
}

const isJsx = (n: Spanned): n is JSXRoot => n.type === 'JSXElement' || n.type === 'JSXFragment'

/** True if evaluating `expr` may read reactive state, so it must be wrapped in a function. */
function isDynamic(node: Spanned): boolean {
  const expr = unwrapTs(node)
  if (expr.type === 'ArrowFunctionExpression' || expr.type === 'FunctionExpression') return false
  if (
    expr.type === 'CallExpression' ||
    expr.type === 'MemberExpression' ||
    expr.type === 'TaggedTemplateExpression' ||
    expr.type === 'NewExpression' ||
    isJsx(expr)
  ) {
    return true
  }
  let dynamic = false
  walk(expr, (child) => {
    if (dynamic) return false
    if (child.type === 'ArrowFunctionExpression' || child.type === 'FunctionExpression')
      return false
    if (
      child.type === 'CallExpression' ||
      child.type === 'MemberExpression' ||
      child.type === 'TaggedTemplateExpression' ||
      isJsx(child)
    ) {
      dynamic = true
      return false
    }
    return undefined
  })
  return dynamic
}

function literalValue(expr: AnyNode): { value: string | number | boolean | null } | undefined {
  const e = unwrapTs(expr)
  if (e.type === 'Literal') {
    const v = e.value
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' || v === null)
      return { value: v }
  }
  if (e.type === 'TemplateLiteral' && (e.expressions as unknown[]).length === 0) {
    const quasi = (e.quasis as { value: { cooked: string | null } }[])[0]
    if (quasi?.value.cooked != null) return { value: quasi.value.cooked }
  }
  return undefined
}

/** Only generated literals pass through here. Keep the HTML script parser out of data and
 * preserve line separators as characters in the value, never new lines in the emitted source. */
function jsLiteral(value: string | readonly string[]): string {
  return JSON.stringify(value).replace(/<(?=\/?script|!--)|[\u2028\u2029]/gi, (c) =>
    c === '<' ? '\\u003c' : c === '\u2028' ? '\\u2028' : '\\u2029',
  )
}

const propKey = (name: string): string => (/^[A-Za-z_$][\w$]*$/.test(name) ? name : jsLiteral(name))

/** Wraps an expression in an arrow function; object literals need parentheses (`() => ({ a: 1 })`). */
function thunk(code: string): string {
  return /^\s*\{/.test(code) ? `() => (${code})` : `() => ${code}`
}

class Transformer {
  readonly src: string
  readonly mode: CompileMode
  readonly helpers = new Set<string>()
  /** The templates of the module and the tag of each, and the components it uses. */
  readonly hoisted = new Map<string, string>()
  readonly components = new Set<string>()
  readonly delegated = new Set<string>()
  private uid = 0

  constructor(src: string, mode: CompileMode) {
    this.src = src
    this.mode = mode
  }

  helper(name: string): string {
    this.helpers.add(name)
    return `_$${name}`
  }

  /** Source text of `node` with any JSX inside it compiled. */
  code(node: Spanned): string {
    if (isJsx(node)) return this.jsx(node)
    const inner: JSXRoot[] = []
    walk(node, (child) => {
      if (isJsx(child)) {
        inner.push(child)
        return false
      }
      return undefined
    })
    if (inner.length === 0) return this.src.slice(node.start, node.end)
    let out = ''
    let pos = node.start
    for (const j of inner) {
      out += this.src.slice(pos, j.start) + this.jsx(j)
      pos = j.end
    }
    return out + this.src.slice(pos, node.end)
  }

  jsx(node: JSXRoot): string {
    if (node.type === 'JSXFragment') return this.fragment(node.children)
    if (isComponentName(node.openingElement.name)) return this.component(node)
    return this.mode === 'dom' ? this.domElement(node) : this.ssrElement(node)
  }

  /** A fragment becomes an array (dom) or one SSR node (ssr). */
  fragment(children: JSXChild[]): string {
    const parts = meaningfulChildren(children).map((p) => this.childValue(p))
    if (this.mode === 'ssr')
      return `${this.helper('ssr')}(${jsLiteral(['', ...parts.map(() => '')])},${parts.map((p) => `${this.helper('esc')}(${p})`).join(',')})`
    return parts.length === 1 ? (parts[0] as string) : `[${parts.join(', ')}]`
  }

  /** A child as a standalone JS value: text as a string, dynamic expressions as functions. */
  childValue(part: ChildPart): string {
    if (part.kind === 'text') return jsLiteral(decodeEntities(part.text ?? ''))
    if (
      part.kind === 'expr' &&
      (part.node.type === 'JSXExpressionContainer' || part.node.type === 'JSXSpreadChild')
    ) {
      const expr = part.node.expression
      const code = this.code(expr)
      return isDynamic(expr) && !isJsx(unwrapTs(expr)) ? thunk(code) : code
    }
    return this.code(part.node)
  }

  component(node: JSXElement): string {
    const name = jsxName(node.openingElement.name)
    const props = this.componentProps(node.openingElement.attributes, node.children)
    this.components.add(name)
    return `${this.helper('c')}(${name}, ${props})`
  }

  componentProps(attributes: JSXAttributeItem[], children: JSXChild[]): string {
    const groups: string[] = []
    let current: string[] = []
    const flush = (): void => {
      if (current.length) groups.push(`{ ${current.join(', ')} }`)
      current = []
    }
    for (const attr of attributes) {
      if (attr.type === 'JSXSpreadAttribute') {
        flush()
        groups.push(this.code(attr.argument))
        continue
      }
      const name = jsxAttrName(attr)
      if (name.startsWith('client:') && this.mode === 'dom') continue
      current.push(this.propEntry(name, attr.value as AnyNode | null))
    }
    const kids = meaningfulChildren(children)
    if (kids.length > 0) {
      const values = kids.map((k) => this.childValue(k))
      const lazy = kids.some((k) => k.kind !== 'text')
      const value = values.length === 1 ? (values[0] as string) : `[${values.join(', ')}]`
      const single = kids[0]
      const isRenderFn =
        kids.length === 1 &&
        single?.node.type === 'JSXExpressionContainer' &&
        ['ArrowFunctionExpression', 'FunctionExpression'].includes(single.node.expression.type)
      current.push(
        lazy && !isRenderFn ? `get children() { return ${value} }` : `children: ${value}`,
      )
    }
    flush()
    if (groups.length === 0) return '{}'
    if (groups.length === 1) return groups[0] as string
    return `${this.helper('mergeProps')}(${groups.join(', ')})`
  }

  propEntry(name: string, value: AnyNode | null): string {
    const key = propKey(name)
    if (value === null) return `${key}: true`
    if (value.type === 'Literal') return `${key}: ${jsLiteral(decodeEntities(String(value.value)))}`
    const expr = value.type === 'JSXExpressionContainer' ? (value.expression as AnyNode) : value
    if (expr.type === 'JSXEmptyExpression') return `${key}: undefined`
    const code = this.code(expr)
    return isDynamic(expr) ? `get ${key}() { return ${code} }` : `${key}: ${code}`
  }

  // ---------------------------------------------------------------- dom mode

  domElement(node: JSXElement): string {
    const id = this.uid++
    const root = `_el$${id}`
    const refs: { path: number[]; name: string }[] = []
    const ops: string[] = []
    let refCount = 0
    /** Whether an element shows nothing, and whether one can have content that is not in the template. */
    let empty = false
    let filled = false
    const ref = (path: number[]): string => {
      if (path.length === 0) return root
      const key = path.join('.')
      const existing = refs.find((r) => r.path.join('.') === key)
      if (existing) return existing.name
      const name = `${root}_${refCount++}`
      refs.push({ path, name })
      return name
    }

    const build = (el: JSXElement, path: number[], inSvg: boolean): string => {
      const tag = jsxName(el.openingElement.name)
      if (/^(?:input|textarea|select)$/.test(tag)) this.helper('fields')
      const svg = inSvg || tag === 'svg'
      let html = `<${tag}`
      // A <select>'s value picks one of its options: it is set once they are in (a dynamic list of them included).
      const own: string[] = tag === 'select' ? [] : ops
      const attrs = el.openingElement.attributes
      const kids = meaningfulChildren(el.children)
      if (attrs.some((a) => a.type === 'JSXSpreadAttribute')) {
        const props = this.componentProps(attrs, [])
        own.push(
          `${this.helper('spread')}(${ref(path)}, ${props}${kids.length || VOID_ELEMENTS.has(tag) ? ', true' : ''})`,
        )
      } else {
        for (const attr of attrs) html += this.domAttr(attr, () => ref(path), own, tag)
      }
      const selfClosing = el.openingElement.selfClosing || el.children.length === 0
      if (VOID_ELEMENTS.has(tag)) return `${html}>`
      html += '>'
      const names = attrs.map((a) => (a.type === 'JSXSpreadAttribute' ? '...' : jsxAttrName(a)))
      if (canBeFilled(tag, kids.length ? [] : names)) filled = true
      else if (!kids.length && !svg) empty = true
      // `noscript` is for browsers that never run this.
      if (!selfClosing && tag !== 'noscript') {
        if (RAW_TEXT_ELEMENTS.has(tag) && kids.some((k) => k.kind !== 'text')) {
          const prop = tag === 'textarea' ? 'value' : 'textContent'
          const parts = kids.map((k) => this.childValue(k)).join(', ')
          const text = thunk(`${this.helper('text')}([${parts}])`)
          own.push(`${this.helper('prop')}(${ref(path)}, "${prop}", ${text})`)
          return `${html}</${tag}>`
        }
        let index = 0
        let lastText = false
        const last = kids.length - 1
        for (const [k, kid] of kids.entries()) {
          if (kid.kind === 'text') {
            // The HTML parser reads these as they are, without entities.
            html +=
              tag === 'style' || tag === 'script'
                ? decodeEntities(kid.text ?? '')
                : escapeText(kid.text ?? '').replace(/&amp;(?=[#\w]+;)/g, '&')
            if (!lastText) index++
            lastText = true
            continue
          }
          lastText = false
          if (kid.kind === 'element') {
            html += build(
              kid.node as JSXElement,
              [...path, index],
              svg && jsxName((kid.node as JSXElement).openingElement.name) !== 'foreignObject',
            )
            index++
            continue
          }
          const value = this.childValue(kid)
          html += k === last && !index ? ALONE : '<!>'
          if (k === last) {
            ops.push(`${this.helper('insert')}(${ref(path)}, ${value})`)
          } else {
            const marker = [...path, index]
            ops.push(`${this.helper('insert')}(${ref(path)}, ${value}, ${ref(marker)})`)
            index++
          }
        }
      }
      if (own !== ops) ops.push(...own)
      return `${html}</${tag}>`
    }

    const tag = jsxName(node.openingElement.name)
    const svg = SVG_ELEMENTS.has(tag)
    let html = build(node, [], svg)
    // A space at the end says that what has no place for a value in this template shows nothing.
    html = empty && !filled ? `${html.replaceAll(ALONE, '<!>')} ` : html.replaceAll(ALONE, '')
    if (svg) html = ` <svg>${html}</svg>`
    this.hoisted.set(html, tag)
    const tmpl = `_tmpl$${[...this.hoisted.keys()].indexOf(html)}`
    // `n` walks the template's child indexes; in server HTML it steps over dynamic regions.
    const decls = refs.map(
      (r) => `const ${r.name} = ${this.helper('n')}(${root}, ${r.path.join(', ')})`,
    )
    if (decls.length === 0 && ops.length === 0) return `${tmpl}()`
    // The template runs the bindings on its copy, or on the server's nodes while hydrating.
    return `${tmpl}((${root}) => { ${[...decls, ...ops].join('; ')} })`
  }

  /** Binds a DOM property. The two with rules of their own have a helper that other modules do not load. */
  property(el: string, tag: string, name: string, value: string): string {
    if (name === 'innerHTML') return `${this.helper('html')}(${el}, ${value})`
    if (name === 'value' && tag === 'select') return `${this.helper('select')}(${el}, ${value})`
    const field = name === 'selected' ? `, ${el}.closest("select") ?? ${el}` : ''
    return `${this.helper('prop')}(${el}, ${jsLiteral(name)}, ${value}${field})`
  }

  domAttr(attr: JSXAttributeItem, el: () => string, ops: string[], tag: string): string {
    if (attr.type === 'JSXSpreadAttribute') return ''
    let name = jsxAttrName(attr)
    if (name.startsWith('client:')) return ''
    if (name === 'className') name = 'class'
    if (name === 'htmlFor') name = 'for'
    const value = attr.value as AnyNode | null
    if (value === null) return booleanText(name) ? ` ${name}="true"` : ` ${name}`
    if (value.type === 'Literal' && name === 'value' && (tag === 'select' || tag === 'textarea')) {
      ops.push(this.property(el(), tag, name, jsLiteral(decodeEntities(String(value.value)))))
      return ''
    }
    if (value.type === 'Literal') return templateAttr(name, decodeEntities(String(value.value)))
    const expr = value.type === 'JSXExpressionContainer' ? (value.expression as AnyNode) : value
    if (expr.type === 'JSXEmptyExpression') return ''
    const code = this.code(expr)

    if (name === 'ref') {
      ops.push(`(${code})?.(${el()})`)
      return ''
    }
    if (/^on[A-Z:]/.test(name)) {
      const event = name.startsWith('on:') ? name.slice(3) : name.slice(2).toLowerCase()
      if (event === 'input' || event === 'change') this.helper('fields')
      if (delegated(event)) {
        this.delegated.add(event)
        ops.push(`${el()}.$$${event} = ${code}`)
      } else {
        ops.push(`${this.helper('on')}(${el()}, ${jsLiteral(event)}, ${code})`)
      }
      return ''
    }
    const lit = name === 'style' || DOM_PROPERTIES.has(name) ? undefined : literalValue(expr)
    if (lit) {
      if (typeof lit.value === 'boolean' && booleanText(name)) return ` ${name}="${lit.value}"`
      if (lit.value === false || lit.value === null) return ''
      if (lit.value === true) return ` ${name}`
      return templateAttr(name, String(lit.value))
    }
    const arg = isDynamic(expr) ? thunk(code) : code
    if (DOM_PROPERTIES.has(name)) {
      ops.push(this.property(el(), tag, name, arg))
      return ''
    }
    if (name === 'style') ops.push(`${this.helper('style')}(${el()}, ${arg})`)
    else ops.push(`${this.helper('attr')}(${el()}, ${jsLiteral(name)}, ${arg})`)
    return boundAttr(name, tag)
  }

  // ---------------------------------------------------------------- ssr mode

  /** A lazy body preserves the select's context even through nested components and optgroups. */
  ssrTag(el: JSXElement, tag: string): string {
    const attrs = el.openingElement.attributes.filter(
      (a) => a.type === 'JSXSpreadAttribute' || !/^(?:ref$|client:|on[A-Z:])/.test(jsxAttrName(a)),
    )
    const args = [jsLiteral(tag), this.componentProps(attrs, [])]
    const kids = meaningfulChildren(el.children)
    if (VOID_ELEMENTS.has(tag)) args.push('false')
    else if (kids.length) {
      const literal = tag === 'style' || tag === 'script'
      const parts = kids.map((k) => {
        if (k.kind === 'text')
          return jsLiteral(
            literal
              ? decodeEntities(k.text ?? '')
              : escapeText(k.text ?? '').replace(/&amp;(?=[#\w]+;)/g, '&'),
          )
        const code = this.childValue(k)
        if (literal) return `${this.helper('raw')}(${code})`
        if (RAW_TEXT_ELEMENTS.has(tag)) return `${this.helper('esc')}(${code}, false)`
        return `${this.helper(k.kind === 'element' ? 'esc' : 'hole')}(${code})`
      })
      args.push(thunk(parts.join(' + ')))
    }
    return `${this.helper('ssrTag')}(${args.join(', ')})`
  }

  ssrElement(node: JSXElement): string {
    const strings: string[] = ['']
    const values: string[] = []
    const push = (s: string): void => {
      strings[strings.length - 1] += s
    }
    const value = (code: string): void => {
      values.push(code)
      strings.push('')
    }

    const build = (el: JSXElement): void => {
      const tag = jsxName(el.openingElement.name)
      if (
        tag === 'option' ||
        tag === 'style' ||
        (tag === 'script' && meaningfulChildren(el.children).length > 0) ||
        el.openingElement.attributes.some(
          (a) =>
            a.type === 'JSXSpreadAttribute' ||
            ((tag === 'select' || tag === 'textarea') && jsxAttrName(a) === 'value'),
        )
      ) {
        value(this.ssrTag(el, tag))
        return
      }
      push(`<${tag}`)
      let raw: string | undefined
      for (const attr of el.openingElement.attributes) {
        if (attr.type === 'JSXSpreadAttribute') continue
        let name = jsxAttrName(attr)
        if (name === 'ref' || name.startsWith('client:') || /^on[A-Z:]/.test(name)) continue
        if (name === 'className') name = 'class'
        if (name === 'htmlFor') name = 'for'
        const v = attr.value as AnyNode | null
        if (v === null) {
          push(booleanText(name) ? ` ${name}="true"` : ` ${name}`)
          continue
        }
        if (v.type === 'Literal') {
          push(` ${name}="${escapeAttr(decodeEntities(String(v.value)))}"`)
          continue
        }
        const expr = v.type === 'JSXExpressionContainer' ? (v.expression as AnyNode) : v
        if (expr.type === 'JSXEmptyExpression') continue
        if (name === 'innerHTML' || name === 'textContent' || name === 'innerText') {
          raw =
            name === 'innerHTML'
              ? `${this.helper('raw')}(${this.code(expr)})`
              : `${this.helper('esc')}(${this.code(expr)}, false)`
          continue
        }
        const lit = name === 'style' ? undefined : literalValue(expr)
        if (lit) {
          if (typeof lit.value === 'boolean' && booleanText(name)) push(` ${name}="${lit.value}"`)
          else if (lit.value === true) push(` ${name}`)
          else if (lit.value !== false && lit.value !== null)
            push(` ${name}="${escapeAttr(String(lit.value))}"`)
          continue
        }
        value(`${this.helper('ssrAttr')}(${jsLiteral(name)}, ${this.code(expr)})`)
      }
      push('>')
      if (VOID_ELEMENTS.has(tag)) return
      if (raw !== undefined) {
        value(raw)
      } else {
        // Dynamic children are marked inside islands (`hole`), where the browser adopts them;
        // raw text elements can't hold the markers.
        const plain = RAW_TEXT_ELEMENTS.has(tag)
        for (const kid of meaningfulChildren(el.children)) {
          if (kid.kind === 'text')
            push(escapeText(kid.text ?? '').replace(/&amp;(?=[#\w]+;)/g, '&'))
          else if (kid.kind === 'element') build(kid.node as JSXElement)
          else if (plain) value(`${this.helper('esc')}(${this.childValue(kid)}, false)`)
          else value(`${this.helper('hole')}(${this.childValue(kid)})`)
        }
      }
      push(`</${tag}>`)
    }

    build(node)
    const args = [jsLiteral(strings), ...values]
    return `${this.helper('ssr')}(${args.join(', ')})`
  }
}

/** Reject structures that the HTML parser implicitly rewrites before hydration. */
function validateJsx(root: JSXRoot, filename: string, source: string): void {
  const fail = (node: Spanned, message: string): never => {
    throw new CompileError(
      `${filename}:${source.slice(0, node.start).split('\n').length}: ${message}`,
    )
  }
  const check = (el: JSXElement): void => {
    const tag = jsxName(el.openingElement.name)
    if (
      tag === 'script' &&
      el.children.some(
        (c) => c.type === 'JSXExpressionContainer' && c.expression.type !== 'JSXEmptyExpression',
      ) &&
      !el.openingElement.attributes.some(
        (a) =>
          a.type === 'JSXAttribute' &&
          jsxAttrName(a) === 'type' &&
          a.value?.type === 'Literal' &&
          /^application\/(?:ld\+)?json$/i.test(String(a.value.value)),
      )
    )
      fail(
        el,
        'Use a static JSON script type for dynamic script children. For trusted executable code use explicit innerHTML.',
      )
    for (const child of el.children) {
      if (child.type !== 'JSXElement') continue
      const name = jsxName(child.openingElement.name)
      if (tag === 'table' && name === 'tr')
        fail(child, 'Wrap <tr> in an explicit <tbody>, <thead> or <tfoot> inside <table>.')
      if (
        (tag === 'a' && name === 'a') ||
        (tag === 'button' && name === 'button') ||
        (tag === 'p' &&
          /^(?:div|p|table|section|article|h[1-6]|ul|ol|form|header|footer|nav|main)$/.test(name))
      )
        fail(child, `Invalid HTML nesting, <${name}> cannot be a child of <${tag}>.`)
    }
  }
  if (root.type === 'JSXElement') check(root)
  walk(root, (n) => {
    if (isJsx(n) && n.type === 'JSXElement') check(n)
    if (n.type === 'AwaitExpression')
      fail(n, 'Move await above the JSX and pass its result as a value.')
    if (n.type === 'ArrowFunctionExpression' || n.type === 'FunctionExpression') return false
    return undefined
  })
}

/** Compiles the JSX in a TS/TSX module. Non-JSX code is left untouched (types included). */
function parse(filename: string, source: string): Program {
  const parsed = parseSync(filename, source, { lang: filename.endsWith('.jsx') ? 'jsx' : 'tsx' })
  const fatal = parsed.errors.filter((e) => e.severity === 'Error')
  if (fatal.length > 0) {
    const first = fatal[0]
    throw new CompileError(`${filename}: ${first?.message ?? 'parse error'}`)
  }
  return parsed.program
}

/** `export const ssr = false` */
function clientOnly(program: Program): boolean {
  for (const stmt of program.body) {
    if (stmt.type !== 'ExportNamedDeclaration' || stmt.declaration?.type !== 'VariableDeclaration')
      continue
    for (const d of stmt.declaration.declarations) {
      if (d.id.type === 'Identifier' && d.id.name === 'ssr')
        return d.init?.type === 'Literal' && d.init.value === false
    }
  }
  return false
}

export function compile(input: string, filename: string, options: CompileOptions): CompileResult {
  let source = input
  let program = parse(filename, source)
  const keepLines = !!(options.live || options.keepLines)
  const idIssues = options.routeFile
    ? routeIdIssues(source, filename, program, options.routeFile)
    : []
  const issues = idIssues.length > 0 ? { routeIdIssues: idIssues } : {}
  const route = isRouteModule(filename)
  const page = route && clientOnly(program)
  if (!page) {
    const named = nameDefault(program, source)
    if (named !== source) {
      source = named
      program = parse(filename, source)
    }
  }
  if (route && options.mode === 'dom') {
    const stripped = browserPart(source, program, filename, {
      ...options,
      page,
      live: keepLines,
    })
    if (stripped !== source) {
      source = stripped
      program = parse(filename, source)
    }
  }
  const inlined = inlineHref(source, program)
  if (inlined !== source) {
    source = inlined
    program = parse(filename, source)
  }
  // After the server exports are gone: a loader may read any variable, the code that stays may not.
  let serverEnv: string[] = []
  if (options.env && mayReadEnv(source)) {
    const env = inlineEnv(source, program, options.env)
    serverEnv = env.serverOnly
    if (env.code !== source) {
      source = env.code
      program = parse(filename, source)
    }
  }
  let messages: ExtractedMessage[] | undefined
  if (options.i18n) {
    const localized = localize(source, filename, options.i18n)
    messages = localized.messages
    if (localized.code !== source) {
      source = localized.code
      program = parse(filename, source)
    }
  }
  const found = { clientPage: page, file: filename, reactive: options.reactive }
  const { sites: islands, ...calls } = findIslands(program, source, found)
  const extra = {
    ...issues,
    ...calls,
    ...(messages ? { messages } : {}),
    ...(serverEnv.length > 0 ? { serverEnv } : {}),
  }
  const t = new Transformer(source, options.mode)
  const s = new SourceEdits(source)

  const roots: JSXRoot[] = []
  walk(program, (child) => {
    if (isJsx(child)) {
      roots.push(child)
      return false
    }
    return undefined
  })

  if (roots.length === 0 && islands.length === 0) return { code: source, islands: [], ...extra }

  for (const root of roots) {
    validateJsx(root, filename, source)
    let jsx = t.jsx(root)
    if (keepLines) {
      const lines = source.slice(root.start, root.end).split('\n').length - jsx.split('\n').length
      if (lines > 0) jsx += '\n'.repeat(lines)
    }
    s.overwrite(root.start, root.end, jsx)
  }

  if (islands.length > 0 && options.mode === 'ssr') {
    const id = jsLiteral(options.id ?? filename)
    for (const island of islands) {
      if (island.kind === 'declaration') {
        s.appendRight(
          island.end,
          `${keepLines ? ' ' : '\n'}${island.name} = ${t.helper('island')}(${id}, ${jsLiteral(island.name)}, ${island.name});`,
        )
      } else {
        s.prependRight(island.initStart, `${t.helper('island')}(${id}, ${jsLiteral(island.name)}, `)
        s.appendLeft(island.initEnd, ')')
      }
    }
  }
  if (islands.length > 0 && options.mode === 'dom') {
    const domRuntime = options.domRuntime ?? '@fyrqo/dom'
    // Only an island that can read or forward children needs the slot helper.
    const entries = /children|\.\.\./.test(source)
      ? islands
          .map(
            ({ name }) =>
              `export const __fi_${name}=p=>${name}(p.children?.[0]?{...p,children:${t.helper('staticSlot')}(p.children)}:p)`,
          )
          .join('\n')
      : `export { ${islands.map((i) => `${i.name} as __fi_${i.name}`).join(', ')} }`
    const live = options.live && devSignals(program, islands, s, domRuntime)
    const mount = live || `export { hydrate as __fh, render as __fr } from ${jsLiteral(domRuntime)}`
    s.append(`\n${entries}\n${mount}\n`)
  }

  if (t.hoisted.size > 0) templateHelpers(t, program, islands.length > 0)
  const imports = importsFor(t, options)
  const prelude = keepLines ? imports.replaceAll('\n', ' ') : imports
  if (prelude) s.prepend(prelude)
  return { code: s.toString(), islands: islands.map((i) => i.name), ...extra }
}

/** What the templates of a module need. `compare`: the browser can want another part than the server rendered. */
function templateHelpers(t: Transformer, program: Program, hasIsland: boolean): void {
  t.helper('template')
  const tags = [...t.hoisted.values()]
  // The templates of a module without an island are for others.
  if (!hasIsland || new Set(tags).size < tags.length || meetsOthers(program, t.components))
    t.helper('compare')
}

/** What goes before the module: its imports and its templates. */
function importsFor(t: Transformer, options: CompileOptions): string {
  let prelude = ''
  if (t.helpers.size > 0) {
    const runtime =
      options.mode === 'dom'
        ? (options.domRuntime ?? '@fyrqo/dom')
        : (options.ssrRuntime ?? '@fyrqo/server/runtime')
    const names = [...t.helpers].sort().map((h) => `${h} as _$${h}`)
    if (t.delegated.size > 0) names.push('delegate as _$delegate')
    prelude += `import { ${names.join(', ')} } from ${jsLiteral(runtime)};\n`
  }
  for (const [i, html] of templateTexts(t.hoisted.keys()).entries())
    prelude += `const _tmpl$${i} = _$template(${jsLiteral(html)});\n`
  for (const name of ['compare', 'fields']) if (t.helpers.has(name)) prelude += `_$${name}();\n`
  if (t.delegated.size > 0) prelude += `_$delegate(${jsLiteral([...t.delegated].sort())});\n`
  return prelude
}

export type { Expression }
