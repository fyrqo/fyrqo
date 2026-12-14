/**
 * Compiles a whole app (routes, layouts, boundaries, endpoints, hooks and every module they
 * import) into one Rust source file exposing `app() -> fyrqo::AppBuilder`.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { CHANNELS_DIR, HOOKS_FILE, JOBS_DIR, ROUTES_DIR } from '#config/defaults'
import type { RouteLists } from '#config/paths'
import { type BoundaryFile, scanRoutes } from '#router/scan'
import { rustStr } from './emit.ts'
import {
  crateHookPath,
  declRust,
  emitModule,
  type ModuleScan,
  moduleKind,
  scanModule,
} from './module.ts'

export interface RustAppOptions {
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
  /** `backend.routes`: the routes they leave out are not compiled. */
  routes?: RouteLists | undefined
  /** Crates with `#[fyrqo::export]` functions, for `rust:` imports. */
  crates?: { ident: string; exports: { name: string; wrapper: string }[] }[]
  /** Cloudflare bindings by name → kind (`.fyrqo/cloudflare/bindings.json`), for `platform.env.X`. */
  bindings?: Record<string, string>
  /** The `ImageSource` of an image file (absolute path), as the TS build gives it on import. */
  image?: (file: string) => unknown
  /** Rewrites a module's source before it is translated (`i18n`: messages to compiled lookups). */
  transform?: (file: string, source: string) => string
}

