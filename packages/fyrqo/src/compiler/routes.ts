/**
 * Route-aware compile steps: the id check (`PageProps<'/x'>` in a route file must name that
 * file's own route) and `href()` inlining (calls with literal arguments become strings).
 */
import { dirname, relative } from 'node:path'
import type { Program } from 'oxc-parser'
import { href } from '#router'

interface Spanned {
  type: string
  start: number
  end: number
}
type AnyNode = Spanned & Record<string, unknown>

const isNode = (v: unknown): v is AnyNode =>
  typeof v === 'object' && v !== null && typeof (v as AnyNode).type === 'string'

function visit(node: AnyNode, fn: (child: AnyNode) => boolean | undefined): void {
  for (const key in node) {
    if (key === 'parent') continue
    const value = node[key]
    if (Array.isArray(value)) {
      for (const item of value) if (isNode(item) && fn(item) !== false) visit(item, fn)
    } else if (isNode(value) && fn(value) !== false) visit(value, fn)
  }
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
  visit(program as unknown as AnyNode, (n) => {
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

/**
 * Replaces `href('/about')`, `href('/blog/[slug]', { slug: 'a' })` and other calls whose
 * arguments are all literals with the string they return, so static links cost nothing.
 */
export function inlineHref(source: string, program: Program): string {
  const locals = new Set<string>()
  for (const stmt of program.body as unknown as AnyNode[]) {
    if (stmt.type !== 'ImportDeclaration' || stmt.importKind === 'type') continue
    if (!HREF_SOURCES.has((stmt.source as AnyNode).value as string)) continue
    for (const sp of stmt.specifiers as AnyNode[]) {
      const imported = sp.imported as AnyNode | undefined
      if (sp.type === 'ImportSpecifier' && sp.importKind !== 'type' && imported?.name === 'href')
        locals.add((sp.local as AnyNode).name as string)
    }
  }
  if (locals.size === 0) return source
  const edits: { start: number; end: number; text: string }[] = []
  visit(program as unknown as AnyNode, (n) => {
    if (n.type !== 'CallExpression') return undefined
    const callee = n.callee as AnyNode
    if (callee.type !== 'Identifier' || !locals.has(callee.name as string)) return undefined
    const args = (n.arguments as AnyNode[]).map(staticValue)
    if (args.length === 0 || args.some((a) => !a)) return undefined
    const [route, params, options] = args.map((a) => a?.value)
    if (typeof route !== 'string') return undefined
    try {
      const call = href as (r: string, p?: unknown, o?: unknown) => string
      edits.push({ start: n.start, end: n.end, text: JSON.stringify(call(route, params, options)) })
    } catch {
      // A missing param: leave the call, which throws the same error at run time.
    }
    return false
  })
  let out = source
  for (const e of edits.sort((a, b) => b.start - a.start))
    out = out.slice(0, e.start) + e.text + out.slice(e.end)
  return out
}
