/**
 * What an app's modules have when they run and the Rust build does not see. It reads a file without running it, so
 * hooks that come from a spread or a constant are none to it, and the server would answer without them.
 */
import { readFileSync } from 'node:fs'
import { type ModuleKind, type ModuleScan, PortableError, scanModule } from '#compiler/rust'
import type { ChannelModule } from '#realtime'
import type { RouteDef } from '#router'
import { ACTION, ENDPOINT_METHODS, parseRules } from '#router/rules'
import type { ScanResult } from '#router/scan'

/** The options of a `route()` that the Rust build reads from the source. The others reach it in `operations.json`. */
const OF_ROUTE = ['before', 'after', 'rules'] as const
/** Those that it reads from the exports of a file. */
const OF_FILE = [...OF_ROUTE, 'rateLimit', 'connections'] as const

type Option = (typeof OF_FILE)[number]
type Options = Partial<Record<Option, unknown>>

/** The source as the Rust build reads it, or `undefined` for one that it stops at itself, and says why. */
function scanned(file: string, kind: ModuleKind): ModuleScan | undefined {
  try {
    return scanModule(file, file, readFileSync(file, 'utf8'), kind, undefined, true)
  } catch (e) {
    if (e instanceof PortableError) return undefined
    throw e
  }
}

const sizeOf = (value: unknown): number =>
  Array.isArray(value) ? value.length : value === undefined ? 0 : 1

/**
 * Whether the source says what the module has. Hooks are compared by their number: they have no name once they are
 * bundled, and the compiler stops at a list that something else in its file changes.
 */
function agrees(key: Option, has: unknown, read: unknown): boolean {
  if (key === 'before' || key === 'after') return sizeOf(has) === sizeOf(read)
  // A channel's `rateLimit` or `connections` may also be a handler of that name.
  if (typeof has === 'function') return true
  if (key !== 'rules' || has === undefined || read === undefined) return Bun.deepEquals(has, read)
  return Bun.deepEquals(parseRules(has, 'rules'), read)
}

const differing = (keys: readonly Option[], has: object, read: Options | undefined): string[] =>
  keys.filter((key) => !agrees(key, Reflect.get(has, key), read?.[key]))

/** The options of the method `name` of a module that its handler has, and not as the source says them. */
function unreadOptions(handler: unknown, scan: ModuleScan, name: string): string[] {
  const spec: unknown = typeof handler === 'function' ? Reflect.get(handler, 'openapi') : undefined
  const local = scan.exports.get(name) ?? name
  // A `runtime()` pair names the Rust that runs in its place.
  if (typeof spec !== 'object' || spec === null || scan.locals.get(local)?.kind === 'rust')
    return []
  return differing(OF_ROUTE, spec, scan.options.methods?.[local])
}

const quoted = (names: readonly string[]): string => names.map((n) => `\`${n}\``).join(', ')

/** A module of the app as it runs, and its file. */
interface Loaded {
  mod: object
  file: string
  kind: ModuleKind
  /** Its handlers that `route()` can make. */
  methods: readonly string[]
  /** What a message calls it. */
  label: string
}

/** The modules of the routes that have hooks or rules, each once. */
function routeModules(routes: readonly RouteDef[], files: ScanResult['routes']): Loaded[] {
  const of = new Map(files.map((f) => [f.id, f]))
  const all = routes.flatMap((route): Loaded[] => {
    const { id, pattern: label, page, endpoint } = route
    const file = of.get(id)
    const layouts = (route.ruleLayouts ?? route.layouts).flatMap((mod, i): Loaded[] => {
      const at = (file?.ruleLayouts ?? file?.layouts)?.[i]
      const name = route.layoutIds?.[i] ?? label
      return at ? [{ mod, file: at, kind: 'layout', methods: [], label: name }] : []
    })
    return [
      ...layouts,
      ...(endpoint && file?.endpoint
        ? [
            {
              mod: endpoint,
              file: file.endpoint,
              kind: 'endpoint',
              methods: ENDPOINT_METHODS,
              label,
            } as const,
          ]
        : []),
      ...(page && file?.page
        ? [{ mod: page, file: file.page, kind: 'page', methods: [ACTION], label } as const]
        : []),
    ]
  })
  return [...new Map(all.map((m) => [m.file, m])).values()]
}

/** The hooks, rules and limits that the Rust build misses or reads otherwise, each with where it is. */
function unreadHooks(modules: readonly Loaded[]): string[] {
  return modules.flatMap(({ mod, file, kind, methods, label }) => {
    const scan = scanned(file, kind)
    if (!scan) return []
    const line = (of: string, unread: string[]): string[] =>
      unread.length > 0 ? [`${of}: ${quoted(unread)}`] : []
    return [
      ...line(label, differing(OF_FILE, mod, scan.options)),
      ...methods.flatMap((name) =>
        line(`${name} ${label}`, unreadOptions(Reflect.get(mod, name), scan, name)),
      ),
    ]
  })
}

/** The functions of channels that the Rust build misses: `join` made by another function, for one. */
function unreadHandlers(
  channels: Readonly<Record<string, ChannelModule>>,
  files: readonly { name: string; file: string }[],
): string[] {
  return files.flatMap(({ name, file }) => {
    const mod = channels[name]
    const scan = mod && scanned(file, 'channel')
    if (!mod || !scan) return []
    const hooks: readonly unknown[] = mod.before ?? []
    const unread = Object.keys(mod).filter((key) => {
      const kind = scan.locals.get(scan.exports.get(key) ?? key)?.kind
      const read = kind === 'fn' || kind === 'rust'
      return typeof mod[key] === 'function' && !hooks.includes(mod[key]) && !read
    })
    return unread.length > 0 ? [`channel ${name}: ${quoted(unread)}`] : []
  })
}

/** Why the Rust build stops at an app whose checks it would leave out, or `undefined`. */
export function unreadChecks(
  app: {
    routes: readonly RouteDef[]
    channels: Readonly<Record<string, ChannelModule>>
    hooks: object | undefined
  },
  files: {
    routes: ScanResult['routes']
    channels: readonly { name: string; file: string }[]
    hooks: string | undefined
  },
): string | undefined {
  const channels = files.channels.flatMap(({ name, file }): Loaded[] => {
    const mod = app.channels[name]
    return mod ? [{ mod, file, kind: 'channel', methods: [], label: `channel ${name}` }] : []
  })
  const middleware: Loaded[] =
    app.hooks && files.hooks
      ? [{ mod: app.hooks, file: files.hooks, kind: 'hooks', methods: [], label: 'the hooks file' }]
      : []
  const hooks = unreadHooks([...routeModules(app.routes, files.routes), ...middleware, ...channels])
  const handlers = unreadHandlers(app.channels, files.channels)
  const list = (lines: string[]): string => lines.map((line) => `  ${line}`).join('\n')
  const said = [
    hooks.length > 0 &&
      `The Rust build reads hooks, rules and limits where they are written. Write them in the \`route()\` itself, \`route({ before: [auth], … }, …)\`, not in a constant, a spread or a contract, or export them from the file, and let no other code change them:\n${list(hooks)}`,
    handlers.length > 0 &&
      `The Rust build reads the handlers of a channel by their names. Write each as a function of its file, \`export function join(conn) { … }\`:\n${list(handlers)}`,
  ].filter((text) => text !== false)
  return said.length > 0 ? said.join('\n') : undefined
}
