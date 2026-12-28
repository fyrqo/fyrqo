/**
 * An excerpt of the guide as a module: the part of `scripts/guide-samples.ts` that wraps a few lines so they parse, and
 * writes the imports an editor would add. A sample that shows an import is left as it is, so what it forgot is an
 * error.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { parseSync } from 'oxc-parser'
import { entryPoints, exportsOf } from './api-docs.ts'
import type { Piece } from './guide-samples.ts'

/** Where a name comes from: a path in the app or an entry point of `fyrqo`, and whether it is a type. */
interface Source {
  from: string
  type: boolean
}

/** The names an excerpt can use besides `fyrqo`'s. `page`: those the page's samples declared so far. */
export interface Names {
  page: Map<string, Source>
  reader: Map<string, Source>
}

interface Node {
  type: string
  [key: string]: unknown
}

const isNode = (v: unknown): v is Node =>
  typeof v === 'object' && v !== null && 'type' in v && typeof v.type === 'string'
const nodes = (v: unknown): Node[] => (Array.isArray(v) ? v.filter(isNode) : [])
const nameOf = (v: unknown): string =>
  isNode(v) && v.type === 'Identifier' && typeof v.name === 'string' ? v.name : ''

const parse = (path: string, code: string) => parseSync(path, code, { sourceType: 'module' })

/** The names a pattern declares: `a`, `{ a, b: [c] }`, `...rest`, `a = 1`. */
function patternNames(v: unknown): string[] {
  if (!isNode(v)) return []
  const parts = [v.left, v.argument, ...nodes(v.elements)]
  for (const p of nodes(v.properties)) parts.push(p.type === 'RestElement' ? p : p.value)
  return nameOf(v) ? [nameOf(v)] : parts.flatMap(patternNames)
}

/** The keys that hold a name of something else: `b` of `a.b`, `{ b: 1 }`, `import { b as c }`, `A.B`. */
function isOtherName(node: Node, key: string): boolean {
  if (key === 'property') return node.type === 'MemberExpression' && node.computed !== true
  if (key === 'key') return node.computed !== true
  if (key === 'right') return node.type === 'TSQualifiedName'
  return key === 'imported' || key === 'exported' || key === 'label'
}

/** What a statement declares, a type with `type` before it. */
function declarationsOf(statement: Node): string[] {
  if (statement.type === 'ImportDeclaration')
    return nodes(statement.specifiers).map((s) => nameOf(s.local))
  if (statement.type === 'VariableDeclaration')
    return nodes(statement.declarations).flatMap((d) => patternNames(d.id))
  const name = /^(?:Function|Class|TS\w+)Declaration$/.test(statement.type)
    ? nameOf(statement.id)
    : ''
  if (!name) return []
  return [/^TS(?:Interface|TypeAlias)/.test(statement.type) ? `type ${name}` : name]
}

/** The names that hold inside a node: its parameters and own name, and what its statements declare. */
function namesIn(node: Node): string[] {
  const statements = [node.body, node.init, node.left, node.consequent].flatMap((v) =>
    isNode(v) ? [v] : nodes(v),
  )
  const generics = isNode(node.typeParameters) ? nodes(node.typeParameters.params) : []
  return [
    ...(/^(?:Function|Class)Expression$/.test(node.type) ? [nameOf(node.id)] : []),
    ...[node.param, ...nodes(node.params)].flatMap(patternNames),
    ...generics.map((g) => nameOf(g.name)),
    ...statements.flatMap((s) => declarationsOf(isNode(s.declaration) ? s.declaration : s)),
  ].map((name) => name.replace('type ', ''))
}

/** The names a program uses and does not declare around the use. */
function freeNames(program: unknown): Set<string> {
  const free = new Set<string>()
  const visit = (node: Node, around: Set<string>): void => {
    const own = namesIn(node)
    const known = own.length ? new Set([...around, ...own]) : around
    let name = nameOf(node)
    if (node.type === 'JSXOpeningElement') {
      let tag = node.name
      while (isNode(tag) && tag.type === 'JSXMemberExpression') tag = tag.object
      if (isNode(tag) && typeof tag.name === 'string' && /^[A-Z]/.test(tag.name)) name = tag.name
    }
    if (name && !known.has(name)) free.add(name)
    for (const [key, value] of Object.entries(node))
      if (!isOtherName(node, key))
        for (const child of [value].flat()) if (isNode(child)) visit(child, known)
  }
  if (isNode(program)) visit(program, new Set())
  return free
}

/** What a module exports by name. */
function exportsIn(path: string, code: string): { name: string; type: boolean }[] {
  return parse(path, code).module.staticExports.flatMap((s) =>
    s.entries.flatMap((e) =>
      e.exportName.kind === 'Name' && e.exportName.name
        ? [{ name: e.exportName.name, type: e.isType }]
        : [],
    ),
  )
}

