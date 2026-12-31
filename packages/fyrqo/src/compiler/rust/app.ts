/**
 * Compiles a whole app (routes, layouts, boundaries, endpoints, hooks and every module they
 * import) into one Rust source file exposing `app() -> fyrqo::AppBuilder`.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { CHANNEL_PREFIX, CHANNELS_DIR, HOOKS_FILE, JOBS_DIR, ROUTES_DIR } from '#config/defaults'
import { type RouteLists, served } from '#config/paths'
import {
  ACTION,
  buildRules,
  ENDPOINT_METHODS,
  type FileRules,
  fileRoute,
  mergeRules,
  routeLevels,
  routeTargets,
} from '#router/rules'
import { type BoundaryFile, type RouteFile, scanRoutes } from '#router/scan'
import type { RouteRuleSet, RulesByPath } from '#spec'
import type { ReactiveLookup } from '../reactive-imports.ts'
import { Beside, type Staying } from './beside.ts'
import { BrowserHelpers } from './browser-helpers.ts'
import { limitCalls } from './channel-limits.ts'
import { codecsLine, codecWarnings, hooksCodecs, type RustCodec } from './codecs.ts'
import { crateHookPath } from './crate-hooks.ts'
import { declRust } from './decl-binding.ts'
import { driverLines, nativeHooks, type RustDriver } from './drivers.ts'
import { type Node, namesIn, rustStr } from './emit.ts'
import { Held, PortableError } from './errors.ts'
import { type RustCrate, wrappersOf } from './exports.ts'
import { nameModules } from './kind.ts'
import { emitModule, type ModuleScan, moduleKind, scanModule } from './module.ts'
import { type ProgramOptions, Programs } from './programs.ts'
import { schemaConstants } from './schema-constants.ts'
import { browserModules } from './top-level.ts'
import { writtenAny } from './untyped.ts'

export interface RustAppOptions {
  /** Build-time operation validators generated from the selected routes. */
  validators?: string
  idempotencyTtl?: number | undefined
  drivers?: readonly RustDriver[] | undefined
  /** Project root: island ids are paths relative to it. */
  root: string
  /** `src` directory (routes in `src/routes`, hooks in `src/hooks.ts`, unless named below). */
  srcDir: string
  /** The route files' folder. Default: `routes` in `srcDir`. */
  routesDir?: string
  /** The middleware module, with its extension. Default: `hooks.ts` in `srcDir`. */
  hooksFile?: string
  /** The realtime channels' folder. Default: `channels` in `srcDir`. */
  channelsDir?: string
  /** The jobs' folder. Default: `jobs` in `srcDir`. */
  jobsDir?: string
  /** `api.base`: the prefix every endpoint is served under. */
  apiBase?: string | undefined
  /** Generated modules which participate in ordinary endpoint compilation. */
  endpoints?: ReadonlyMap<string, string> | undefined
  /** `backend.routes`: the routes they leave out are not compiled. */
  routes?: RouteLists | undefined
  /** `rules` from the config, resolved: what a route prerenders depends on them too. */
  rules?: readonly RulesByPath[] | undefined
  /** Crates with `#[fyrqo::export]` functions, for `rust:` imports. */
  crates?: (RustCrate & { codecs?: RustCodec[] })[]
  /** The plugins' Rust halves (RFC 0031): each `#[fyrqo::plugin]` maker, and its options as JSON text. */
  plugins?: { maker: string; options: string }[]
  /** Cloudflare bindings by name → kind (`.fyrqo/cloudflare/bindings.json`), for `platform.env.X`. */
  bindings?: Record<string, string>
  /** The `ImageSource` of an image file (absolute path), as the TS build gives it on import. */
  image?: (file: string) => unknown
  /** Rewrites a module's source before it is translated (`i18n`: messages to compiled lookups). */
  transform?: (file: string, source: string) => string
  /** Says whether an imported hook uses reactive state, as for the TypeScript build: both find the same islands. */
  reactive?: ReactiveLookup
  /** A check next to a dev bundle, where `import.meta.env.DEV` is `true`. */
  dev?: boolean
  /** Keeps the code that Rust refuses as JavaScript, which runs beside the program. Without it, the build stops there. */
  beside?: boolean
  /** `backend.processes`: how many processes run it. */
  besideProcesses?: number | 'auto' | undefined
  /** Functions of another language that the server calls in a program beside it. */
  program?: ProgramOptions | undefined
}

