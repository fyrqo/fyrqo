/**
 * `plugins` of `fyrqo.config.ts` (RFC 0031 §1) in the build. The config reaches the built server as JSON, so the
 * plugins (functions) can't travel in it: the build reads the `plugins: [...]` expression of the config file and
 * writes it, with the imports and top-level declarations it uses, into a module of its own that the server bundle
 * imports (`plugins.ts` of the generated folder). The server gets the same plugin values the config made, and
 * nothing else of the config (the adapter, build-time options) is bundled.
 *
 * Also here: the config check each plugin may do (`validate`), its build steps (`build.files`), the types `fyrqo
 * sync` writes (`.fyrqo/types/plugins.d.ts`), and the Rust halves a Rust build links.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, normalize, relative, resolve } from 'node:path'
import { parseSync } from 'oxc-parser'
import { EXPORT_WRAPPER_PREFIX } from '#config/defaults'
import { writeIfChanged } from '#config/fs'
import { isRecord } from '#config/guards'
import { importPath } from '#router/scan'
import type { Plugin, PluginBuildInfo } from '#server'
import type { CrateInfo } from './crates.ts'
import { CONFIG_FILE } from './out-dir.ts'

interface Node {
  type: string
  start: number
  end: number
  [key: string]: unknown
}

const isNode = (v: unknown): v is Node =>
  typeof v === 'object' && v !== null && typeof Reflect.get(v, 'type') === 'string'
const nameOf = (v: unknown): string | undefined =>
  isNode(v) && v.type === 'Identifier' && typeof v.name === 'string' ? v.name : undefined
const child = (n: Node, key: string): Node | undefined => {
  const v = n[key]
  return isNode(v) ? v : undefined
}
const children = (n: Node, key: string): Node[] => {
  const v = n[key]
  return Array.isArray(v) ? v.filter(isNode) : []
}

/** `x as T`, `x satisfies T`, `(x)`: the expression inside. */
function unwrap(n: Node | undefined): Node | undefined {
  let e = n
  while (
    e &&
    [
      'TSAsExpression',
      'TSSatisfiesExpression',
      'TSNonNullExpression',
      'ParenthesizedExpression',
    ].includes(e.type)
  )
    e = child(e, 'expression')
  return e
}

/** Keys of a node that are types or names of properties, not references to bindings. */
const TYPE_KEYS = new Set(['typeAnnotation', 'typeParameters', 'typeArguments', 'returnType'])

/** The names a subtree refers to (not property keys or types). */
function references(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const v of value) references(v, out)
    return out
  }
  if (!isNode(value)) return out
  const name = nameOf(value)
  if (name) out.add(name)
  for (const [key, v] of Object.entries(value)) {
    if (TYPE_KEYS.has(key)) continue
    if (value.computed !== true && key === 'key' && value.type === 'Property') {
      // `{ a }` refers to `a`.
      if (value.shorthand === true) references(v, out)
      continue
    }
    if (value.computed !== true && key === 'property' && value.type === 'MemberExpression') continue
    references(v, out)
  }
  return out
}

/** The config object of the default export: `defineConfig({ … })`, `{ … }`, or a constant holding one. */
function configObject(body: Node[]): Node | undefined {
  const top = new Map<string, Node>()
  for (const stmt of body) {
    const decl = stmt.type === 'ExportNamedDeclaration' ? child(stmt, 'declaration') : stmt
    if (decl?.type === 'VariableDeclaration')
      for (const d of children(decl, 'declarations')) {
        const name = nameOf(d.id)
        const init = child(d, 'init')
        if (name && init) top.set(name, init)
      }
  }
  const def = body.find((s) => s.type === 'ExportDefaultDeclaration')
  let e = unwrap(def ? child(def, 'declaration') : undefined)
  for (let i = 0; i < 4 && e; i++) {
    if (e.type === 'ObjectExpression') return e
    if (e.type === 'CallExpression') e = unwrap(children(e, 'arguments')[0])
    else if (e.type === 'Identifier') e = unwrap(top.get(nameOf(e) ?? ''))
    else return undefined
  }
  return undefined
}