export interface RustApp {
  /** One Rust file: `pub mod m_…` per module, plus `routes()`, `fallbacks()` and `app()`. */
  code: string
  /** Source files compiled (for watching and cache keys). */
  files: string[]
  /** Islands the server can't render in Rust: they render in the browser only. */
  clientOnlyIslands: string[]
  /** Prerender pages the Rust build leaves to the server, with the reason. */
  prerenderSkipped: string[]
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

export async function compileRustApp(options: RustAppOptions): Promise<RustApp> {
  const routesDir = options.routesDir ?? join(options.srcDir, ROUTES_DIR)
  const scan = await scanRoutes(routesDir, { apiBase: options.apiBase, routes: options.routes })
  const modules = new Map<string, ModuleScan>()
  const id = (file: string): string => relative(options.root, file).split('\\').join('/')
  const load = (file: string): ModuleScan => {
    let m = modules.get(file)
    if (m) return m
    const source = readFileSync(file, 'utf8')
    m = scanModule(
      file,
      id(file),
      options.transform ? options.transform(file, source) : source,
      moduleKind(file, { hooks: hooksFile, channels: channelDir, jobs: jobDir }),
    )
    modules.set(file, m)
    for (const imp of m.imports) {
      if (!imp.source.startsWith('.')) continue
      if (imp.node.importKind === 'type') continue
      const target = resolveFile(file, imp.source)
      if (target && /\.tsx?$/.test(target)) load(target)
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
    for (const b of [r.error, r.notFound]) if (b) [b.file, ...b.layouts].forEach(load)
  }
  for (const f of scan.fallbacks)
    for (const b of [f.error, f.notFound]) if (b) [b.file, ...b.layouts].forEach(load)
  if (existsSync(hooksFile)) load(hooksFile)
  // Realtime channels: src/channels/<name>.ts.
  const channelFiles = conventionFiles(channelDir)
  for (const f of channelFiles) load(f)
  // Jobs: src/jobs/<name>.ts.
  const jobFiles = conventionFiles(jobDir)
  for (const f of jobFiles) load(f)

  const clientOnlyIslands: string[] = []
  const rustExports = options.crates
    ? new Map(
        options.crates.flatMap((c) =>
          c.exports.map((e) => [`${c.ident}.${e.name}`, e.wrapper] as const),
        ),
      )
    : undefined
  const parts: string[] = ['// Generated by fyrqo from TypeScript. Do not edit.\n']
  for (const m of modules.values()) {
    parts.push(
      emitModule(m, {
        resolve: (from, spec) => {
          const f = resolveFile(from.file, spec)
          return f ? modules.get(f) : undefined
        },
        clientOnlyIslands,
        ...(options.image
          ? {
              image: (from: ModuleScan, spec: string) =>
                options.image?.(Bun.resolveSync(spec, dirname(from.file))),
            }
          : {}),
        ...(rustExports ? { rustExports } : {}),
        ...(options.bindings ? { bindings: options.bindings } : {}),
      }),
    )
  }

  const mod = (file: string): ModuleScan => modules.get(file) as ModuleScan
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
      ? `Some(fyrqo::app::head_fn(${f}))`
      : `Some(fyrqo::app::head_fn(|_v| ${f}()))`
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
    if (!hooks) return handler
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
  /** `p.rate_limit = …;` from `export const rateLimit`, or nothing. */
  const rateLimitOf = (m: ModuleScan, v: string): string[] => {
    const i = m.options.idempotent
    const once =
      i === undefined
        ? []
        : [
            `${v}.idempotent = Some(${i === null ? 'fyrqo::defaults::IDEMPOTENCY_TTL' : `${Math.floor(i)}u64`});`,
          ]
    const r = m.options.rateLimit
    if (!r) return once
    const key = r.key
      ? `Some(fyrqo::spec::RateLimitKey::${r.key[0]?.toUpperCase()}${r.key.slice(1)})`
      : 'None'
    return [
      ...once,
      `${v}.rate_limit = Some(fyrqo::spec::RateLimitRule { limit: ${Math.floor(r.limit)}, window: ${Math.floor(r.window)}, key: ${key} });`,
    ]
  }
  /** `revalidate` and `cache` of a page (`p`) or an endpoint (`e`). */
  const renderOptionLines = (m: ModuleScan, v: string): string[] => {
    const out: string[] = []
    const r = m.options.revalidate
    const num = (n: number | undefined): string => (n === undefined ? 'None' : `Some(${n}f64)`)
    if (r)
      out.push(
        `${v}.revalidate = Some(fyrqo::Revalidate { after: ${num(r.after)}, every: ${num(r.every)}, stale: ${num(r.stale === false ? 0 : r.stale)}, tags: vec![${(r.tags ?? []).map((t) => `${rustStr(t)}.to_string()`).join(', ')}] });`,
      )
    if (m.options.cache !== undefined)
      out.push(`${v}.cache = Some(${rustStr(m.options.cache)}.to_string());`)
    return out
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
      ...rateLimitOf(m, 'p'),
    )
    if (m.options.prerender) lines.push('p.prerender = true;')
    if (m.options.search) lines.push('p.search = true;')
    lines.push(...renderOptionLines(m, 'p'))
    if (m.clientOnly) {
      const name = m.exports.get('default') ?? 'default'
      lines.push(
        'p.ssr = false;',
        `p.client = Some((${rustStr(m.id)}.to_string(), ${rustStr(name)}.to_string()));`,
      )
    }
    return `{ ${lines.join(' ')} p }`
  }
  const layout = (file: string): string => {
    const m = mod(file)
    return `std::sync::Arc::new(fyrqo::LayoutModule { render: ${renderOf(m)}, load: ${loadOf(m, 'loader')}, head: ${headOf(m)}, guard: ${loadOf(m, 'guard')}, before: vec![${hooksOf(m, 'before').join(', ')}], after: vec![${hooksOf(m, 'after').join(', ')}] })`
  }
  const boundary = (b: BoundaryFile): string =>
    `std::sync::Arc::new(fyrqo::Boundary { page: ${page(b.file)}, layouts: vec![${b.layouts.map(layout).join(', ')}] })`
  const endpoint = (file: string): string => {
    const m = mod(file)
    const lines = [
      'let mut e = fyrqo::EndpointModule::default();',
      `e.guard = ${loadOf(m, 'guard')};`,
      ...hookLines(m, 'e'),
      ...rateLimitOf(m, 'e'),
      ...renderOptionLines(m, 'e'),
    ]
    for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      const f = exportFn(m, method)
      if (f)
        lines.push(
          `e.handlers.insert(${rustStr(method)}.to_string(), ${methodHandler(m, method, f)});`,
        )
    }
    return `{ ${lines.join(' ')} e }`
  }