export interface RustApp {
  /** One Rust file: `pub mod m_…` per module, plus `app()`. */
  code: string
  /** Source files compiled (for watching and cache keys). */
  files: string[]
  /** Islands the server can't render in Rust: they render in the browser only. */
  clientOnlyIslands: string[]
  /** Prerender pages the Rust build leaves to the server, with the reason. */
  prerenderSkipped: string[]
  /**
   * What of the app runs on the TypeScript runtime only (`cdn` in src/hooks.ts, a codec with no Rust half, an argument
   * of `console.log` that is not portable, a package that changes what a component gives it), for a warning.
   */
  tsOnly: string[]
  /** Each `any` that the app's compiled code writes, with its place and what to write instead, for a warning. */
  untyped: string[]
  /** What stays JavaScript beside the program. */
  staying?: Staying
  /** The modules of the other language's program whose functions the Rust code calls: `duo:lib/prices`. */
  called: string[]
  /** Those whose functions are compiled into the server. */
  inside: string[]
}

/** The JavaScript beside the program, in the folder of its binary. */
export const BESIDE_FILE = 'beside.js'

/** What tells the program of its JavaScript. Without a count the server decides how many processes it needs. */
function besideCall(processes: number | 'auto' | undefined): string {
  const count = typeof processes === 'number' ? `.beside_processes(${processes})` : ''
  return `.beside(${rustStr(BESIDE_FILE)})${count}`
}

const EXTENSIONS = ['', '.ts', '.tsx', '/index.ts', '/index.tsx']

/** A convention's modules (`src/channels`, `src/jobs`): `<name>.ts`, without declarations and tests, sorted. */
function conventionFiles(dir: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((f) => /^[a-z0-9][\w-]*\.ts$/i.test(f) && !f.endsWith('.d.ts') && !f.includes('.test.'))
    .sort()
    .map((f) => join(dir, f))
}

function resolveFile(from: string, spec: string): string | undefined {
  const base = resolve(dirname(from), spec)
  for (const ext of EXTENSIONS) {
    const f = base + ext
    if (existsSync(f) && statSync(f).isFile()) return f
  }
  return undefined
}

/** The file that `import 'pkg'` loads, when the package is there. */
function packageFile(from: string, spec: string): string | undefined {
  try {
    return Bun.resolveSync(spec, dirname(from))
  } catch {
    return undefined
  }
}

/** An endpoint inherits layout guards and hooks, but never executes a layout's loader, head or component. */
function retainLayoutHooks(m: ModuleScan): boolean {
  const used = new Set<string>()
  for (const name of ['guard', 'before', 'after']) {
    const local = m.exports.get(name)
    if (local) used.add(local)
  }
  if (!used.size) return false
  // Iteration also visits dependencies added while traversing each declaration.
  for (const name of used) {
    const decl = m.locals.get(name)
    if (decl) namesIn(decl.node, used)
  }
  for (const [name, { of }] of m.locals) if (!used.has(of?.name ?? name)) m.locals.delete(name)
  // One that names nothing stays for what it does (`import './setup'`), as the whole module's top level does.
  m.imports = m.imports.filter(
    ({ node }) =>
      node.specifiers.length === 0 ||
      node.specifiers.some((specifier: Node) => used.has(specifier.local.name)),
  )
  return true
}