/** The exports of the reader's modules. Each has one meaning, so an excerpt can use it without an import. */
export function readerNames(dirs: string[]): Map<string, Source> {
  const names = new Map<string, Source>()
  for (const dir of dirs)
    for (const path of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
      if (!/^src\/.*\.tsx?$/.test(path) || /\.d\.ts$|\/\+/.test(path)) continue
      for (const { name, type } of exportsIn(path, readFileSync(join(dir, path), 'utf8'))) {
        if (names.has(name)) throw new Error(`${path}: ${names.get(name)?.from} has ${name} too`)
        names.set(name, { from: path, type })
      }
    }
  return names
}

/** The entry points of `fyrqo` an excerpt takes a name from, by where it stands: the first that has it. */
const ENTRIES = {
  config: /^fyrqo\/(?:config|plugins|adapters\/(?:\w|-)+|extension|tauri|openapi)$/,
  test: /^fyrqo\/test$/,
  app: /^fyrqo(?:\/(?:server|store|openapi|realtime|jobs|i18n|fmt|image|client|navigation|plugins))?$/,
}

const found = new Map<RegExp, Map<string, Source>>()
/** The exports of the entry points that match. */
function framework(which: RegExp): Map<string, Source> {
  const known = found.get(which)
  if (known) return known
  const names = new Map<string, Source>()
  for (const from of entryPoints().filter((e) => which.test(e)))
    for (const [name, { kind }] of exportsOf(from))
      if (!names.has(name)) names.set(name, { from, type: kind === 'interface' || kind === 'type' })
  found.set(which, names)
  return names
}

function sourceOf(name: string, path: string, names: Names): Source | undefined {
  const own = names.page.get(name) ?? names.reader.get(name)
  if (path === 'fyrqo.config.ts') return framework(ENTRIES.config).get(name) ?? own
  if (path.includes('.test.')) {
    if (name === 'test' || name === 'expect') return { from: 'bun:test', type: false }
    const tested = framework(ENTRIES.test).get(name)
    if (tested) return tested
  }
  return own ?? framework(ENTRIES.app).get(name)
}

/** What makes a module of an excerpt that is none: markup, the inside of a function. */
const WRAPPERS = [
  ['', ''],
  ['export const markup = () => (<>\n', '\n</>)'],
  ['export async function body() {\n', '\n}'],
] as const

/**
 * An excerpt gets the imports it leaves out. It names no file, and is no whole module either: one that shows an import
 * and declares something says itself where its names come from. The config's samples show an option each.
 */
function isExcerpt(path: string, top: Node[]): boolean {
  if (!/^(?:src\/(?:routes\/)?guide\/|fyrqo\.config\.ts$)/.test(path)) return false
  const declares = (n: Node): boolean =>
    n.type.startsWith('Export') || (n.type !== 'ImportDeclaration' && declarationsOf(n).length > 0)
  return !top.some((n) => n.type === 'ImportDeclaration') || !top.some(declares)
}

/** Whether a module has a default export, its own or another module's. */
export const hasDefault = (code: string): boolean =>
  /^export (?:default\b|\{[^}]*\bdefault\b)/m.test(code)

/** Writes the imports an excerpt needs, and notes for the excerpts after it what it declares. */
export function withImports(piece: Piece, names: Names): { text: string; before: number } {
  const { path, code } = piece
  const [open, close] =
    WRAPPERS.find(([a, b]) => parse(path, a + code + b).errors.length === 0) ?? WRAPPERS[0]
  const body = open + code + close
  const { program } = parse(path, body)
  const top = nodes(program.body)
  const imports: string[] = []
  if (isExcerpt(path, top)) {
    for (const name of freeNames(program)) {
      const source = sourceOf(name, path, names)
      if (!source || source.from === path) continue
      const to = source.from.startsWith('src/') ? relative(dirname(path), source.from) : source.from
      const from = source.from.startsWith('src/') && !to.startsWith('.') ? `./${to}` : to
      imports.push(`import { ${source.type ? 'type ' : ''}${name} } from '${from}'`)
    }
  }
  // An excerpt's own declarations, so that a later one can go on with them.
  const own = top.filter((n) => n.type !== 'ImportDeclaration')
  const loose = open || !path.startsWith('src/guide/') ? [] : own.flatMap(declarationsOf)
  const exported = loose.length ? `\nexport { ${loose.join(', ')} }` : ''
  for (const { name, type } of exportsIn(path, body + exported))
    names.page.set(name, { from: path, type })
  const head = imports.length ? `${imports.join('; ')}\n` : ''
  const before = (head + open).split('\n').length - 1
  // One that shows the loader or the action of a page leaves the component out.
  const page = /\+(?:page|layout)\.tsx$/.test(path) && !hasDefault(code)
  return { text: `${head}${body}${exported}${page ? '\nexport default () => null' : ''}\n`, before }
}