/** What a top-level statement declares: imports by local name, declarations by name. */
function topLevel(body: Node[]): Map<string, { stmt: Node; kind: 'import' | 'decl' }> {
  const out = new Map<string, { stmt: Node; kind: 'import' | 'decl' }>()
  for (const stmt of body) {
    if (stmt.type === 'ImportDeclaration') {
      if (stmt.importKind === 'type') continue
      for (const s of children(stmt, 'specifiers')) {
        if (s.importKind === 'type') continue
        const local = nameOf(s.local)
        if (local) out.set(local, { stmt: s, kind: 'import' })
      }
      continue
    }
    const decl = stmt.type === 'ExportNamedDeclaration' ? child(stmt, 'declaration') : stmt
    if (!decl) continue
    if (decl.type === 'FunctionDeclaration') {
      const name = nameOf(decl.id)
      if (name) out.set(name, { stmt: decl, kind: 'decl' })
    }
    if (decl.type === 'VariableDeclaration')
      for (const d of children(decl, 'declarations')) {
        const name = nameOf(d.id)
        if (name) out.set(name, { stmt: decl, kind: 'decl' })
      }
  }
  return out
}

/** The import line of one specifier, its source rewritten for a module in `toDir`. */
function importLine(spec: Node, parent: Node, from: string, toDir: string): string {
  const source = child(parent, 'source')
  const raw = typeof source?.value === 'string' ? source.value : ''
  const path = raw.startsWith('.') ? importPath(toDir, resolve(dirname(from), raw)) : raw
  const local = nameOf(spec.local) ?? ''
  const at = JSON.stringify(path)
  if (spec.type === 'ImportDefaultSpecifier') return `import ${local} from ${at}`
  if (spec.type === 'ImportNamespaceSpecifier') return `import * as ${local} from ${at}`
  const imported = isNode(spec.imported)
    ? (nameOf(spec.imported) ?? JSON.stringify(spec.imported.value))
    : local
  return `import { ${imported === local ? local : `${imported} as ${local}`} } from ${at}`
}

/**
 * The module that makes the config's plugins on the server: the `plugins` expression of `fyrqo.config.ts`, with the
 * imports and top-level declarations it uses. `undefined` when the config lists none.
 */
export function pluginsModule(configFile: string, toDir: string): string | undefined {
  if (!existsSync(configFile)) return undefined
  const source = readFileSync(configFile, 'utf8')
  const { program } = parseSync(configFile, source)
  const body = isNode(program) ? children(program, 'body') : []
  const config = configObject(body)
  const prop = config
    ? children(config, 'properties').find(
        (p) =>
          p.type === 'Property' &&
          p.computed !== true &&
          (nameOf(p.key) ?? child(p, 'key')?.value) === 'plugins',
      )
    : undefined
  const value = prop ? child(prop, 'value') : undefined
  if (!value) return undefined
  // Parents of import specifiers, to write their sources.
  const parents = new Map<Node, Node>()
  for (const stmt of body)
    if (stmt.type === 'ImportDeclaration')
      for (const s of children(stmt, 'specifiers')) parents.set(s, stmt)
  const top = topLevel(body)
  const needed = new Set<Node>()
  const pending = [...references(value)]
  for (let name = pending.pop(); name !== undefined; name = pending.pop()) {
    const found = top.get(name)
    if (!found || needed.has(found.stmt)) continue
    needed.add(found.stmt)
    if (found.kind === 'decl') pending.push(...references(found.stmt))
  }
  const lines = ['// Generated by fyrqo from the `plugins` of fyrqo.config.ts. Do not edit.']
  for (const [, { stmt, kind }] of top)
    if (kind === 'import' && needed.has(stmt)) {
      const parent = parents.get(stmt)
      if (parent) lines.push(importLine(stmt, parent, configFile, toDir))
    }
  // Declarations once each, in the file's order.
  const decls = body
    .map((s) => (s.type === 'ExportNamedDeclaration' ? child(s, 'declaration') : s))
    .filter((d): d is Node => d !== undefined && needed.has(d))
  for (const d of decls) lines.push(source.slice(d.start, d.end))
  lines.push(`export const plugins = ${source.slice(value.start, value.end)}`)
  return `${lines.join('\n')}\n`
}

