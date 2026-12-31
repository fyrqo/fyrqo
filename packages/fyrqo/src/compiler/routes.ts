/**
 * Route-aware compile steps: the id check (`PageProps<'/x'>` in a route file must name that
 * file's own route) and `href()` inlining (calls with literal arguments become strings).
 */
import { dirname, relative } from 'node:path'
import { type Program, parseSync } from 'oxc-parser'
import type { TrailingSlash } from '#config/paths'
import { href } from '#router'
import { type AnyNode, anyNode, asNode, asNodes, isNode } from './ast.ts'
import { jsLiteral } from './edits.ts'

/** Visits the nodes below `node`. Return `false` from `fn` to skip a subtree. */
export function visit(node: AnyNode, fn: (child: AnyNode) => boolean | undefined): void {
  for (const key in node) {
    if (key === 'parent') continue
    const value = node[key]
    if (Array.isArray(value)) {
      for (const item of value) if (isNode(item) && fn(item) !== false) visit(item, fn)
    } else if (isNode(value) && fn(value) !== false) visit(value, fn)
  }
}

/** `+page.tsx`, `+layout.tsx`, `+error.tsx`...: route modules, which may hold server code. */
export const isRouteModule = (file: string): boolean => /(^|[\\/])\+[\w-]+\.[jt]sx$/.test(file)

