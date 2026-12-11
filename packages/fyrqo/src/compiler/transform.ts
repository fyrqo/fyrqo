import type {
  Expression,
  JSXAttribute,
  JSXAttributeItem,
  JSXChild,
  JSXElement,
  JSXElementName,
  JSXFragment,
  JSXSpreadAttribute,
  Program,
} from 'oxc-parser'
import { parseSync } from 'oxc-parser'
import { SourceEdits } from './edits.ts'
import { type EnvOptions, inlineEnv, mayReadEnv } from './env.ts'
import {
  cleanJsxText,
  DELEGATED_EVENTS,
  DOM_PROPERTIES,
  decodeEntities,
  escapeAttr,
  escapeText,
  RAW_TEXT_ELEMENTS,
  SVG_ELEMENTS,
  VOID_ELEMENTS,
} from './html.ts'
import { type ExtractedMessage, type LocalizeOptions, localize } from './i18n.ts'
import { findIslands } from './islands.ts'
import { inlineHref, type RouteFileId, type RouteIdIssue, routeIdIssues } from './routes.ts'
import { stripServerExports } from './server-exports.ts'

export type CompileMode = 'dom' | 'ssr'

export interface CompileOptions {
  /** `dom` emits client code (templates + bindings, which also hydrate); `ssr` emits string rendering. */
  mode: CompileMode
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
}