  const routes = scan.routes.map((r) => {
    const lines = [
      `let mut r = fyrqo::Route::new(${rustStr(r.pattern)});`,
      `r.id = ${rustStr(r.id)}.to_string();`,
    ]
    if (r.page) lines.push(`r.page = Some(${page(r.page)});`)
    if (r.endpoint) lines.push(`r.endpoint = Some(${endpoint(r.endpoint)});`)
    lines.push(`r.layouts = vec![${r.layouts.map(layout).join(', ')}];`)
    if (r.loading) lines.push(`r.loading = Some(${renderOf(mod(r.loading))});`)
    if (r.error) lines.push(`r.error = Some(${boundary(r.error)});`)
    if (r.notFound) lines.push(`r.not_found = Some(${boundary(r.notFound)});`)
    return `    { ${lines.join(' ')} r }`
  })
  const fallbacks = scan.fallbacks.map(
    (f) =>
      `    fyrqo::Fallback { pattern: ${rustStr(f.pattern)}.to_string(), error: ${f.error ? `Some(${boundary(f.error)})` : 'None'}, not_found: ${f.notFound ? `Some(${boundary(f.notFound)})` : 'None'} }`,
  )
  // Static pages to prerender (the same rules as the TS build's prerender step).
  const prerender: string[] = []
  const skipped: string[] = []
  for (const r of scan.routes) {
    const m = r.page ? mod(r.page) : undefined
    if (!m?.options.prerender) continue
    if (m.exports.has('action'))
      skipped.push(`${r.pattern} has an \`action\` (form posts need the server)`)
    else if (m.options.revalidate !== undefined)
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
  // `handleError`: async, or a plain function wrapped into one.
  const onError = hooks ? exportFn(hooks, 'handleError') : undefined
  const onErrorAsync = hooks
    ? hooks.locals.get(hooks.exports.get('handleError') ?? '')?.async === true
    : false
  const errorHook = onError
    ? `  b = b.on_error(fyrqo::app::error_fn(${onErrorAsync ? onError : `|v| async move { ${onError}(v) }`}));\n`
    : ''
  // `audit`: same, for `ctx.audit` events.
  const audit = hooks ? exportFn(hooks, 'audit') : undefined
  const auditAsync = hooks
    ? hooks.locals.get(hooks.exports.get('audit') ?? '')?.async === true
    : false
  const auditHook = audit
    ? `  b = b.audit(fyrqo::app::error_fn(${auditAsync ? audit : `|v| async move { ${audit}(v) }`}));\n`
    : ''
  // `init`: same, run once before the first request.
  const init = hooks ? exportFn(hooks, 'init') : undefined
  const initAsync = hooks
    ? hooks.locals.get(hooks.exports.get('init') ?? '')?.async === true
    : false
  const initHook = init
    ? `  b = b.init(fyrqo::app::error_fn(${initAsync ? init : `|v| async move { ${init}(v) }`}));\n`
    : ''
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
    return `  b = b.channel(fyrqo::realtime::Channel::new(${rustStr(name)})${handlers.join('')}${before.join('')});\n`
  })
  const jobs = jobFiles.map((f) => {
    const run = exportFn(mod(f), 'default')
    if (!run)
      throw new Error(
        `${f}: its default export must be a job: export default job({ run(ctx, payload) { … } })`,
      )
    return `  b = b.job(${rustStr(basename(f, '.ts'))}, fyrqo::jobs::job_fn(${run}));\n`
  })
  const loading = scan.loading.map((l) => `    (${rustStr(l.pattern)}, ${renderOf(mod(l.file))})`)

  parts.push(`/// Every route, as \`fyrqo build\` found them in src/routes.
#[allow(clippy::all)]
pub fn routes() -> Vec<fyrqo::Route> {
  vec![
${routes.join(',\n')}
  ]
}

/// Error pages for URLs that match no route.
#[allow(clippy::all)]
pub fn fallbacks() -> Vec<fyrqo::Fallback> {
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
  let mut b = fyrqo::App::builder();
  for r in routes() {
    b = b.route(r);
  }
  for f in fallbacks() {
    b = b.fallback(f);
  }
${handle ? `  b = b.hooks(fyrqo::app::hook_fn(${handle}));\n` : ''}${globalHooks}${errorHook}${auditHook}${initHook}${channels.join('')}${jobs.join('')}  b
}
`)
  return {
    code: parts.join('\n'),
    files: [...modules.keys()],
    clientOnlyIslands,
    prerenderSkipped: skipped,
  }
}