/**
 * Whether `src/hooks.ts` exports `onStart` or `onStop`, read from its source: the server entry then carries the
 * lifecycle. An `export *` might, so it counts as one.
 */
export function hasLifecycle(hooksFile: string): boolean {
  const { module } = parseSync(hooksFile, readFileSync(hooksFile, 'utf8'))
  return module.staticExports.some((e) =>
    e.entries.some(
      (x) =>
        String(x.exportName.kind) === 'None' ||
        ['onStart', 'onStop'].includes(x.exportName.name ?? ''),
    ),
  )
}

/**
 * Writes the plugins' module into the generated folder; the import path the server entry uses, or none. A service's
 * (RFC 0031 §3) are the config's plugins, then its start file's: each file's expression in a module of its own (their
 * imports may share names), joined in that order.
 */
export function writePluginsModule(
  root: string,
  genDir: string,
  serviceEntry?: string,
): string | undefined {
  const files = [join(root, CONFIG_FILE), ...(serviceEntry ? [serviceEntry] : [])]
  const modules = files.flatMap((f) => pluginsModule(f, genDir) ?? [])
  if (modules.length === 0) return undefined
  mkdirSync(genDir, { recursive: true })
  if (modules.length === 1) {
    writeFileSync(join(genDir, 'plugins.ts'), modules[0] ?? '')
    return './plugins.ts'
  }
  const lines = [
    "// Generated by fyrqo: the plugins of fyrqo.config.ts, then the service's. Do not edit.",
  ]
  modules.forEach((code, i) => {
    writeFileSync(join(genDir, `plugins-${i}.ts`), code)
    lines.push(`import { plugins as p${i} } from './plugins-${i}.ts'`)
  })
  lines.push(`export const plugins = [${modules.map((_, i) => `...p${i}`).join(', ')}]`)
  writeFileSync(join(genDir, 'plugins.ts'), `${lines.join('\n')}\n`)
  return './plugins.ts'
}

/** Whether a value is a plugin (`definePlugin()`'s): an object with a name. */
const isPlugin = (v: unknown): v is Plugin => isRecord(v) && typeof v.name === 'string'

/**
 * `plugins` of the config, checked: a list of plugins, each running its `validate` on the config as written.
 * What a `validate` returns is a warning naming the plugin; a throw stops the build with its message.
 */
export function checkPlugins(written: object): readonly Plugin[] {
  const config: Readonly<Record<string, unknown>> = Object.fromEntries(Object.entries(written))
  const list = config.plugins
  if (list === undefined) return []
  if (!Array.isArray(list))
    throw new Error(`[fyrqo] ${CONFIG_FILE}: \`plugins\` is a list of plugins (definePlugin())`)
  const plugins: Plugin[] = []
  for (const [i, p] of list.entries()) {
    if (!isPlugin(p))
      throw new Error(`[fyrqo] ${CONFIG_FILE}: \`plugins[${i}]\` is not a plugin (definePlugin())`)
    plugins.push(p)
  }
  for (const p of plugins) {
    let found: unknown
    try {
      found = p.validate?.(config)
    } catch (e) {
      throw new Error(`[fyrqo] plugin ${p.name}: ${e instanceof Error ? e.message : String(e)}`, {
        cause: e,
      })
    }
    for (const m of typeof found === 'string' ? [found] : Array.isArray(found) ? found : [])
      console.warn(`[fyrqo] plugin ${p.name}: ${String(m)}`)
  }
  return plugins
}

