/** Custom elements in server code: the server sends the tag, and only a browser has use for its class. */
import { readFileSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import { parseSync } from 'oxc-parser'
import { jsLiteral } from '#compiler'
import { isRecord } from '#config/guards'
import { display } from './boundary.ts'

const NAMES = '(customElements|document|window|CSSStyleSheet|HTML\\w*Element)'
/** What only browsers have, and modules of custom elements use while they load. */
export const BROWSER_GLOBAL = new RegExp(`^${NAMES}$`)
const MENTIONS = new RegExp(`\\b${NAMES}\\b`)
/** `globalThis.customElements ??= …`, as Lit's files for servers have it. */
const BROUGHT = new RegExp(`\\.${NAMES}\\s*(?:\\?\\?|\\|\\|)?=(?![=>])`, 'g')

/** The names a module's own statements and imports declare. */
function declared(body: readonly unknown[]): Set<string> {
  const names = new Set<string>()
  const add = (id: unknown): void => {
    if (isRecord(id) && typeof id.name === 'string') names.add(id.name)
  }
  for (const statement of body) {
    if (!isRecord(statement)) continue
    const node = isRecord(statement.declaration) ? statement.declaration : statement
    add(node.id)
    for (const list of [node.declarations, node.specifiers])
      if (Array.isArray(list))
        for (const item of list) if (isRecord(item)) add(item.id ?? item.local)
  }
  return names
}

/** What is sure to run when `node` does. A function, and code behind a condition, may not run. */
function runs(node: Record<string, unknown>): unknown[] {
  // Types are erased; `x as T` and the like run `x`.
  if (String(node.type).startsWith('TS')) return [node.expression]
  switch (node.type) {
    case 'ArrowFunctionExpression':
    case 'DoWhileStatement':
    case 'ExportAllDeclaration':
    case 'ForInStatement':
    case 'ForOfStatement':
    case 'ForStatement':
    case 'FunctionDeclaration':
    case 'FunctionExpression':
    case 'ImportDeclaration':
    case 'SwitchStatement':
    case 'TryStatement':
    case 'WhileStatement':
      return []
    case 'ConditionalExpression':
    case 'IfStatement':
      return [node.test]
    case 'LogicalExpression':
      return [node.left]
    case 'UnaryExpression':
      return node.operator === 'typeof' ? [] : [node.argument]
    case 'MemberExpression':
      return [node.object, node.computed && node.property]
    case 'Property':
      return [node.computed && node.key, node.value]
    case 'VariableDeclarator':
      return [node.init]
    // `export { Shim as HTMLElement }` reads nothing: the names are the module's own.
    case 'ExportNamedDeclaration':
      return [node.declaration]
    case 'ClassDeclaration':
    case 'ClassExpression':
      return [node.superClass, node.decorators, node.body]
    case 'AccessorProperty':
    case 'MethodDefinition':
    case 'PropertyDefinition':
      return [node.decorators, node.computed && node.key, node.static && node.value]
    case 'CallExpression': {
      // `(() => { … })()` runs at once.
      const { callee } = node
      const called = isRecord(callee) && isRecord(callee.expression) ? callee.expression : callee
      return isRecord(called) && /^(Arrow)?FunctionExpression$/.test(String(called.type))
        ? [called.body, node.arguments]
        : [callee, node.arguments]
    }
    default:
      return Object.values(node)
  }
}

/** The globals of browsers that a module with these statements is sure to read as it loads. */
function browserGlobals(body: readonly unknown[]): Set<string> {
  const own = declared(body)
  const found = new Set<string>()
  const queue = [...body]
  for (const node of queue) {
    if (Array.isArray(node)) for (const item of node) queue.push(item)
    if (!isRecord(node)) continue
    if (node.type !== 'Identifier') {
      if (typeof node.type === 'string') queue.push(...runs(node))
    } else if (
      typeof node.name === 'string' &&
      BROWSER_GLOBAL.test(node.name) &&
      !own.has(node.name)
    )
      found.add(node.name)
  }
  return found
}

/** The file `path` names in `importer`, if there is one (the bundler says so when there is not). */
function imported(path: string, importer: string): string | undefined {
  try {
    return Bun.resolveSync(path, dirname(importer))
  } catch {
    return undefined
  }
}

/** The modules that the one in `file` imports as it loads. The bundler reports the ones there are none for. */
function scanImports(file: string, source: string): string[] {
  const loader = /\.[cm]?ts$/.test(file) ? 'ts' : /\.tsx$/.test(file) ? 'tsx' : 'jsx'
  try {
    return new Bun.Transpiler({ loader })
      .scanImports(source)
      .filter((i) => i.kind === 'import-statement')
      .map((i) => i.path)
  } catch {
    // Not valid code: the bundler says where.
    return []
  }
}

/** What matters here of one module. */
interface Loaded {
  time: number
  imports: string[]
  /** It has to do with custom elements. */
  elements: boolean
  /** The globals of browsers it needs to load, and the ones it sets. */
  needs: Set<string>
  brings: string[]
}
const loaded = new Map<string, Loaded>()

function load(file: string): Loaded {
  const time = statSync(file).mtimeMs
  const known = loaded.get(file)
  if (known?.time === time) return known
  const source = readFileSync(file, 'utf8')
  const result = {
    time,
    imports: scanImports(file, source),
    elements: source.includes('customElements'),
    needs: browserGlobals(MENTIONS.test(source) ? parseSync(file, source).program.body : []),
    brings: [...source.matchAll(BROUGHT)].flatMap(([, name]) => name ?? []),
  }
  loaded.set(file, result)
  return result
}

/**
 * The style sheets of the module at `entry`, when it is one that defines custom elements and cannot load on a server.
 * `undefined` for every other module.
 */
function browserStyles(entry: string): string[] | undefined {
  const modules = new Map<string, Loaded>()
  const styles = new Set<string>()
  // Depth first, as modules run: the order of the style sheets.
  const visit = (file: string): void => {
    if (file.endsWith('.css')) styles.add(file)
    if (!/\.[cm]?[jt]sx?$/.test(file) || modules.has(file)) return
    const module = load(file)
    modules.set(file, module)
    for (const path of module.imports) {
      const next = imported(path, file)
      if (next) visit(next)
    }
  }
  visit(entry)
  const all = [...modules.values()]
  const brought = new Set(all.flatMap((m) => m.brings))
  const stops = all.some((m) => [...m.needs].some((name) => !brought.has(name)))
  return stops && all.some((m) => m.elements) ? [...styles] : undefined
}

const BARE_IMPORT = /\bimport\s*['"]/

/** The custom elements a server bundle leaves to the browser. */
export interface BrowserElements {
  /**
   * The source of an app's module for the server, without `import './price-tag.js'` of a module that defines custom
   * elements and cannot load there. Its style sheets stay.
   */
  source: (file: string, source: string) => string
  /** Warns about the ones the browser does not get either. `client`: the files of the browser build. */
  check: (client: ReadonlySet<string>) => void
}

export function browserElements(root: string): BrowserElements {
  /** Each module left out, and who imports it. */
  const left = new Map<string, string[]>()
  return {
    source(file, source) {
      if (!BARE_IMPORT.test(source)) return source
      let out = ''
      let done = 0
      for (const item of parseSync(file, source).module.staticImports) {
        if (item.entries.length > 0) continue
        const element = imported(item.moduleRequest.value, file)
        const styles = element && browserStyles(element)
        if (!element || !styles) continue
        left.set(element, [...(left.get(element) ?? []), file])
        // The lines after it keep their numbers.
        const lines = source.slice(item.start, item.end).replace(/[^\n]/g, '')
        out += `${source.slice(done, item.start)}${styles.map((css) => `import ${jsLiteral(css)};`).join('')}${lines}`
        done = item.end
      }
      return out + source.slice(done)
    },
    check(client) {
      // A package can have another file for browsers, so the browser may have only the importer.
      for (const [element, importers] of left)
        if (![element, ...importers].some((file) => client.has(file)))
          console.warn(
            `  [fyrqo] The browser never gets ${display(root, element)}, which defines a custom element: only server code imports it (${importers.map((file) => display(root, file)).join(', ')}). Name the tag in \`elements\` (fyrqo.config.ts), or import it in an island.`,
          )
    },
  }
}