export async function compileRustApp(options: RustAppOptions): Promise<RustApp> {
  const drivers = options.drivers ?? []
  const registration = driverLines(drivers, options.crates ?? [])
  const routesDir = options.routesDir ?? join(options.srcDir, ROUTES_DIR)
  const scan = await scanRoutes(routesDir, {
    apiBase: options.apiBase,
    routes: options.routes,
    endpoints: options.endpoints,
  })
  // A layout referenced only for an endpoint's rules contributes metadata. Its component,
  // browser imports and island code must never enter the native translation graph.
  const metadata = new Map<string, ModuleScan>()
  const hookLayouts = new Set<string>()
  const modules = new Map<string, ModuleScan>()
  const untyped: string[] = []
  const id = (file: string): string => relative(options.root, file).split('\\').join('/')
  const imports = new Map<ModuleScan, Map<string, ModuleScan>>()
  const resolveModule = (from: ModuleScan, spec: string) => {
    const linked = imports.get(from)?.get(spec)
    if (linked || !spec.startsWith('.')) return linked
    // An import of types alone loads nothing, but may name a class of a module that is there.
    const file = resolveFile(from.file, spec)
    return file === undefined ? undefined : modules.get(file)
  }
  const load = (file: string, hooksOnly = false): ModuleScan => {
    let m = modules.get(file)
    if (m) return m
    const raw = readFileSync(file, 'utf8')
    const source = file === hooksFile ? nativeHooks(file, raw, drivers) : raw
    m = scanModule(
      file,
      id(file),
      options.transform ? options.transform(file, source) : source,
      moduleKind(file, { hooks: hooksFile, channels: channelDir, jobs: jobDir }),
      options.reactive,
      options.beside,
    )
    if (hooksOnly) {
      if (!retainLayoutHooks(m)) {
        metadata.set(file, m)
        return m
      }
      hookLayouts.add(file)
    }
    modules.set(file, m)
    untyped.push(...writtenAny(m, raw))
    const linked = new Map<string, ModuleScan>()
    imports.set(m, linked)
    for (const imp of m.imports) {
      if (!imp.source.startsWith('.')) continue
      if (imp.node.importKind === 'type') continue
      const target = resolveFile(file, imp.source)
      if (target && /\.tsx?$/.test(target)) linked.set(imp.source, load(target))
    }
    return m
  }
  const hooksFile = options.hooksFile ?? join(options.srcDir, `${HOOKS_FILE}.ts`)
  const channelDir = options.channelsDir ?? join(options.srcDir, CHANNELS_DIR)
  const jobDir = options.jobsDir ?? join(options.srcDir, JOBS_DIR)
  for (const r of scan.routes) {
    if (r.page) load(r.page)
    if (r.endpoint) load(r.endpoint)
    for (const l of r.layouts) load(l)
    if (r.loading) load(r.loading)
    for (const b of [r.error, r.notFound])
      if (b) for (const file of [b.file, ...b.layouts]) load(file)
  }
  for (const f of scan.fallbacks)
    for (const b of [f.error, f.notFound])
      if (b) for (const file of [b.file, ...b.layouts]) load(file)
  if (existsSync(hooksFile)) load(hooksFile)
  // Realtime channels: src/channels/<name>.ts, without those the route lists leave out.
  const channelFiles = conventionFiles(channelDir).filter((f) =>
    served(options.routes, CHANNEL_PREFIX + basename(f, '.ts')),
  )
  for (const f of channelFiles) load(f)
  // Jobs: src/jobs/<name>.ts.
  const jobFiles = conventionFiles(jobDir)
  for (const f of jobFiles) load(f)
  // Visit these last so a layout also used by a page or error boundary is always compiled in full.
  for (const r of scan.routes)
    for (const file of r.ruleLayouts ?? []) if (!metadata.has(file)) load(file, true)
  nameModules([...modules.values()])
  const programs = options.program && (await Programs.of(options.program, modules.values()))

  /** The `.json` files that modules import. */
  const dataFiles = new Set<string>()
  const readFile = (from: ModuleScan, spec: string): unknown => {
    if (!/\.json$/i.test(spec)) return options.image?.(Bun.resolveSync(spec, dirname(from.file)))
    const file = Bun.resolveSync(spec, dirname(from.file))
    dataFiles.add(file)
    try {
      return JSON.parse(readFileSync(file, 'utf8'))
    } catch (e) {
      throw new Error(`${file}: ${e instanceof Error ? e.message : e}`)
    }
  }

  const clientOnlyIslands: string[] = []
  const tsOnly: string[] = []
  const rustExports = options.crates ? wrappersOf(options.crates) : undefined
  const beside = options.beside ? new Beside(resolveModule) : undefined
  const parts: string[] = ['// Generated by fyrqo from TypeScript. Do not edit.\n']
  // `codecs` in src/hooks.ts (RFC 0031 §6): the crates' codecs serve their types; the others are TS-only.
  const listed = hooksCodecs(modules.get(hooksFile), resolveModule)
  const browser = browserModules(modules.values(), resolveModule)
  const descriptors = schemaConstants(modules.values(), resolveModule)
  const rustCodecs = (options.crates ?? []).flatMap((c) => c.codecs ?? [])
  const helpers = new BrowserHelpers(beside !== undefined)
  const emit = (m: ModuleScan): string =>
    emitModule(m, {
      ...(beside ? { beside } : {}),
      resolve: resolveModule,
      browser,
      helpers,
      schemaConstants: descriptors,
      clientOnlyIslands,
      tsOnly,
      file: readFile,
      ...(rustExports ? { rustExports } : {}),
      ...(programs ? { programs } : {}),
      ...(options.bindings ? { bindings: options.bindings } : {}),
      ...(listed ? { codecs: true } : {}),
      ...(options.dev ? { dev: true } : {}),
      isStyle: (from, spec) => packageFile(from.file, spec)?.endsWith('.css') === true,
    })

  // What stays JavaScript in one module changes the code that calls it in others: until nothing more is found.
  let compiled: string[]
  do {
    beside?.round()
    helpers.clear()
    clientOnlyIslands.length = 0
    tsOnly.length = 0
    const held = new Held(beside !== undefined)
    compiled = [...modules.values()].map((m) => {
      try {
        return emit(m)
      } catch (error) {
        held.hold(beside && error instanceof PortableError ? beside.stop(error) : error)
        return ''
      }
    })
    // What was found since may be what the code that failed has to know.
    if (!beside?.changed) held.release()
    if (!beside?.changed) beside?.settle([...modules.values()], compiled.join('\n'))
  } while (beside?.changed)
  helpers.check(compiled)
  parts.push(...compiled)
  const staying = beside?.result([...modules.values()], compiled.join('\n'))
  const called = programs?.used(compiled.join('\n')) ?? []
  const inside = programs?.inside(compiled.join('\n')) ?? []
  parts.push(...((await programs?.libraries(inside)) ?? []))

  const mod = (file: string): ModuleScan => modules.get(file) as ModuleScan
  // The loaders of a page and its layouts run at the same time.
  for (const { page, layouts } of beside ? scan.routes : [])
    if (page)
      beside?.checkTogether(
        [...layouts, page].flatMap((file) => {
          const scan = mod(file)
          const name = scan.exports.get('loader')
          return name === undefined ? [] : [{ scan, name }]
        }),
      )
  const exportFn = (m: ModuleScan, name: string): string | undefined => {
    const local = m.exports.get(name)
    const d = local ? m.locals.get(local) : undefined
    return d ? `${m.rust}::${declRust(d)}` : undefined
  }
  const renderOf = (m: ModuleScan): string => {
    const f = exportFn(m, 'default')
    if (!f) throw new Error(`${m.file}: needs a default export (the component)`)
    return `fyrqo::app::render_fn(${f})`
  }
  const headOf = (m: ModuleScan): string => {
    const local = m.exports.get('head')
    const d = local ? m.locals.get(local) : undefined
    if (!d) return 'None'
    const f = `${m.rust}::${declRust(d)}`
    return d.kind === 'fn'
      ? `Some(fyrqo::app::head_fn(|v| Ok(${f}(v)?)))`
      : `Some(fyrqo::app::head_fn(|_v| Ok(${f}()?.clone())))`
  }
  /** A module's `before` or `after` hooks, as the runtime takes them. */
  const hooksOf = (m: ModuleScan, which: 'before' | 'after'): string[] =>
    (m.options[which] ?? []).map((h) => {
      const d = m.locals.get(h.name)
      // A local function, or a crate's `#[fyrqo::before]`/`#[fyrqo::after]` one, called as it is.
      const f = d
        ? `${m.rust}::${declRust(d)}`
        : (crateHookPath(m, h.name, rustExports) ?? `${m.rust}::${h.name}`)
      const made = which === 'before' ? `fyrqo::app::before_fn(${f})` : `fyrqo::app::after_fn(${f})`
      return h.background ? `fyrqo::app::background_${which}(${made})` : made
    })
  /** A method's handler, with its own `route({ before, after })` hooks around it. */
  const methodHandler = (m: ModuleScan, method: string, f: string): string => {
    const local = m.exports.get(method) ?? method
    const hooks = m.options.methods?.[local]
    const handler = `fyrqo::app::handler_fn(${f})`
    if (!hooks?.before && !hooks?.after) return handler
    const list = (which: 'before' | 'after') =>
      hooksOf({ ...m, options: { [which]: hooks[which] ?? [] } }, which).join(', ')
    return `fyrqo::app::with_hooks(${handler}, vec![${list('before')}], vec![${list('after')}])`
  }
  /** `v.before = vec![…]; v.after = vec![…];` for a page or endpoint, or nothing. */
  const hookLines = (m: ModuleScan, v: string): string[] =>
    (['before', 'after'] as const)
      .filter((w) => hooksOf(m, w).length > 0)
      .map((w) => `${v}.${w} = vec![${hooksOf(m, w).join(', ')}];`)
  const loadOf = (m: ModuleScan, name: 'loader' | 'action' | 'guard'): string => {
    const f = exportFn(m, name)
    return f ? `Some(fyrqo::app::load_fn(${f}))` : 'None'
  }
  /**
   * `p.idempotent = …;` from `export const idempotent`, or nothing. (`rateLimit`, `revalidate` and `cache` are route
   * rules: they reach the runtime in the route's `rules`.)
   */
  const idempotentOf = (m: ModuleScan, v: string): string[] => {
    const i =
      m.options.idempotent === null ? (options.idempotencyTtl ?? null) : m.options.idempotent
    return i === undefined
      ? []
      : [
          `${v}.idempotent = Some(${i === null ? 'fyrqo::defaults::IDEMPOTENCY_TTL' : `${Math.floor(i)}u64`});`,
        ]
  }
  const page = (file: string): string => {
    const m = mod(file)
    const lines = [
      `let mut p = fyrqo::PageModule::new(${renderOf(m)});`,
      `p.load = ${loadOf(m, 'loader')};`,
      `p.guard = ${loadOf(m, 'guard')};`,
      ...hookLines(m, 'p'),
    ]
    lines.push(
      `p.action = ${loadOf(m, 'action')};`,
      `p.head = ${headOf(m)};`,
      ...idempotentOf(m, 'p'),
    )
    if (m.options.prerender) lines.push('p.prerender = true;')
    if (m.options.search) lines.push('p.search = true;')
    if (m.clientOnly) {
      const name = m.exports.get('default') ?? 'default'
      lines.push(
        'p.ssr = false;',
        `p.client = Some((${rustStr(m.id)}.to_string(), ${rustStr(name)}.to_string()));`,
      )
    }
    return `{ ${lines.join(' ')} p }`
  }
  // Each layout and each error page is made once, as its module is in TypeScript: an error page asks the guards and
  // hooks of its layouts only when the route did not, so both must have the same ones.
  const layouts = new Map<string, string>()
  const boundaries = new Map<string, string>()
  const shared = (made: Map<string, string>, list: string, file: string, make: () => string) => {
    if (!made.has(file)) made.set(file, make())
    return `${list}[${[...made.keys()].indexOf(file)}].clone()`
  }
  const layout = (file: string): string => shared(layouts, 'layouts', file, () => layoutOf(file))
  const layoutOf = (file: string): string => {
    const m = mod(file)
    const view = hookLayouts.has(file)
      ? 'render: std::sync::Arc::new(|_, _| Box::pin(async { Err(fyrqo::other("Endpoint layouts cannot render")) })), load: None, head: None'
      : `render: ${renderOf(m)}, load: ${loadOf(m, 'loader')}, head: ${headOf(m)}`
    return `std::sync::Arc::new(fyrqo::LayoutModule { ${view}, guard: ${loadOf(m, 'guard')}, before: vec![${hooksOf(m, 'before').join(', ')}], after: vec![${hooksOf(m, 'after').join(', ')}] })`
  }
  const boundary = (b: BoundaryFile): string =>
    shared(
      boundaries,
      'boundaries',
      b.file,
      () =>
        `std::sync::Arc::new(fyrqo::Boundary { page: ${page(b.file)}, layouts: vec![${b.layouts.map(layout).join(', ')}] })`,
    )
  const endpoint = (file: string): string => {
    const m = mod(file)
    const lines = [
      'let mut e = fyrqo::EndpointModule::default();',
      `e.guard = ${loadOf(m, 'guard')};`,
      ...hookLines(m, 'e'),
      ...idempotentOf(m, 'e'),
    ]
    for (const method of ENDPOINT_METHODS) {
      const f = exportFn(m, method)
      if (f)
        lines.push(
          `e.handlers.insert(${rustStr(method)}.to_string(), ${methodHandler(m, method, f)});`,
        )
    }
    return `{ ${lines.join(' ')} e }`
  }

  /** What a module says of the route rules: `export const rules`, the shorthands, its methods' `route({ rules })`. */
  const fileRules = (file: string): FileRules => {
    let m = modules.get(file) ?? metadata.get(file)
    if (!m) {
      const source = readFileSync(file, 'utf8')
      m = scanModule(file, id(file), options.transform?.(file, source) ?? source)
      metadata.set(file, m)
    }
    const o = m.options
    // A page's `action` is the method of a POST to it.
    const methods = [...ENDPOINT_METHODS, ACTION]
      .filter((x) => m.exports.has(x))
      .map((x) => [x, o.methods?.[m.exports.get(x) ?? x]?.rules])
    return {
      exports: {
        ...(o.rules ? { rules: o.rules } : {}),
        ...(o.cache !== undefined ? { cache: o.cache } : {}),
        ...(o.rateLimit ? { rateLimit: o.rateLimit } : {}),
        ...(o.revalidate ? { revalidate: o.revalidate } : {}),
        ...(o.prerender !== undefined ? { prerender: o.prerender } : {}),
      },
      methods: Object.fromEntries(methods),
    }
  }
  const ruleRoute = (r: RouteFile) => fileRoute(r, routesDir, fileRules)
  /** The rules of a route as the build resolved them (layouts, the route, each method). A folder: those of a page in it. */
  const ruleSetOf = (r: Parameters<typeof fileRoute>[0], folder = false): string | undefined => {
    const { route, method } = fileRoute(r, routesDir, fileRules)
    const methods: RouteRuleSet['methods'] = {}
    const set: RouteRuleSet = { methods }
    for (const target of folder ? ['page'] : routeTargets(route)) {
      const rules = mergeRules(routeLevels(route, target, method))
      if (Object.keys(rules.from).length === 0) continue
      if (target === 'page') set.page = rules
      else if (target === ACTION) set.action = rules
      else methods[target] = rules
    }
    if (!set.page && !set.action && Object.keys(methods).length === 0) return undefined
    return `fyrqo::app::rule_set(${rustStr(JSON.stringify(set))})`
  }

  const routes = scan.routes.map((r) => {
    const rules = ruleSetOf(r)
    const lines = [
      `let mut r = fyrqo::Route::new(${rustStr(r.pattern)});`,
      `r.id = ${rustStr(r.id)}.to_string();`,
      ...(rules ? [`r.rules = ${rules};`] : []),
    ]
    if (r.page) lines.push(`r.page = Some(${page(r.page)});`)
    if (r.endpoint) lines.push(`r.endpoint = Some(${endpoint(r.endpoint)});`)
    const layouts = r.ruleLayouts?.filter((file) => modules.has(file)) ?? r.layouts
    lines.push(`r.layouts = vec![${layouts.map(layout).join(', ')}];`)
    if (r.loading) lines.push(`r.loading = Some(${renderOf(mod(r.loading))});`)
    if (r.error) lines.push(`r.error = Some(${boundary(r.error)});`)
    if (r.notFound) lines.push(`r.not_found = Some(${boundary(r.notFound)});`)
    return `    { ${lines.join(' ')} r }`
  })
  const fallbacks = scan.fallbacks.map((f) => {
    const [error, notFound] = [f.error, f.notFound].map((b) =>
      b ? `Some(${boundary(b)})` : 'None',
    )
    const pages = `fyrqo::Fallback { pattern: ${rustStr(f.pattern)}.to_string(), error: ${error}, not_found: ${notFound} }`
    return `    (${rustStr(f.id)}, ${ruleSetOf(f, true) ?? 'fyrqo::app::rule_set("{}")'}, ${pages})`
  })
  // Static pages to prerender (the same rules as the TS build's prerender step).
  const prerender: string[] = []
  const skipped: string[] = []
  for (const r of scan.routes) {
    const m = r.page ? mod(r.page) : undefined
    // The page's rules: `export const prerender`, a layout's or the config's `rules`.
    const { route, method } = ruleRoute(r)
    const rules = m ? buildRules(route, 'page', options.rules, method) : undefined
    if (!m || !rules?.prerender) continue
    if (m.exports.has('action'))
      skipped.push(`${r.pattern} has an \`action\` (form posts need the server)`)
    else if (rules.revalidate !== undefined)
      skipped.push(`${r.pattern} has \`revalidate\` (its built copy starts the cache)`)
    // A dynamic page's `entries()` run at build time: `fyrqo build` renders them with the binary.
    else if (!r.pattern.includes('[')) prerender.push(r.pattern)
  }
  const hooks = modules.get(hooksFile)
  const handle = hooks ? exportFn(hooks, 'handle') : undefined
  // `before` and `after` in `src/hooks.ts`: around every route.
  const globalHooks = hooks
    ? [
        ...hooksOf(hooks, 'before').map((h) => `  b = b.before(${h});\n`),
        ...hooksOf(hooks, 'after').map((h) => `  b = b.after(${h});\n`),
      ].join('')
    : ''
  /** A hook of `src/hooks.ts` taking one value (`handleError`, `audit`…), async or not. */
  const valueHook = (name: string, method: string): string => {
    const fn = hooks ? exportFn(hooks, name) : undefined
    if (!hooks || !fn) return ''
    const isAsync = hooks.locals.get(hooks.exports.get(name) ?? '')?.async === true
    return `  b = b.${method}(fyrqo::app::error_fn(|v| async move { Ok(${fn}(v)${isAsync ? '.await' : ''}?) }));\n`
  }
  /** One that gets a context as well: the request's, or for `ready`, `onStart` and `onStop` one that holds the stores. */
  const contextHook = (name: string, method: string): string => {
    const fn = hooks ? exportFn(hooks, name) : undefined
    return fn
      ? `  b = b.${method}(fyrqo::jobs::job_fn(|c, v| async move { Ok(${fn}(c, v).await?) }));\n`
      : ''
  }
  const errorHook = contextHook('handleError', 'on_error_ctx')
  // `ctx.audit` events, `security.report`'s change reports, and `init`, run once before the first request.
  const auditHook = valueHook('audit', 'audit')
  const securityHook = valueHook('securityReport', 'security_report')
  const initHook = valueHook('init', 'init')
  const channels = channelFiles.map((f) => {
    const m = mod(f)
    const name = basename(f, '.ts')
    const handlers = [...m.exports.keys()]
      .map((e) => [e, exportFn(m, e)] as const)
      .filter(
        ([e, fn]) =>
          fn &&
          e !== 'contract' &&
          m.locals.get(m.exports.get(e) as string)?.kind === 'fn' &&
          // A hook is no event handler: it has a hook's signature.
          !m.options.before?.some((h) => h.name === m.exports.get(e)),
      )
      .map(([e, fn]) => `.handler(${rustStr(e)}, fyrqo::realtime::handler_fn(${fn}))`)
    const before = hooksOf(m, 'before').map((h) => `.before(${h})`)
    return `  b = b.channel(fyrqo::realtime::Channel::new(${rustStr(name)})${handlers.join('')}${before.join('')}${limitCalls(m.options)});\n`
  })
  const jobs = jobFiles.map((f) => {
    const run = exportFn(mod(f), 'default')
    if (!run)
      throw new Error(
        `${f}: its default export must be a job: export default job({ run(ctx, payload) { … } })`,
      )
    return `  b = b.job(${rustStr(basename(f, '.ts'))}, fyrqo::jobs::job_fn(${run}));\n`
  })
  // The plugins' Rust halves, in the config's order, each made with its options.
  const plugins = (options.plugins ?? [])
    .map(
      (p) =>
        `  b = b.made_plugin(${p.maker}(fyrqo::serde_json::from_str(${rustStr(p.options)}).unwrap_or_default()));\n`,
    )
    .join('')
  // `onStart`, `onStop` (RFC 0031 §5) and `ready` in src/hooks.ts: run with `{ env }` and the app's stores.
  const lifecycleHooks =
    contextHook('onStart', 'on_start_ctx') +
    contextHook('onStop', 'on_stop_ctx') +
    contextHook('ready', 'ready_ctx')
  const loading = scan.loading.map((l) => `    (${rustStr(l.pattern)}, ${renderOf(mod(l.file))})`)

  const rustList = (made: Map<string, string>) =>
    [...made.values()].map((v) => `    ${v}`).join(',\n')

  parts.push(`type Layouts = Vec<std::sync::Arc<fyrqo::LayoutModule>>;
type Boundaries = Vec<std::sync::Arc<fyrqo::Boundary>>;

/// The layouts, each once: routes and error pages share them.
#[allow(clippy::all)]
fn layouts() -> Layouts {
  vec![
${rustList(layouts)}
  ]
}

/// The error pages, each once.
#[allow(clippy::all, unused_variables)]
fn boundaries(layouts: &Layouts) -> Boundaries {
  vec![
${rustList(boundaries)}
  ]
}

/// Every route, as \`fyrqo build\` found them in src/routes.
#[allow(clippy::all, unused_variables)]
fn routes(layouts: &Layouts, boundaries: &Boundaries) -> Vec<fyrqo::Route> {
  vec![
${routes.join(',\n')}
  ]
}

/// Error pages for URLs that match no route.
#[allow(clippy::all, unused_variables)]
fn fallbacks(boundaries: &Boundaries) -> Vec<(&'static str, fyrqo::spec::RouteRuleSet, fyrqo::Fallback)> {
  vec![
${fallbacks.join(',\n')}
  ]
}

/// \`+loading\` pages by folder pattern (deepest first), for the client router.
#[allow(clippy::all, dead_code)]
pub fn loading() -> Vec<(&'static str, fyrqo::app::RenderFn)> {
  vec![
${loading.join(',\n')}
  ]
}

/// The static pages \`app prerender\` writes (\`export const prerender = true\`). \`fyrqo build\`
/// renders these and the \`entries()\` of dynamic ones with \`app render\` instead.
pub const PRERENDER: &[&str] = &[${prerender.map(rustStr).join(', ')}];

/// The app: add the client manifest and options, then \`.build()\`.
pub fn app() -> fyrqo::AppBuilder {
  let mut b = fyrqo::App::builder()${options.validators ? '.validators(validators::RULES)' : ''}${staying ? besideCall(options.besideProcesses) : ''}${programs && called.length ? programs.builder(staying?.sources.values() ?? []) : ''};
  let layouts = layouts();
  let boundaries = boundaries(&layouts);
  for r in routes(&layouts, &boundaries) {
    b = b.route(r);
  }
  for (id, rules, f) in fallbacks(&boundaries) {
    b = b.folder(id, rules, f);
  }
${handle ? `  b = b.hooks(fyrqo::app::hook_fn(${handle}));\n` : ''}${registration}${plugins}${listed ? codecsLine(rustCodecs) : ''}${globalHooks}${errorHook}${auditHook}${securityHook}${initHook}${lifecycleHooks}${channels.join('')}${jobs.join('')}  b
}
`)
  return {
    code: parts.join('\n') + (options.validators ?? ''),
    files: [...modules.keys(), ...metadata.keys(), ...dataFiles],
    clientOnlyIslands,
    prerenderSkipped: skipped,
    tsOnly: [
      ...(hooks?.options.cdn
        ? ['`cdn` in src/hooks.ts: the custom CDN purge runs only on the TypeScript runtime']
        : []),
      ...(listed ? codecWarnings(listed, rustCodecs) : []),
      ...tsOnly,
      ...(beside?.warnings ?? []),
    ],
    untyped,
    ...(staying ? { staying } : {}),
    called,
    inside,
  }
}