export interface CompileResult {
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

interface Spanned {
  type: string
  start: number
  end: number
}

type AnyNode = Spanned & Record<string, unknown>
type JSXRoot = JSXElement | JSXFragment

const isNode = (v: unknown): v is AnyNode =>
  typeof v === 'object' && v !== null && typeof (v as AnyNode).type === 'string'

/** Visits child nodes of `node` (not `node` itself). Return `false` from `fn` to skip a subtree. */
export function walk(
  node: AnyNode,
  fn: (child: AnyNode, parent: AnyNode) => boolean | undefined,
): void {
  for (const key in node) {
    if (key === 'parent') continue
    const value = node[key]
    if (Array.isArray(value)) {
      for (const item of value) if (isNode(item) && fn(item, node) !== false) walk(item, fn)
    } else if (isNode(value) && fn(value, node) !== false) {
      walk(value, fn)
    }
  }
}

const isJsx = (n: AnyNode): boolean => n.type === 'JSXElement' || n.type === 'JSXFragment'

/** True if evaluating `expr` may read reactive state, so it must be wrapped in a function. */
function isDynamic(node: AnyNode): boolean {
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

function unwrapTs(expr: AnyNode): AnyNode {
  let e = expr
  while (
    e.type === 'TSAsExpression' ||
    e.type === 'TSSatisfiesExpression' ||
    e.type === 'TSNonNullExpression' ||
    e.type === 'ParenthesizedExpression'
  ) {
    e = e.expression as AnyNode
  }
  return e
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

function tagName(name: JSXElementName): string {
  switch (name.type) {
    case 'JSXIdentifier':
      return name.name
    case 'JSXNamespacedName':
      return `${name.namespace.name}:${name.name.name}`
    case 'JSXMemberExpression':
      return `${tagName(name.object as JSXElementName)}.${name.property.name}`
    default:
      return 'this'
  }
}

function isComponentName(name: JSXElementName): boolean {
  if (name.type === 'JSXMemberExpression') return true
  if (name.type !== 'JSXIdentifier') return false
  const first = name.name[0] ?? ''
  return first !== first.toLowerCase() || name.name.includes('.')
}

function attrName(attr: JSXAttribute): string {
  return attr.name.type === 'JSXNamespacedName'
    ? `${attr.name.namespace.name}:${attr.name.name.name}`
    : attr.name.name
}

const propKey = (name: string): string =>
  /^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name)

interface ChildPart {
  kind: 'text' | 'element' | 'expr' | 'component'
  node: JSXChild
  text?: string
}

/** Removes comments and empty whitespace children, decoding the remaining text. */
function meaningfulChildren(children: JSXChild[]): ChildPart[] {
  const out: ChildPart[] = []
  for (const child of children) {
    if (child.type === 'JSXText') {
      const text = cleanJsxText(child.raw ?? child.value)
      if (text) out.push({ kind: 'text', node: child, text })
    } else if (child.type === 'JSXExpressionContainer') {
      if (child.expression.type !== 'JSXEmptyExpression') out.push({ kind: 'expr', node: child })
    } else if (child.type === 'JSXElement') {
      out.push({
        kind: isComponentName(child.openingElement.name) ? 'component' : 'element',
        node: child,
      })
    } else if (child.type === 'JSXFragment') {
      out.push({ kind: 'expr', node: child })
    } else {
      out.push({ kind: 'expr', node: child })
    }
  }
  return out
}

/** Wraps an expression in an arrow function; object literals need parentheses (`() => ({ a: 1 })`). */
function thunk(code: string): string {
  return /^\s*\{/.test(code) ? `() => (${code})` : `() => ${code}`
}

class Transformer {
  readonly src: string
  readonly mode: CompileMode
  readonly helpers = new Set<string>()
  readonly hoisted: string[] = []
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
  code(node: AnyNode): string {
    if (isJsx(node)) return this.jsx(node as unknown as JSXRoot)
    const inner: AnyNode[] = []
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
      out += this.src.slice(pos, j.start) + this.jsx(j as unknown as JSXRoot)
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
      return `${this.helper('ssr')}([${['', ...parts.map(() => '')].map((s) => JSON.stringify(s)).join(',')}],${parts.map((p) => `${this.helper('esc')}(${p})`).join(',')})`
    return parts.length === 1 ? (parts[0] as string) : `[${parts.join(', ')}]`
  }

  /** A child as a standalone JS value: text as a string, dynamic expressions as functions. */
  childValue(part: ChildPart): string {
    if (part.kind === 'text') return JSON.stringify(decodeEntities(part.text ?? ''))
    if (part.kind === 'expr' && part.node.type === 'JSXExpressionContainer') {
      const expr = part.node.expression as unknown as AnyNode
      const code = this.code(expr)
      return isDynamic(expr) && !isJsx(unwrapTs(expr)) ? thunk(code) : code
    }
    return this.code(part.node as unknown as AnyNode)
  }

  component(node: JSXElement): string {
    const name = tagName(node.openingElement.name)
    const props = this.componentProps(node.openingElement.attributes, node.children)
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
        groups.push(this.code(attr.argument as unknown as AnyNode))
        continue
      }
      const name = attrName(attr)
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
    if (value.type === 'Literal')
      return `${key}: ${JSON.stringify(decodeEntities(String(value.value)))}`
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
      const tag = tagName(el.openingElement.name)
      const svg = inSvg || tag === 'svg'
      let html = `<${tag}`
      // A <select>'s value picks one of its options: it is set once they are in (a dynamic list of them included).
      const own: string[] = tag === 'select' ? [] : ops
      for (const attr of el.openingElement.attributes)
        html += this.domAttr(attr, () => ref(path), own)
      const selfClosing = el.openingElement.selfClosing || el.children.length === 0
      if (VOID_ELEMENTS.has(tag)) return `${html}>`
      html += '>'
      if (!selfClosing) {
        const kids = meaningfulChildren(el.children)
        let index = 0
        let lastText = false
        const last = kids.length - 1
        for (const [k, kid] of kids.entries()) {
          if (kid.kind === 'text') {
            html += escapeText(kid.text ?? '').replace(/&amp;(?=[#\w]+;)/g, '&')
            if (!lastText) index++
            lastText = true
            continue
          }
          lastText = false
          if (kid.kind === 'element') {
            html += build(
              kid.node as JSXElement,
              [...path, index],
              svg && tagName((kid.node as JSXElement).openingElement.name) !== 'foreignObject',
            )
            index++
            continue
          }
          const value = this.childValue(kid)
          if (k === last) {
            ops.push(`${this.helper('insert')}(${ref(path)}, ${value})`)
          } else {
            html += '<!>'
            const marker = [...path, index]
            ops.push(`${this.helper('insert')}(${ref(path)}, ${value}, ${ref(marker)})`)
            index++
          }
        }
      }
      if (own !== ops) ops.push(...own)
      return `${html}</${tag}>`
    }

    const tag = tagName(node.openingElement.name)
    const html = build(node, [], false)
    const tmpl = `_tmpl$${this.hoisted.length}`
    const svgRoot = SVG_ELEMENTS.has(tag)
    this.hoisted.push(
      `const ${tmpl} = ${this.helper('template')}(${JSON.stringify(html)}${svgRoot ? ', true' : ''})`,
    )
    // `n` walks the template's child indexes; in server HTML it steps over dynamic regions.
    const decls = refs.map(
      (r) => `const ${r.name} = ${this.helper('n')}(${root}, ${r.path.join(', ')})`,
    )
    if (decls.length === 0 && ops.length === 0) return `${tmpl}()`
    // The template runs the bindings on its copy, or on the server's nodes while hydrating.
    return `${tmpl}((${root}) => { ${[...decls, ...ops].join('; ')} })`
  }

  domAttr(attr: JSXAttributeItem, el: () => string, ops: string[]): string {
    if (attr.type === 'JSXSpreadAttribute') {
      ops.push(
        `${this.helper('spread')}(${el()}, ${this.code((attr as JSXSpreadAttribute).argument as unknown as AnyNode)})`,
      )
      return ''
    }
    let name = attrName(attr)
    if (name.startsWith('client:')) return ''
    if (name === 'className') name = 'class'
    if (name === 'htmlFor') name = 'for'
    const value = attr.value as AnyNode | null
    if (value === null) return ` ${name}`
    if (value.type === 'Literal')
      return ` ${name}="${escapeAttr(decodeEntities(String(value.value)))}"`
    const expr = value.type === 'JSXExpressionContainer' ? (value.expression as AnyNode) : value
    if (expr.type === 'JSXEmptyExpression') return ''
    const code = this.code(expr)

    if (name === 'ref') {
      ops.push(`(${code})(${el()})`)
      return ''
    }
    if (/^on[A-Z]/.test(name)) {
      const event = name.slice(2).toLowerCase()
      if (DELEGATED_EVENTS.has(event)) {
        this.delegated.add(event)
        ops.push(`${el()}.$$${event} = ${code}`)
      } else {
        ops.push(`${this.helper('on')}(${el()}, ${JSON.stringify(event)}, ${code})`)
      }
      return ''
    }
    const lit = name === 'style' || DOM_PROPERTIES.has(name) ? undefined : literalValue(expr)
    if (lit) {
      if (lit.value === false || lit.value === null) return ''
      if (lit.value === true) return ` ${name}`
      return ` ${name}="${escapeAttr(String(lit.value))}"`
    }
    const arg = isDynamic(expr) ? thunk(code) : code
    if (name === 'style') ops.push(`${this.helper('style')}(${el()}, ${arg})`)
    else if (DOM_PROPERTIES.has(name))
      ops.push(`${this.helper('prop')}(${el()}, ${JSON.stringify(name)}, ${arg})`)
    else ops.push(`${this.helper('attr')}(${el()}, ${JSON.stringify(name)}, ${arg})`)
    return ''
  }

  // ---------------------------------------------------------------- ssr mode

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
      const tag = tagName(el.openingElement.name)
      push(`<${tag}`)
      let raw: string | undefined
      for (const attr of el.openingElement.attributes) {
        if (attr.type === 'JSXSpreadAttribute') {
          value(`${this.helper('ssrSpread')}(${this.code(attr.argument as unknown as AnyNode)})`)
          continue
        }
        let name = attrName(attr)
        if (name === 'ref' || name.startsWith('client:') || /^on[A-Z]/.test(name)) continue
        if (name === 'className') name = 'class'
        if (name === 'htmlFor') name = 'for'
        const v = attr.value as AnyNode | null
        if (v === null) {
          push(` ${name}`)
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
              : `${this.helper('esc')}(${this.code(expr)})`
          continue
        }
        const lit = name === 'style' ? undefined : literalValue(expr)
        if (lit) {
          if (lit.value === true) push(` ${name}`)
          else if (lit.value !== false && lit.value !== null)
            push(` ${name}="${escapeAttr(String(lit.value))}"`)
          continue
        }
        value(`${this.helper('ssrAttr')}(${JSON.stringify(name)}, ${this.code(expr)})`)
      }
      push('>')
      if (VOID_ELEMENTS.has(tag)) return
      if (raw !== undefined) {
        value(raw)
      } else {
        // Dynamic children are marked inside islands (`hole`), where the browser adopts them;
        // raw text elements can't hold the markers.
        const hole = RAW_TEXT_ELEMENTS.has(tag) ? 'esc' : 'hole'
        for (const kid of meaningfulChildren(el.children)) {
          if (kid.kind === 'text')
            push(escapeText(kid.text ?? '').replace(/&amp;(?=[#\w]+;)/g, '&'))
          else if (kid.kind === 'element') build(kid.node as JSXElement)
          else value(`${this.helper(hole)}(${this.childValue(kid)})`)
        }
      }
      push(`</${tag}>`)
    }

    build(node)
    if (values.length === 0) return `${this.helper('ssr')}([${JSON.stringify(strings[0])}])`
    return `${this.helper('ssr')}([${strings.map((s) => JSON.stringify(s)).join(',')}], ${values.join(', ')})`
  }
}

/** Compiles the JSX in a TS/TSX module. Non-JSX code is left untouched (types included). */
function parse(filename: string, source: string): Program & AnyNode {
  const parsed = parseSync(filename, source, { lang: filename.endsWith('.jsx') ? 'jsx' : 'tsx' })
  const fatal = parsed.errors.filter((e) => e.severity === 'Error')
  if (fatal.length > 0) {
    const first = fatal[0]
    throw new CompileError(`${filename}: ${first?.message ?? 'parse error'}`)
  }
  return parsed.program as Program & AnyNode
}

/** `+page.tsx`, `+layout.tsx`, `+error.tsx`...: route modules, which may hold server code. */
const isRouteModule = (filename: string): boolean => /(^|[\\/])\+[\w-]+\.[jt]sx$/.test(filename)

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
  const idIssues = options.routeFile
    ? routeIdIssues(source, filename, program, options.routeFile)
    : []
  const issues = idIssues.length > 0 ? { routeIdIssues: idIssues } : {}
  const route = isRouteModule(filename)
  const page = route && clientOnly(program)
  if (route && options.mode === 'dom') {
    // Loaders, actions and whatever only they import never reach the browser.
    const stripped = stripServerExports(source, program)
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
  const extra = {
    ...issues,
    ...(messages ? { messages } : {}),
    ...(serverEnv.length > 0 ? { serverEnv } : {}),
  }
  const t = new Transformer(source, options.mode)
  const s = new SourceEdits(source)

  const roots: AnyNode[] = []
  walk(program, (child) => {
    if (isJsx(child)) {
      roots.push(child)
      return false
    }
    return undefined
  })

  const islands = findIslands(program, source, page)
  if (roots.length === 0 && islands.length === 0) return { code: source, islands: [], ...extra }

  for (const root of roots) s.overwrite(root.start, root.end, t.jsx(root as unknown as JSXRoot))

  if (islands.length > 0 && options.mode === 'ssr') {
    const id = JSON.stringify(options.id ?? filename)
    for (const island of islands) {
      if (island.kind === 'declaration') {
        s.appendRight(
          island.end,
          `\n${island.name} = ${t.helper('island')}(${id}, ${JSON.stringify(island.name)}, ${island.name});`,
        )
      } else {
        s.prependRight(
          island.initStart,
          `${t.helper('island')}(${id}, ${JSON.stringify(island.name)}, `,
        )
        s.appendLeft(island.initEnd, ')')
      }
    }
  }
  if (islands.length > 0 && options.mode === 'dom') {
    const domRuntime = options.domRuntime ?? '@fyrqo/dom'
    s.append(
      `\nexport { ${islands.map((i) => `${i.name} as __fi_${i.name}`).join(', ')} }\nexport { hydrate as __fh, render as __fr } from ${JSON.stringify(domRuntime)}\n`,
    )
  }

  let prelude = ''
  if (t.helpers.size > 0) {
    const runtime =
      options.mode === 'dom'
        ? (options.domRuntime ?? '@fyrqo/dom')
        : (options.ssrRuntime ?? '@fyrqo/server/runtime')
    const names = [...t.helpers].sort().map((h) => `${h} as _$${h}`)
    if (t.delegated.size > 0) names.push('delegate as _$delegate')
    prelude += `import { ${names.join(', ')} } from ${JSON.stringify(runtime)};\n`
  }
  if (t.hoisted.length > 0) prelude += `${t.hoisted.join(';\n')};\n`
  if (t.delegated.size > 0) prelude += `_$delegate(${JSON.stringify([...t.delegated].sort())});\n`
  if (prelude) s.prepend(prelude)

  return { code: s.toString(), islands: islands.map((i) => i.name), ...extra }
}

export type { Expression }
