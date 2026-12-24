/** What a module exports, read from its source without running it. */
import { readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { parseSync } from 'oxc-parser'
import { type AnyNode, asNode, asNodes, nameOf, unwrapTs } from '#compiler'
import { moduleResolver } from './module-resolver.ts'

/** A value that a module exports. */
export interface Exported {
  /** `default` for the default export. */
  name: string
  /** The line it is named in. */
  line: number
  /** What it is, where the module itself says so: a function, a class or the value of a constant. */
  value: AnyNode | undefined
}

export interface ModuleExports {
  source: string
  /** In the order they are written. */
  named: Exported[]
  /** The names of the module itself: what it declares and imports. */
  top: ReadonlySet<string>
  /** The modules of its `export * from '…'`: each brings what it exports, but no `default`. */
  stars: readonly string[]
  /** Whether there may be more: after an `export *`, or where the parser cannot read the file to its end. */
  open: boolean
  /** What the parser says of a file it cannot read. */
  error: string | undefined
}

/** The functions, classes and constants at the top of a module, by name. */
function declarations(body: readonly AnyNode[]): Map<string, AnyNode> {
  const out = new Map<string, AnyNode>()
  for (const statement of body) {
    const node = (statement.type.startsWith('Export') && asNode(statement.declaration)) || statement
    const name = nameOf(node.id)
    if (name && /^(Function|Class)Declaration$/.test(node.type)) out.set(name, node)
    if (node.type !== 'VariableDeclaration' || node.kind !== 'const') continue
    for (const declared of asNodes(node.declarations)) {
      const [own, value] = [nameOf(declared.id), asNode(declared.init)]
      if (own && value) out.set(own, unwrapTs(value))
    }
  }
  return out
}

/** The exports of `file`, with what each one is. */
export function readExports(file: string): ModuleExports {
  const source = readFileSync(file, 'utf8')
  const { module, errors, program } = parseSync(file, source)
  const body = asNodes(program.body)
  const declared = declarations(body)
  /** The value behind a name: a constant can name another. */
  const behind = (node: AnyNode | undefined): AnyNode | undefined => {
    let value = node && unwrapTs(node)
    for (let i = 0; value?.type === 'Identifier' && i < declared.size; i++)
      value = declared.get(nameOf(value) ?? '')
    return value?.type === 'Identifier' ? undefined : value
  }
  const main = body.find((s) => s.type === 'ExportDefaultDeclaration')
  const entries = module.staticExports.flatMap((e) => e.entries).filter((e) => !e.isType)
  const named = entries.flatMap(({ exportName, localName, start }): Exported[] => {
    const isDefault = String(exportName.kind) === 'Default'
    const name = isDefault ? 'default' : exportName.name
    if (!name) return []
    const line = source.slice(0, exportName.start ?? start).split('\n').length
    const own = isDefault ? asNode(main?.declaration) : declared.get(localName.name ?? '')
    return [{ name, line, value: behind(own) }]
  })
  const stars = entries.flatMap(({ exportName, moduleRequest }) =>
    String(exportName.kind) === 'None' && moduleRequest ? [moduleRequest.value] : [],
  )
  const imported = module.staticImports.flatMap((i) => i.entries.map((e) => e.localName.value))
  return {
    source,
    named,
    top: new Set([...declared.keys(), ...imported]),
    stars,
    open: errors.length > 0 || stars.length > 0,
    error: errors[0]?.message,
  }
}

/** Values that nobody can call: elements, objects, lists, texts and numbers. */
const DATA = new Set([
  'JSXElement',
  'JSXFragment',
  'ObjectExpression',
  'ArrayExpression',
  'Literal',
  'TemplateLiteral',
])

/** Whether `value` is certainly no function. */
export const isData = (value: AnyNode | undefined): boolean =>
  value !== undefined && DATA.has(value.type)

/** What the questions below need, without the syntax tree: a dev server asks them of every route file on each build. */
interface Names extends Pick<ModuleExports, 'source' | 'stars' | 'error'> {
  names: ReadonlySet<string>
  /** Whether its default export can be a function. */
  callable: boolean
}
const known = new Map<string, Names>()

function namesOf(file: string): Names {
  const before = known.get(file)
  if (before && before.source === readFileSync(file, 'utf8')) return before
  const { source, named, stars, error } = readExports(file)
  const main = named.find((e) => e.name === 'default')
  const callable = main !== undefined && !isData(main.value)
  const names: Names = { source, stars, error, names: new Set(named.map((e) => e.name)), callable }
  known.set(file, names)
  return names
}

/**
 * Which of `names` a module may export, also by an `export *` from another file of the app. Each of them where nothing
 * says so: the parser cannot read a file to its end, or an `export *` leads to a package or to no file.
 */
export function mayExport(file: string, names: readonly string[]): string[] {
  const found = new Set<string>()
  const seen = new Set<string>()
  const read = (from: string, wanted: readonly string[]): void => {
    if (seen.has(from)) return
    seen.add(from)
    const own = namesOf(from)
    for (const name of wanted) if (own.error !== undefined || own.names.has(name)) found.add(name)
    const brought = wanted.filter((name) => name !== 'default')
    for (const star of own.stars) {
      const next = moduleResolver()(star, dirname(from))
      if (next && !/[\\/]node_modules[\\/]/.test(next)) read(next, brought)
      else for (const name of brought) found.add(name)
    }
  }
  read(file, names)
  return names.filter((name) => found.has(name))
}

/** Whether a module may have a default export that is a function (an `export *` never brings one). */
export function mayHaveDefault(file: string): boolean {
  const found = namesOf(file)
  return found.error !== undefined || found.callable
}

/** What the parser says of a module it cannot read. */
export const syntaxError = (file: string): string | undefined => namesOf(file).error