/** `export const ssr = false`: a page that only the browser renders. */
export function clientOnly(program: Program): boolean {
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

/** A route file and the id its types must name. */
export interface RouteFileId {
  kind: 'page' | 'layout' | 'server'
  /** Pages and endpoints: the URL pattern. Layouts: the folder with route groups kept. */
  id: string
}

/** `+page.tsx` → `{ kind: 'page', id: '/blog/[slug]' }`; anything else under `routesDir` → undefined. */
export function routeFileId(routesDir: string, file: string): RouteFileId | undefined {
  const rel = relative(routesDir, file).split('\\').join('/')
  if (rel.startsWith('..')) return undefined
  const m = /(?:^|\/)\+(page|layout|server)\.[jt]sx?$/.exec(rel)
  if (!m) return undefined
  const dir = dirname(rel) === '.' ? '' : dirname(rel)
  const parts = dir ? dir.split('/') : []
  const kind = m[1] as RouteFileId['kind']
  const shown = kind === 'layout' ? parts : parts.filter((p) => !/^\(.*\)$/.test(p))
  return { kind, id: `/${shown.join('/')}` }
}

/** The props/context types an id may appear in, per kind of route file. */
const CHECKED: Record<RouteFileId['kind'], string[]> = {
  page: ['PageProps', 'RequestContext', 'EndpointHandler'],
  layout: ['LayoutProps', 'RequestContext'],
  server: ['RequestContext', 'EndpointHandler'],
}

export interface RouteIdIssue {
  message: string
  line: number
  column: number
  /** `file:line:column`, the line and a caret. */
  frame: string
}

/** `PageProps<'/other'>` and friends naming another route than the file's own. */
export function routeIdIssues(
  source: string,
  filename: string,
  program: Program,
  file: RouteFileId,
): RouteIdIssue[] {
  const issues: RouteIdIssue[] = []
  const names = CHECKED[file.kind]
  visit(anyNode(program), (n) => {
    if (n.type !== 'TSTypeReference') return undefined
    const name = (n.typeName as AnyNode | undefined)?.name
    if (typeof name !== 'string' || !names.includes(name)) return undefined
    const args = (n.typeArguments ?? n.typeParameters) as { params?: AnyNode[] } | undefined
    const first = args?.params?.[0]
    const lit = first?.type === 'TSLiteralType' ? (first.literal as AnyNode) : undefined
    const value = lit?.value
    if (typeof value !== 'string' || !value.startsWith('/') || value === file.id) return undefined
    const before = source.slice(0, (lit as AnyNode).start)
    const line = before.split('\n').length
    const column = (lit as AnyNode).start - before.lastIndexOf('\n')
    const text = source.split('\n')[line - 1] ?? ''
    const message = `${name}<'${value}'> in a ${file.kind} file of ${file.kind === 'layout' ? 'layout' : 'route'} '${file.id}': use ${name}<'${file.id}'>`
    issues.push({
      message,
      line,
      column,
      frame: `${filename}:${line}:${column}\n  ${line} | ${text}\n  ${' '.repeat(String(line).length)} | ${' '.repeat(column - 1)}^`,
    })
    return undefined
  })
  return issues
}

/** Modules `href` is imported from. */
const HREF_SOURCES = new Set(['fyrqo', 'fyrqo/navigation', 'fyrqo/router', '@fyrqo/router'])

/** A literal (string, number, boolean, object or array of them), or `undefined` if not static. */
function staticValue(n: AnyNode): { value: unknown } | undefined {
  const e =
    n.type === 'TSAsExpression' || n.type === 'TSSatisfiesExpression'
      ? (n.expression as AnyNode)
      : n
  if (
    e.type === 'Literal' &&
    (typeof e.value === 'string' || typeof e.value === 'number' || typeof e.value === 'boolean')
  )
    return { value: e.value }
  if (e.type === 'TemplateLiteral' && (e.expressions as unknown[]).length === 0)
    return {
      value: ((e.quasis as AnyNode[])[0]?.value as { cooked?: string } | undefined)?.cooked ?? '',
    }
  if (e.type === 'ArrayExpression') {
    const out: unknown[] = []
    for (const el of e.elements as (AnyNode | null)[]) {
      const v = el ? staticValue(el) : undefined
      if (!v) return undefined
      out.push(v.value)
    }
    return { value: out }
  }
  if (e.type === 'ObjectExpression') {
    const out: Record<string, unknown> = {}
    for (const p of e.properties as AnyNode[]) {
      if (p.type !== 'Property' || p.computed || p.kind !== 'init' || p.method) return undefined
      const k = p.key as AnyNode
      const key = k.type === 'Identifier' ? k.name : k.type === 'Literal' ? k.value : undefined
      if (typeof key !== 'string') return undefined
      const v = staticValue(p.value as AnyNode)
      if (!v) return undefined
      out[key] = v.value
    }
    return { value: out }
  }
  return undefined
}

/** The string an `href(...)` call with literal arguments returns, or `undefined` to leave it. */
function inlined(n: AnyNode): string | undefined {
  const args = asNodes(n.arguments).map(staticValue)
  if (args.length === 0 || args.some((a) => !a)) return undefined
  const [route, params, options, slashes] = args.map((a) => a?.value)
  if (typeof route !== 'string') return undefined
  try {
    const call = href as (r: string, p?: unknown, o?: unknown, s?: unknown) => string
    return jsLiteral(call(route, params, options, slashes))
  } catch {
    // A missing param: leave the call, which throws the same error at run time.
    return undefined
  }
}

/** The name of an `Identifier` node. */
export const nameOf = (v: unknown): string | undefined => {
  const n = asNode(v)
  return n?.type === 'Identifier' && typeof n.name === 'string' ? n.name : undefined
}

/** The names a binding pattern declares: `a`, `{ a, b: [c] }`, `...rest`, `a = 1`. */
export function patternNames(v: unknown, out: string[]): string[] {
  const p = asNode(v)
  if (!p) return out
  const name = nameOf(p)
  if (name) out.push(name)
  else if (p.type === 'ObjectPattern')
    for (const prop of asNodes(p.properties))
      patternNames(prop.type === 'RestElement' ? prop.argument : prop.value, out)
  else if (p.type === 'ArrayPattern') for (const el of asNodes(p.elements)) patternNames(el, out)
  else if (p.type === 'RestElement') patternNames(p.argument, out)
  else if (p.type === 'AssignmentPattern') patternNames(p.left, out)
  else if (p.type === 'TSParameterProperty') patternNames(p.parameter, out)
  return out
}

/** `let`/`const`/`class`/`function` declarations made directly in a statement list. */
function lexicalNames(body: AnyNode[], out: string[]): void {
  for (const stmt of body) {
    if (stmt.type === 'VariableDeclaration' && stmt.kind !== 'var')
      for (const d of asNodes(stmt.declarations)) patternNames(d.id, out)
    else if (stmt.type === 'FunctionDeclaration' || stmt.type === 'ClassDeclaration') {
      const name = nameOf(stmt.id)
      if (name) out.push(name)
    }
  }
}

export const FUNCTIONS: ReadonlySet<string> = new Set([
  'FunctionDeclaration',
  'FunctionExpression',
  'ArrowFunctionExpression',
])

/** `var` declarations anywhere in a function body, outside nested functions (they hoist). */
export function varNames(node: AnyNode, out: string[]): string[] {
  visit(node, (child) => {
    if (FUNCTIONS.has(child.type)) return false
    if (child.type === 'VariableDeclaration' && child.kind === 'var')
      for (const d of asNodes(child.declarations)) patternNames(d.id, out)
    return undefined
  })
  return out
}

/** The names a node binds for its own subtree: a function's, block's, loop's or catch's scope. */
export function scopeNames(node: AnyNode): string[] {
  const out: string[] = []
  if (FUNCTIONS.has(node.type)) {
    // A function expression's own name is visible inside it only.
    const own = node.type === 'FunctionExpression' ? nameOf(node.id) : undefined
    if (own) out.push(own)
    // Not the `var`s of its body: a default value (`(max = LIMIT) => { var LIMIT }`) means the name outside.
    for (const p of asNodes(node.params)) patternNames(p, out)
  } else if (node.type === 'BlockStatement' || node.type === 'StaticBlock') {
    lexicalNames(asNodes(node.body), out)
    varNames(node, out)
  } else if (node.type === 'SwitchStatement')
    for (const c of asNodes(node.cases)) lexicalNames(asNodes(c.consequent), out)
  else if (node.type === 'CatchClause') patternNames(node.param, out)
  else if (node.type === 'ForStatement') lexicalNames(asNodes([node.init]), out)
  else if (node.type === 'ForInStatement' || node.type === 'ForOfStatement')
    lexicalNames(asNodes([node.left]), out)
  else if (node.type === 'ClassExpression') {
    const own = nameOf(node.id)
    if (own) out.push(own)
  }
  return out
}

/** The calls of the framework's `href` in a module, however the import is named. */
function hrefCalls(program: Program): AnyNode[] {
  const locals = new Set<string>()
  for (const stmt of asNodes(program.body)) {
    if (stmt.type !== 'ImportDeclaration' || stmt.importKind === 'type') continue
    if (!HREF_SOURCES.has((stmt.source as AnyNode).value as string)) continue
    for (const sp of stmt.specifiers as AnyNode[]) {
      const imported = sp.imported as AnyNode | undefined
      if (sp.type === 'ImportSpecifier' && sp.importKind !== 'type' && imported?.name === 'href')
        locals.add((sp.local as AnyNode).name as string)
    }
  }
  if (locals.size === 0) return []
  const calls: AnyNode[] = []
  // Walks with the import names a nested binding shadows (a parameter, a local, a catch binding):
  // a call through one of those is someone else's function, never the framework's `href`.
  const walk = (node: AnyNode, shadowed: ReadonlySet<string>): void => {
    const declared = scopeNames(node).filter((name) => locals.has(name) && !shadowed.has(name))
    const inner = declared.length ? new Set([...shadowed, ...declared]) : shadowed
    const callee = node.type === 'CallExpression' ? nameOf(node.callee) : undefined
    if (callee && locals.has(callee) && !inner.has(callee)) calls.push(node)
    visit(node, (child) => {
      walk(child, inner)
      return false
    })
  }
  walk(anyNode(program), new Set())
  return calls
}

/**
 * Replaces `href('/about')`, `href('/blog/[slug]', { slug: 'a' })` and other calls whose
 * arguments are all literals with the string they return, so static links cost nothing.
 */
export function inlineHref(source: string, program: Program): string {
  let out = source
  for (const call of hrefCalls(program).sort((a, b) => b.start - a.start)) {
    const text = inlined(call)
    if (text !== undefined) out = out.slice(0, call.start) + text + out.slice(call.end)
  }
  return out
}

/**
 * The module with the app's `trailingSlash: 'always'` in its `href()` calls, as their last argument. Done to the source,
 * so that the browser and every server write the same link. Other apps' modules stay as they are.
 */
export function slashedLinks(file: string, source: string, slashes?: TrailingSlash): string {
  if (slashes !== 'always' || !source.includes('href')) return source
  const { program } = parseSync(file, source, { lang: /\.[jt]sx$/.test(file) ? 'tsx' : 'ts' })
  let out = source
  for (const call of hrefCalls(program).sort((a, b) => b.end - a.end)) {
    const args = asNodes(call.arguments)
    const last = args.at(-1)
    if (!last || args.length > 3 || args.some(({ type }) => type === 'SpreadElement')) continue
    const rest = Array(3 - args.length)
      .fill(', {}')
      .join('')
    out = `${out.slice(0, last.end)}${rest}, 'always'${out.slice(last.end)}`
  }
  return out
}