/** Runs the plugins' build steps: their files go into the client output, served on both runtimes. */
export async function writePluginFiles(
  plugins: readonly Plugin[],
  clientDir: string,
  info: PluginBuildInfo,
): Promise<string[]> {
  const written: string[] = []
  for (const p of plugins) {
    const files = await p.build?.files?.(info)
    for (const [path, content] of Object.entries(files ?? {})) {
      const target = normalize(join(clientDir, path))
      const rel = relative(clientDir, target)
      if (isAbsolute(path) || rel.startsWith('..') || rel === '')
        throw new Error(
          `[fyrqo] plugin ${p.name}: build file \`${path}\` is outside the client output`,
        )
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, content)
      written.push(rel.split('\\').join('/'))
    }
  }
  return written
}

/**
 * `.fyrqo/types/plugins.d.ts`: the config's plugins, so `ctx` has what each one's `derive` adds and `rules` its key.
 * Read through `typeof import()`: editing a plugin never rewrites the file. With services, every start file's
 * plugins after the config's.
 */
export function pluginTypes(
  outDir: string,
  configFile: string,
  any: boolean,
  more: readonly string[] = [],
): string {
  const head = '// Written by fyrqo from the plugins in fyrqo.config.ts. Do not edit.\nexport {}\n'
  if (!any) return head
  const of = (file: string): string =>
    `NonNullable<(typeof import(${JSON.stringify(importPath(outDir, file))}))['default']['plugins']>`
  const files = [...(configFile ? [configFile] : []), ...more]
  const list =
    more.length === 0 ? of(configFile) : `[${files.map((f) => `...${of(f)}`).join(', ')}]`
  return `${head}
declare module 'fyrqo/router' {
  interface PluginRegistry {
    plugins: ${list}
  }
}
`
}

/**
 * Writes `types/plugins.d.ts` in the work folder. `serviceEntries`: start files whose plugins it lists too, after the
 * config's; with them, only the files that list plugins are named.
 */
export function writePluginTypes(
  workDir: string,
  root: string,
  plugins: readonly Plugin[],
  serviceEntries: readonly string[] = [],
): void {
  const outDir = join(workDir, 'types')
  const configFile = join(root, CONFIG_FILE)
  const lists = (f: string): boolean => pluginsModule(f, outDir) !== undefined
  const more = serviceEntries.filter(lists)
  writeIfChanged(
    join(outDir, 'plugins.d.ts'),
    more.length === 0
      ? pluginTypes(outDir, configFile, plugins.length > 0)
      : pluginTypes(outDir, lists(configFile) ? configFile : '', true, more),
  )
}

/** A plugin's Rust half as the generated app adds it: its maker's path and its options as JSON. */
export interface RustPlugin {
  name: string
  /** The `#[fyrqo::plugin]` wrapper: `my_crate::__fyrqo_export_tenant`. */
  maker: string
  options: string
}

/**
 * The Rust halves of the plugins, for a Rust build. A plugin without one runs on the TypeScript runtime only: a
 * warning names it, and the Rust server runs without it.
 */
export function rustPlugins(
  plugins: readonly Plugin[],
  crates: readonly Pick<CrateInfo, 'plugins'>[],
  warn: (message: string) => void,
): RustPlugin[] {
  const out: RustPlugin[] = []
  for (const p of plugins) {
    if (!p.rust) {
      warn(
        `plugin ${p.name} has no Rust half (\`rust\` in definePlugin): the Rust server runs without it`,
      )
      continue
    }
    const at = p.rust.plugin.lastIndexOf('::')
    const path = p.rust.plugin.slice(0, at)
    const fn = p.rust.plugin.slice(at + 2)
    const maker = `${path}::${EXPORT_WRAPPER_PREFIX}${fn}`
    const known = crates.some((c) => c.plugins?.includes(maker))
    if (!known)
      throw new Error(
        `[fyrqo] plugin ${p.name}: \`rust.plugin\` is ${p.rust.plugin}, and no linked crate has a #[fyrqo::plugin] fn by that path`,
      )
    const options = JSON.stringify(p.rust.options ?? null)
    if (options === undefined)
      throw new Error(`[fyrqo] plugin ${p.name}: \`rust.options\` must be JSON`)
    out.push({ name: p.name, maker, options })
  }
  return out
}
