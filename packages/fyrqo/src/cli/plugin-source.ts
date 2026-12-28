/**
 * `plugins` of `fyrqo.config.ts` as code (RFC 0031 §1). The config reaches the built server as JSON, and functions
 * can't travel in it. So the build takes the list out of the config's source: its expression, the imports and
 * declarations it uses, and whatever may change or check what it uses, in the order of the file. The server runs that
 * code when it starts, with its own environment.
 *
 * Where this reader can't tell what the list is, the server could run other plugins than the config gives, or the same
 * ones with other options. It says so then, with the line and the form to use.
 */
import { readFileSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import { parseSync } from 'oxc-parser'
import {
  type AnyNode,
  asNode,
  asNodes,
  type CodeFile,
  CodeFiles,
  Effects,
  ENV,
  EVERYWHERE,
  hasState,
  isEnv,
  type ModulePart,
  moduleParts,
  nameOf,
  neededParts,
  propertyName,
  STOP,
  unwrapTs,
  usedNames,
  walkCode,
} from '#compiler'
import { importPath } from '#router/scan'
import { importClosure, isOwnImport } from './fresh.ts'
import type { PluginSelection } from './service-options.ts'

/** The source doesn't show which plugins, or which options, the config gives. */
export class UnreadablePlugins extends Error {}

/** One of the lists of a file. */
export interface PluginList {
  /** The keys that lead to it in the file's default export. Default: `plugins`. */
  path?: readonly string[] | undefined
  /** What the app takes of the list. Default: all of it. */
  selection?: PluginSelection | undefined
  /** Whether it gives plugins that aren't built in, as far as the build knows. Default true. */
  custom?: boolean
}

/** A module read for its lists. */
interface Module {
  /** The app's folder: messages name the file from there. */
  root: string
  file: string
  text: string
  body: AnyNode[]
  parts: ModulePart[]
  /** The module and the app's other files, to follow what code does. */
  code: CodeFile
  files: CodeFiles
  effects: Effects
  /** What to write so that the list can be read. */
  form: string
  /** What loading the import `path` changes in the app's other files. `only`: it is imported for that alone. */
  loading(path: string, only: boolean): readonly string[]
  /** Stops with the line of `at`, the reason and the form to use. */
  refuse(at: AnyNode | undefined, why: string, instead?: string): never
}

/** A constant whose value is part of the config, and the keys that lead from it to its list. */
interface Holder {
  name: string
  path: readonly string[]
}

/** Calls that give their one argument as it is, by where the function comes from. */
const PASS_ON = new Set([
  'fyrqo/config defineConfig',
  'fyrqo/server defineService',
  'Promise.resolve',
  'Object.freeze',
])
const ENV_MODULES = new Set(['node:process', 'process', 'bun'])

const partOf = (module: Module, name: string | undefined): ModulePart | undefined =>
  module.parts.find((p) => name !== undefined && p.names.includes(name))

const sourceOf = (part: ModulePart): string => {
  const value = part.kind === 'import' ? asNode(part.statement.source)?.value : undefined
  return typeof value === 'string' ? value : ''
}

/** What a constant holds: the value of `const name = …`. */
function constant(module: Module, name: string | undefined): AnyNode | undefined {
  const node = partOf(module, name)?.node
  return node?.type === 'VariableDeclarator' && nameOf(node.id) === name
    ? asNode(node.init)
    : undefined
}

/** A short name for an expression in a message: `strict(…)`, `...shared`. */
function short(module: Module, node: AnyNode): string {
  const end = node.type === 'CallExpression' ? asNode(node.callee)?.end : undefined
  const text = module.text.slice(node.start, end ?? node.end).replace(/\s+/g, ' ')
  return `\`${text.length > 40 ? `${text.slice(0, 40)}…` : text}${end ? '(…)' : ''}\``
}

/** A property's key as text; `undefined` for a computed one that isn't a literal. */
function keyOf(property: AnyNode): string | undefined {
  const key = asNode(property.key)
  if (key?.type === 'Literal') return String(key.value)
  return property.computed === true ? undefined : nameOf(key)
}

/** The argument of `defineConfig(x)` and the other calls that give it as it is. */
function passedOn(module: Module, call: AnyNode): AnyNode | undefined {
  const callee = asNode(call.callee)
  const member = callee?.type === 'MemberExpression' ? callee : undefined
  const owner = nameOf(member ? member.object : callee)
  const part = partOf(module, owner)
  const method = member && propertyName(member)
  const imported = part?.node.type === 'ImportSpecifier' ? nameOf(part.node.imported) : method
  const name = part ? `${sourceOf(part)} ${imported}` : `${owner}.${method}`
  const [argument, ...more] = asNodes(call.arguments)
  return PASS_ON.has(name) && more.length === 0 ? argument : undefined
}

/**
 * Follows `expression` along `path` to a value; `undefined` when what it holds has none. The constants it looked into
 * are added to `holders`.
 */
function find(
  module: Module,
  expression: AnyNode,
  path: readonly string[],
  holders: Holder[],
): AnyNode | undefined {
  const e = unwrapTs(expression)
  if (path.length === 0) return e
  const name = nameOf(e)
  if (name === 'undefined') return undefined
  const into = (node: unknown, keys = path): AnyNode | undefined => {
    const inner = asNode(node)
    return inner && find(module, inner, keys, holders)
  }
  switch (e.type) {
    // Nothing to spread: `...(ready && { … })` gives `false`.
    case 'Literal':
      return undefined
    case 'AwaitExpression':
      return into(e.argument)
    case 'ObjectExpression': {
      const [key = '', ...rest] = path
      // The last one wins.
      for (const p of asNodes(e.properties).reverse()) {
        const own = p.type === 'SpreadElement' ? undefined : keyOf(p)
        if (own !== undefined && own !== key) continue
        if (p.type === 'SpreadElement') {
          const found = into(p.argument)
          if (found) return found
          continue
        }
        if (own === undefined)
          module.refuse(p, `the key ${short(module, asNode(p.key) ?? p)} may be \`${key}\``)
        if (p.kind !== 'init') module.refuse(p, `\`${key}\` is a getter`)
        return into(p.value, rest)
      }
      return undefined
    }
    case 'ConditionalExpression':
    case 'LogicalExpression': {
      const chosen = e.type === 'ConditionalExpression' ? [e.consequent, e.alternate] : undefined
      const sides = chosen ?? (e.operator === '&&' ? [e.right] : [e.left, e.right])
      if (sides.every((side) => !into(side))) return undefined
      return module.refuse(
        e,
        'a condition decides whether it has `plugins`',
        'Put the condition in the list: `plugins: ready ? [ … ] : []`.',
      )
    }
    case 'Identifier': {
      const init = constant(module, name)
      if (name && init) {
        // Spread twice: the first look has found nothing.
        if (holders.some((h) => h.name === name && h.path.length === path.length)) return undefined
        holders.push({ name, path })
        return into(init)
      }
      const from = partOf(module, name)?.kind === 'import'
      return module.refuse(e, `\`${name}\` ${from ? 'comes from another file' : 'is no constant'}`)
    }
    case 'CallExpression': {
      const argument = passedOn(module, e)
      if (argument) return into(argument)
      return module.refuse(e, `${short(module, e)} may change them`)
    }
    default:
      return module.refuse(e, `${short(module, e)} is no object written out here`)
  }
}

/** The default export's expression: `export default x`, or `export { x as default }`. */
function defaultExport(module: Module): AnyNode {
  for (const statement of module.body) {
    if (statement.type === 'ExportDefaultDeclaration') {
      const value = asNode(statement.declaration)
      if (value) return value
    }
    const specifier = asNodes(statement.specifiers).find((s) => {
      const name = asNode(s.exported)
      return (
        statement.type === 'ExportNamedDeclaration' && (name?.name ?? name?.value) === 'default'
      )
    })
    const local = asNode(specifier?.local)
    if (!local) continue
    if (asNode(statement.source))
      module.refuse(statement, 'the default export comes from another file')
    return local
  }
  return module.refuse(module.body[0], 'there is no `export default`')
}

/** How `node` uses `name`: for each use the keys read from it, `['server', 'port']` for `name.server.port`. */
function uses(node: AnyNode, name: string): string[][] {
  const out: string[][] = []
  const chains = new Map<AnyNode, string[]>()
  walkCode(node, (n, bound) => {
    const keys = chains.get(n) ?? []
    const object = n.type === 'MemberExpression' ? asNode(n.object) : undefined
    // From the outside in: `a.b.c` is the member `c` of `a.b`. A key that isn't known starts again.
    if (object) {
      const key = propertyName(n)
      chains.set(unwrapTs(object), key === undefined ? [] : [key, ...keys])
    } else if (nameOf(n) === name && !bound.has(name)) out.push(keys)
    return undefined
  })
  return out
}

/** Whether a part makes the config. Only the lists in it are part of the server. */
const inConfig = (part: ModulePart, holders: readonly Holder[]): boolean =>
  part.kind === 'export' || holders.some((h) => part.names.includes(h.name))

/**
 * What a part of the module may change. The server can run a statement, so what it gives to a function counts too. It
 * can't run the config, so there only what the code shows does. `lists`: the server has these.
 */
function changedBy(
  { effects, code }: Module,
  part: ModulePart,
  holders: readonly Holder[],
  lists: readonly AnyNode[] = [],
): ReadonlySet<string> {
  const how = inConfig(part, holders) ? 'certain' : 'possible'
  return effects.changedBy(code, part, how, part.kind === 'statement', lists)
}

/** Refuses code that may change the list on its way out: `config.plugins = …`, `Object.assign(config, …)`. */
function assertUnchanged(module: Module, holders: readonly Holder[]): void {
  if (holders.length === 0) return
  for (const part of module.parts) {
    const changed = changedBy(module, part, holders)
    for (const { name, path } of holders) {
      if (!changed.has(name)) continue
      const found = uses(part.node, name)
      // `config.port = 1` leaves `plugins` alone.
      const elsewhere = found.every((keys) => keys.some((k, i) => i < path.length && k !== path[i]))
      if (found.length === 0 || !elsewhere)
        module.refuse(
          part.node,
          `this may change the \`plugins\` of \`${name}\``,
          `${module.form} Give other code only what it reads: \`${name}.port\`.`,
        )
    }
  }
}

/** The elements an app takes of a list that is written out, here or in a constant nothing changes. */
function select(
  module: Module,
  value: AnyNode,
  holders: readonly Holder[],
  { indices, total }: PluginSelection,
): AnyNode[] {
  const name = nameOf(value)
  const list = unwrapTs(constant(module, name) ?? value)
  const items = asNodes(list.elements)
  if (
    (name && module.parts.some((p) => changedBy(module, p, holders).has(name))) ||
    list.type !== 'ArrayExpression' ||
    items.length !== total ||
    items.some((item) => item.type === 'SpreadElement')
  )
    module.refuse(
      value,
      'an app replaces or excludes some of these, so the list must be written out',
      'Write each plugin as an element of its own: `plugins: [first(), second()]`.',
    )
  return items.filter((_, i) => indices.includes(i))
}

/** The file an import in `file` names. */
function resolved(path: string, file: string): string | undefined {
  try {
    return Bun.resolveSync(path, dirname(file))
  } catch {
    // The bundler says so when the list needs it.
    return undefined
  }
}

/** The parts of the module the lists need: what they use, and what may change or check that. */
function needs(
  module: Module,
  lists: readonly AnyNode[],
  holders: readonly Holder[],
): ModulePart[] {
  const { parts, files, code } = module
  const bound = new Set(parts.flatMap((p) => p.names))
  const brings = (part: ModulePart): string[] => {
    const changed = changedBy(module, part, holders, lists)
    // A check is about what it reads.
    const checked = changed.has(STOP) ? [...part.uses] : []
    // `import './strict.ts'`, which sets `options.mode` of `./options.ts`.
    const loads = part.kind !== 'import' || part.names.length === 0 ? imports(part.node) : []
    const only = part.kind === 'import' && asNodes(part.node.specifiers).length === 0
    return [
      ...changed,
      ...checked.filter((n) => bound.has(n) || n.startsWith(ENV)),
      ...loads.flatMap((path) => module.loading(path, only)),
    ]
  }
  const used = lists.flatMap((v) => [...usedNames(v)])
  const kept = neededParts(parts, [EVERYWHERE, ...used], brings, (name) =>
    files.names.behind(code, name),
  )
  for (const [part, { changes }] of kept)
    if (changes && inConfig(part, holders))
      module.refuse(
        part.node,
        'making the config changes what the list uses',
        'Make that change in a statement of its own, above the config.',
      )
  return parts.filter((p) => kept.has(p))
}

/** The paths a piece of code imports: `import … from './a.ts'`, `import('./a.ts')`. */
function imports(node: AnyNode): string[] {
  const out: unknown[] = []
  if (node.type === 'ImportDeclaration' && node.importKind !== 'type')
    out.push(asNode(node.source)?.value)
  walkCode(node, (n) => {
    if (n.type === 'ImportExpression') out.push(asNode(n.source)?.value)
    return undefined
  })
  return out.filter((path) => typeof path === 'string')
}

/** A piece of the text to replace. */
interface Edit {
  start: number
  end: number
  text: string
}

/** Refuses a path that is another one on the server. */
function refusePlace(module: Module, node: AnyNode, what: string): never {
  return module.refuse(
    node,
    `\`${what}\` is another place in the built server`,
    'Take the path from an environment variable, or write it from the folder the server is started in.',
  )
}

/** The path of `import(path)` or `require(path)`, written for a module in `toDir`. */
function movedPath(module: Module, call: AnyNode, toDir: string): Edit | undefined {
  const path = call.type === 'ImportExpression' ? asNode(call.source) : asNodes(call.arguments)[0]
  if (path?.type !== 'Literal')
    return module.refuse(
      call,
      `${short(module, call)} loads a file by a name that is made here`,
      "Write the name: `import('./tenant.ts')`.",
    )
  const name = String(path.value)
  if (!name.startsWith('.')) return undefined
  const to = importPath(toDir, resolve(dirname(module.file), name))
  return { start: path.start, end: path.end, text: JSON.stringify(to) }
}

/** What must read differently in the server's module than in the config, for the same values. */
function edits(module: Module, node: AnyNode, toDir: string): Edit[] {
  const out: Edit[] = []
  /** The key read from each object: `env` for the `import.meta` of `import.meta.env`. */
  const keys = new Map<AnyNode, string | undefined>()
  // The mode is the build's, as in the rest of the built code: the server may be started without `NODE_ENV`.
  const mode = JSON.stringify(process.env.NODE_ENV) ?? 'undefined'
  walkCode(node, (n, bound, parent) => {
    const free = (name: string): boolean => nameOf(n) === name && !bound.has(name)
    const environment = (e: AnyNode | undefined): boolean => {
      const name = nameOf(e)
      const part = name && !bound.has(name) ? partOf(module, name) : undefined
      if (!name) return e !== undefined && isEnv(e)
      return nameOf(part?.node.imported) === 'env' && ENV_MODULES.has(part ? sourceOf(part) : '')
    }
    const object = n.type === 'MemberExpression' ? asNode(n.object) : undefined
    const read = object && unwrapTs(object)
    if (read) keys.set(read, propertyName(n))
    if (n.type === 'MetaProperty' && nameOf(n.meta) === 'import') {
      const key = keys.get(n)
      if (key !== 'env') refusePlace(module, n, key ? `import.meta.${key}` : 'import.meta')
    }
    for (const name of ['__dirname', '__filename']) if (free(name)) refusePlace(module, n, name)
    const required = n.type === 'CallExpression' && nameOf(n.callee) === 'require'
    if (n.type === 'ImportExpression' || (required && !bound.has('require')))
      out.push(...[movedPath(module, n, toDir)].flatMap((e) => e ?? []))
    const target = parent?.type === 'AssignmentExpression' && parent.left === n
    if (environment(read) && propertyName(n) === 'NODE_ENV') {
      if (!target) out.push({ start: n.start, end: n.end, text: mode })
      return false
    }
    // The environment as a whole: `const { NODE_ENV } = process.env`, `check(process.env)`.
    if (!environment(n) || target || (parent?.type === 'MemberExpression' && parent.object === n))
      return undefined
    const callee = parent?.type === 'CallExpression' ? asNode(parent.callee) : undefined
    // `Object.assign(process.env, …)` sets variables: it needs the environment itself.
    if (/^(Object|Reflect)$/.test(nameOf(callee?.object) ?? '')) return false
    const text = module.text.slice(n.start, n.end)
    const key = parent?.type === 'Property' && parent.shorthand === true ? `${text}: ` : ''
    out.push({ start: n.start, end: n.end, text: `${key}{ ...${text}, NODE_ENV: ${mode} }` })
    return false
  })
  return out
}

/** The import line of one specifier, or of a file that is loaded for what it changes, its source rewritten for a module in `toDir`. */
function importLine(module: Module, part: ModulePart, toDir: string): string {
  const { node, statement } = part
  const raw = sourceOf(part)
  const path = raw.startsWith('.') ? importPath(toDir, resolve(dirname(module.file), raw)) : raw
  const local = part.names[0] ?? ''
  const imported = nameOf(node.imported) ?? JSON.stringify(asNode(node.imported)?.value)
  // The whole CLI is behind this module, and `defineConfig` gives back what it is given.
  if (raw === 'fyrqo/config' && node.type === 'ImportNamespaceSpecifier')
    return `const ${local} = { defineConfig: (config) => config }`
  if (raw === 'fyrqo/config' && imported === 'defineConfig')
    return `const ${local} = (config) => config`
  const attributes = asNodes(statement.attributes).map((a) => module.text.slice(a.start, a.end))
  const from = `${JSON.stringify(path)}${attributes.length > 0 ? ` with { ${attributes.join(', ')} }` : ''}`
  if (node === statement) return `import ${from}`
  if (node.type === 'ImportDefaultSpecifier') return `import ${local} from ${from}`
  if (node.type === 'ImportNamespaceSpecifier') return `import * as ${local} from ${from}`
  return `import { ${imported === local ? local : `${imported} as ${local}`} } from ${from}`
}

/** Whether a list is only calls of `fyrqo/plugins`, written out: no environment makes it one with other plugins. */
function onlyBuiltins(module: Module, value: AnyNode): boolean {
  if (value.type !== 'ArrayExpression') return false
  return asNodes(value.elements).every((item) => {
    const callee = asNode(unwrapTs(item).callee)
    const part = partOf(
      module,
      nameOf(callee?.type === 'MemberExpression' ? callee.object : callee),
    )
    return part !== undefined && sourceOf(part) === 'fyrqo/plugins'
  })
}

/** Reads a config or start file. */
function readModule(file: string, root: string): Module {
  const text = readFileSync(file, 'utf8')
  const { program } = parseSync(file, text)
  const body = asNodes(program.body)
  const files = new CodeFiles()
  const parts = moduleParts(program)
  // Each file an import loads, beside the names it gives.
  for (const node of body)
    if (node.type === 'ImportDeclaration' && node.importKind !== 'type')
      parts.push({ kind: 'import', node, statement: node, names: [], uses: new Set() })
  const loaded = new Map<string, readonly string[]>()
  const module: Module = {
    root,
    file,
    text,
    body,
    parts,
    code: files.file(file, parts),
    files,
    effects: new Effects(files.names),
    form: '',
    loading(path, only) {
      const known = loaded.get(path)
      if (known) return known
      const entry = resolved(path, file)
      const all = entry && isOwnImport(path, entry, root) ? importClosure(entry, root, true) : []
      // `import 'kit/register'`: a package is not read, so it may change anything.
      if (all.length === 0) return only && hasState(path) ? [EVERYWHERE] : []
      const out = all
        .filter((f) => /\.[cm]?[jt]sx?$/.test(f))
        .flatMap((f) => [...new Effects(files.names).loading(files.read(f))])
      loaded.set(path, out)
      return out
    },
    refuse(at, why, instead = module.form) {
      const line = text.slice(0, at?.start ?? 0).split('\n').length
      throw new UnreadablePlugins(
        `[fyrqo] ${relative(root, file)}:${line}: the build can't tell which plugins the server gets: ${why}. ${instead}`,
      )
    },
  }
  return module
}

/** Looks for a list in a module, and the constants its config is in. */
function locate(
  module: Module,
  path: readonly string[] = ['plugins'],
): { holders: Holder[]; value?: AnyNode } {
  const outer = path.slice(0, -1).reverse()
  const inside = outer.reduce(
    (inner, key, i) =>
      i % 2
        ? `${key}: { ${inner} }`
        : `${/^\w+$/.test(key) ? key : JSON.stringify(key)}: { …, ${inner} }`,
    'plugins: [ … ]',
  )
  module.form = `Write the final list in the object that is exported, after any spread: \`{ …, ${inside} }\`.`
  const holders: Holder[] = []
  const value = find(module, defaultExport(module), path, holders)
  return value && nameOf(value) !== 'undefined' ? { holders, value } : { holders }
}

/** The module of a file's lists. */
export interface PluginModule {
  code: string
  /** The lists it has, of those asked for, and the name each is exported by: `plugins`, `own`, `own2`. */
  lists: { list: PluginList; name: string }[]
}

/** A list as it is written, and what its app takes of it. */
interface Written {
  list: PluginList
  at: number
  values: readonly AnyNode[]
  /** Set when that is only a part. */
  some: boolean
}

/**
 * The module that makes a file's lists on the server: one for all of them, so each statement runs once. `undefined`
 * when the file has none of them; throws `UnreadablePlugins` when its source doesn't show them.
 */
export function readPlugins(
  file: string,
  toDir: string,
  { root = dirname(file), lists = [{}] }: { root?: string; lists?: readonly PluginList[] } = {},
): PluginModule | undefined {
  const module = readModule(file, root)
  const holders: Holder[] = []
  const written = lists.flatMap((list): Written[] => {
    const found = locate(module, list.path)
    assertUnchanged(module, found.holders)
    holders.push(...found.holders)
    const { value } = found
    // No environment makes a list of built-in plugins one with others: the server needs nothing of it.
    if (!value || (list.custom === false && onlyBuiltins(module, value))) return []
    const { selection } = list
    const some = selection !== undefined && selection.indices.length !== selection.total
    const values = some ? select(module, value, found.holders, selection) : [value]
    return [{ list, at: (values[0] ?? value).start, values, some }]
  })
  if (written.length === 0) return undefined
  return moduleOf(module, written, holders, toDir)
}

/** Writes the lists, with what they need, as a module in `toDir`. */
function moduleOf(
  module: Module,
  written: readonly Written[],
  holders: readonly Holder[],
  toDir: string,
): PluginModule {
  const all = written.flatMap(({ values }) => values)
  const parts = needs(module, all, holders)
  const changes = [...parts.filter((p) => p.kind !== 'import').map((p) => p.node), ...all]
    .flatMap((node) => edits(module, node, toDir))
    .sort((a, b) => a.start - b.start)
  const text = (node: AnyNode): string => {
    let out = ''
    let at = node.start
    for (const e of changes)
      if (e.start >= at && e.end <= node.end) {
        out += module.text.slice(at, e.start) + e.text
        at = e.end
      }
    return out + module.text.slice(at, node.end)
  }
  const names = new Set(parts.flatMap((p) => p.names))
  const exports = written.map(({ list }, i) => {
    const name = i === 0 ? 'plugins' : `own${i === 1 ? '' : i}`
    let local = name
    while (names.has(local)) local = `_${local}`
    return { list, name, local }
  })
  // Each at its place in the file: a statement after the list changes nothing that the list has read by then.
  const lines = [
    ...written.map(({ at, values, some }, i) => {
      const { name = '', local = '' } = exports[i] ?? {}
      const made = values.map(text).join(', ')
      return {
        at,
        line: `${name === local ? 'export ' : ''}const ${local} = ${some ? `[${made}]` : made}`,
      }
    }),
    ...parts.map((p) => {
      const declaration = asNode(p.statement.declaration) ?? p.statement
      const kind = p.node.type === 'VariableDeclarator' ? `${declaration.kind} ` : ''
      const line = p.kind === 'import' ? importLine(module, p, toDir) : kind + text(p.node)
      return { at: p.node.start, line }
    }),
    ...exports
      .filter(({ name, local }) => name !== local)
      .map(({ name, local }) => ({
        at: module.text.length,
        line: `export { ${local} as ${name} }`,
      })),
  ].sort((a, b) => a.at - b.at)
  return {
    code: [
      `// Generated by fyrqo from the \`plugins\` of ${relative(module.root, module.file)}. Do not edit.`,
      ...lines.map(({ line }) => `${line};`),
      '',
    ].join('\n'),
    lists: exports.map(({ list, name }) => ({ list, name })),
  }
}

/** Whether a file lists plugins, for its types: what can't be read counts as none. */
export function listsPlugins(file: string, path?: readonly string[]): boolean {
  try {
    return locate(readModule(file, dirname(file)), path).value !== undefined
  } catch (e) {
    if (e instanceof UnreadablePlugins) return false
    throw e
  }
}
