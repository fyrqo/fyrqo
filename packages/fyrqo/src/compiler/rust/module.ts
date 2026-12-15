/**
 * Compiles one portable TS/TSX module into a Rust module: components become async render
 * functions, loaders/actions/endpoints/hooks become async handlers, helpers become functions,
 * module constants become functions and module `let`s become per-process state.
 */
import { type Program, parseSync } from 'oxc-parser'
import { EXPORT_WRAPPER_PREFIX } from '#config/defaults'
import type { RevalidateOptions } from '#router'
import { findIslands } from '../islands.ts'
import {
  type Binding,
  type EmitContext,
  Emitter,
  ident,
  type Node,
  rustStr,
  Scope,
  unwrapTs,
} from './emit.ts'
import { HINT, PortableError } from './errors.ts'
import { jobRun, type ModuleKind, moduleKind, runtimePair, rustModName } from './kind.ts'
import {
  describesApi,
  type HookRef,
  hookRefs,
  hookRole,
  idempotentOf,
  isFnNode,
  literalOf,
  rateLimitOf,
  renderOptionOf,
  routeHandler,
  routeHooks,
} from './options.ts'

export { type ModuleKind, moduleKind, rustModName } from './kind.ts'
export type { HookRef } from './options.ts'

export interface ModuleScan {
  file: string
  /** Project-relative id (island ids use it). */
  id: string
  /** Rust module name. */
  rust: string
  kind: ModuleKind
  source: string
  program: Program
  /** Top-level declarations by local name. */
  locals: Map<string, Decl>
  /** Exported name → local name. */
  exports: Map<string, string>
  /** Relative imports: specifier → resolved file (filled by the caller). */
  imports: { source: string; node: Node }[]
  /** `export const ssr = false`. */
  clientOnly: boolean
  islands: string[]
  /** Literal route options: `prerender`, `revalidate`, `cache`; `search`: it exports a schema. */
  options: {
    prerender?: boolean
    /** `export const revalidate`, as its object (`60` is `{ after: 60 }`). */
    revalidate?: RevalidateOptions
    /** `export const cache`, as the `Cache-Control` value. */
    cache?: string
    ssr?: boolean
    search?: boolean
    /** `export const rateLimit = { limit, window, key }`, as literals. */
    rateLimit?: { limit: number; window: number; key?: string }
    /** `export const idempotent = { ttl }`: the literal `ttl`, or `null` for the default. */
    idempotent?: number | null
    /** `export const before = [auth, background(log)]`: the hooks, by local name (RFC 0019 §6). */
    before?: HookRef[]
    /** `export const after = [headers, background(audit)]`. */
    after?: HookRef[]
    /** `export const POST = route({ before, after, … }, …)`: a method's own hooks, by exported local name. */
    methods?: Record<string, { before?: HookRef[]; after?: HookRef[] }>
  }
}

export interface Decl {
  name: string
  kind: 'component' | 'fn' | 'const' | 'state' | 'rust'
  node: Node
  /** `runtime({ ts, rust: 'crate::path' })`: the Rust function's path. */
  rust?: string
  /** For functions: the function node. For consts/states: the initializer. */
  fn?: Node
  init?: Node | null
  async?: boolean
  params?: number
}

export function scanModule(
  file: string,
  id: string,
  source: string,
  kind: ModuleKind = moduleKind(file),
): ModuleScan {
  const parsed = parseSync(file, source, { lang: file.endsWith('.tsx') ? 'tsx' : 'ts' })
  const fatal = parsed.errors.filter((e) => e.severity === 'Error')
  if (fatal.length > 0) throw new PortableError(fatal[0]?.message ?? 'parse error', file, source, 0)
  const program = parsed.program
  const scan: ModuleScan = {
    file,
    id,
    rust: rustModName(id),
    kind,
    source,
    program,
    locals: new Map(),
    exports: new Map(),
    imports: [],
    clientOnly: false,
    islands: [],
    options: {},
  }
  const declare = (d: Node, exported: boolean, isDefault = false): void => {
    if (d.type === 'FunctionDeclaration') {
      const name = d.id?.name ?? 'default'
      const component =
        kind !== 'endpoint' &&
        kind !== 'hooks' &&
        kind !== 'channel' &&
        (/^[A-Z]/.test(name) || (isDefault && kind !== 'module'))
      scan.locals.set(name, {
        name,
        kind: component ? 'component' : 'fn',
        node: d,
        fn: d,
        async: !!d.async,
        params: d.params.length,
      })
      if (exported) scan.exports.set(isDefault ? 'default' : name, name)
      return
    }
    if (d.type === 'VariableDeclaration') {
      for (const v of d.declarations as Node[]) {
        if (v.id.type !== 'Identifier')
          throw new PortableError(
            'Destructuring at the top level is not portable.',
            file,
            source,
            v.start,
          )
        const name = v.id.name as string
        if (exported && kind === 'hooks' && name === 'drivers')
          throw new PortableError(HINT.drivers, file, source, v.start)
        const init = v.init ? unwrapTs(v.init) : null
        // A page's `action` may be a `route()` or `implement()` too (RFC 0019): its spec is `ACTION <pattern>`.
        const routes = kind === 'endpoint' || (kind === 'page' && name === 'action')
        const routed = d.kind === 'const' && routes ? routeHandler(init) : undefined
        if (routed) {
          const hooks = routeHooks(init, file, source)
          if ((hooks.before || hooks.after) && kind === 'page')
            throw new PortableError(
              "A page action's own `before` and `after` are not portable: export them from the page instead.",
              file,
              source,
              v.start,
            )
          if (hooks.before || hooks.after)
            scan.options.methods = { ...scan.options.methods, [name]: hooks }
          scan.locals.set(name, {
            name,
            kind: 'fn',
            node: v,
            fn: routed,
            async: !!routed.async,
            params: routed.params.length,
          })
        } else if (d.kind === 'const' && isFnNode(init)) {
          const component =
            kind !== 'endpoint' && kind !== 'hooks' && kind !== 'channel' && /^[A-Z]/.test(name)
          scan.locals.set(name, {
            name,
            kind: component ? 'component' : 'fn',
            node: v,
            fn: init,
            async: !!init.async,
            params: init.params.length,
          })
        } else if (d.kind === 'const' && runtimePair(init)) {
          scan.locals.set(name, { name, kind: 'rust', node: v, rust: runtimePair(init) as string })
        } else {
          scan.locals.set(name, {
            name,
            kind: d.kind === 'const' ? 'const' : 'state',
            node: v,
            init,
          })
          if (exported && d.kind === 'const') {
            if (name === 'prerender' || name === 'revalidate' || name === 'cache')
              Object.assign(scan.options, renderOptionOf(name, init, file, source))
            if (name === 'ssr' && typeof literalOf(init) === 'boolean')
              scan.options.ssr = literalOf(init) as boolean
            // The schema itself reaches the Rust runtime through operations.json.
            if (name === 'search') scan.options.search = true
            if (name === 'rateLimit') scan.options.rateLimit = rateLimitOf(init, file, source)
            // A channel's `before` runs when a connection opens; nothing answers a channel's connection to `after`.
            if (
              (name === 'before' || (name === 'after' && kind !== 'channel')) &&
              kind !== 'job' &&
              kind !== 'module'
            )
              scan.options[name] = hookRefs(init, name, file, source)
            if (name === 'idempotent') scan.options.idempotent = idempotentOf(init, file, source)
          }
        }
        if (exported) scan.exports.set(name, name)
      }
      return
    }
    if (d.type === 'ClassDeclaration')
      throw new PortableError(
        'Classes are not portable: use plain objects and functions.',
        file,
        source,
        d.start,
      )
  }
  for (const stmt of program.body as Node[]) {
    switch (stmt.type) {
      case 'ImportDeclaration':
        scan.imports.push({ source: stmt.source.value, node: stmt })
        break
      case 'ExportNamedDeclaration':
        if (stmt.declaration) declare(stmt.declaration, true)
        else if (stmt.source)
          throw new PortableError(
            'Re-exports (`export … from`) are not portable yet: import, then export.',
            file,
            source,
            stmt.start,
          )
        else
          for (const spec of stmt.specifiers as Node[]) {
            const local = spec.local.name ?? spec.local.value
            const exported = spec.exported.name ?? spec.exported.value
            scan.exports.set(exported, local)
          }
        break
      case 'ExportDefaultDeclaration': {
        const d = stmt.declaration
        const run = kind === 'job' ? jobRun(unwrapTs(d), file, source) : undefined
        if (run) {
          // `export default job({ …, run(ctx, payload) {…} })`: the run is translated; the options reach the Rust
          // runtime through jobs.json.
          scan.locals.set('default', {
            name: 'default',
            kind: 'fn',
            node: d,
            fn: run,
            async: !!run.async,
            params: run.params.length,
          })
          scan.exports.set('default', 'default')
        } else if (d.type === 'FunctionDeclaration') declare(d, true, true)
        else if (d.type === 'Identifier') scan.exports.set('default', d.name)
        else if (isFnNode(unwrapTs(d))) {
          const fn = unwrapTs(d)
          scan.locals.set('default', {
            name: 'default',
            kind: 'component',
            node: d,
            fn,
            async: !!fn.async,
            params: fn.params.length,
          })
          scan.exports.set('default', 'default')
        } else
          throw new PortableError('This default export is not portable.', file, source, d.start)
        break
      }
      default:
        declare(stmt, false)
    }
  }
  scan.clientOnly = kind === 'page' && scan.options.ssr === false
  scan.islands = findIslands(program, source, scan.clientOnly).map((i) => i.name)
  return scan
}

/** Rust identifiers for declarations. */
export const declRust = (d: Decl): string => {
  const safe = d.name.replace(/\$/g, '_d')
  if (d.kind === 'component') return `c_${safe}`
  if (d.kind === 'fn') return `f_${safe}`
  if (d.kind === 'const') return `k_${safe}`
  if (d.kind === 'rust') return d.rust as string
  return `S_${safe}`
}

const STORE_SOURCES = new Set(['fyrqo/store', '@fyrqo/store'])

/** `const textSize = preference('textSize', …)`: the preference's name. */
function preferenceName(scan: ModuleScan, d: Decl): string | undefined {
  const init = d.kind === 'const' && d.init ? unwrapTs(d.init) : undefined
  if (init?.type !== 'CallExpression' || init.callee.type !== 'Identifier') return undefined
  const local = init.callee.name as string
  const imported = scan.imports.some(
    (i) =>
      STORE_SOURCES.has(i.source) &&
      ((i.node.specifiers ?? []) as Node[]).some(
        (s) =>
          s.type === 'ImportSpecifier' &&
          s.local.name === local &&
          (s.imported.name ?? s.imported.value) === 'preference',
      ),
  )
  const name = init.arguments[0] ? unwrapTs(init.arguments[0]) : undefined
  if (!imported) return undefined
  if (name?.type !== 'Literal' || typeof name.value !== 'string')
    throw new PortableError(
      '`preference()` takes its name as a string literal.',
      scan.file,
      scan.source,
      init.start,
    )
  return name.value
}

/** The binding another module (or this one) sees for a declaration. */
export function bindingFor(scan: ModuleScan, d: Decl): Binding {
  const pref = preferenceName(scan, d)
  if (pref !== undefined) return { kind: 'preference', name: pref }
  const path = `super::${scan.rust}::${declRust(d)}`
  switch (d.kind) {
    case 'rust': {
      const segs = (d.rust as string).split('::')
      const last = segs.pop() as string
      return {
        kind: 'rust',
        path: d.rust as string,
        wrapper: [...segs, `${EXPORT_WRAPPER_PREFIX}${last}`].join('::'),
      }
    }
    case 'component':
      return { kind: 'component', path }
    case 'fn':
      return { kind: 'fn', path, async: !!d.async, params: d.params ?? 0 }
    case 'const':
      return { kind: 'value', rust: `${path}()?` }
    case 'state':
      return {
        kind: 'state',
        rust: path,
        init: `super::${scan.rust}::s_${d.name.replace(/\$/g, '_d')}_init`,
      }
  }
}

const FYRQO_SOURCES = new Set([
  'fyrqo',
  '@fyrqo/core',
  'fyrqo/server',
  '@fyrqo/server',
  'fyrqo/store',
  '@fyrqo/store',
  // `href` (and the client navigation functions, which fail as not portable).
  'fyrqo/navigation',
  'fyrqo/router',
  '@fyrqo/router',
])

/** `s`, `Problem`, `route`…: describe endpoints; only `problem()` runs in handlers. */
const OPENAPI_SOURCES = new Set([
  'fyrqo/openapi',
  '@fyrqo/openapi',
  'fyrqo/realtime',
  '@fyrqo/realtime',
])

export interface Resolved {
  /** The scanned module a relative import points to. */
  module?: ModuleScan
}

export interface EmitOptions {
  /** Resolves a relative import of `scan` to the module it names. */
  resolve: (scan: ModuleScan, source: string) => ModuleScan | undefined
  /** Islands that failed to translate: rendered client-only. Filled in. */
  clientOnlyIslands?: string[]
  /** `#[fyrqo::export]` functions by `crate.name` → wrapper path. */
  rustExports?: Map<string, string>
  /** Cloudflare bindings by name → kind, for `platform.env.X`. */
  bindings?: Record<string, string>
  /**
   * The `ImageSource` an image import of `scan` gives (`fyrqo/image`), as the TS build computes
   * it. Without it (portability checks), image imports are `undefined`.
   */
  image?: (scan: ModuleScan, source: string) => unknown
}

/**
 * The Rust path of a hook `name` imports from a crate (`import { auth } from 'rust:server'`, a `#[fyrqo::before]`
 * function), from its wrapper's path when the crates are known; `undefined` when `name` is no such import.
 */
export function crateHookPath(
  scan: ModuleScan,
  name: string,
  rustExports?: Map<string, string>,
): string | undefined {
  for (const imp of scan.imports) {
    const src = imp.source
    if (!src.startsWith('rust:') || imp.node.importKind === 'type') continue
    const specs: Node[] = imp.node.specifiers ?? []
    for (const spec of specs) {
      if (spec.local.name !== name || spec.type !== 'ImportSpecifier') continue
      const imported: unknown = spec.imported.name ?? spec.imported.value
      if (typeof imported !== 'string') continue
      const crate = src.slice(5).replace(/-/g, '_').replace(/\//g, '::')
      const wrapper = rustExports?.get(`${crate}.${imported}`)
      return wrapper
        ? wrapper.replace(new RegExp(`${EXPORT_WRAPPER_PREFIX}${imported}$`), imported)
        : `${crate}::${imported}`
    }
  }
  return undefined
}

/** Image files: imports give an `ImageSource` (`fyrqo/image`). */
const IMAGE_IMPORT = /\.(jpe?g|png|webp|avif|gif|svg)$/i

const HEADER =
  '#[allow(non_upper_case_globals, unused_variables, unused_mut, unused_labels, unused_braces, unused_parens, non_snake_case, unreachable_code, dead_code, unused_imports, clippy::all)]'

export function emitModule(scan: ModuleScan, options: EmitOptions): string {
  const ctx: EmitContext = {
    file: scan.file,
    source: scan.source,
    uses: new Set(),
    ...(options.bindings ? { bindings: options.bindings } : {}),
  }
  const scope = new Scope()
  const out: string[] = []
  // Imports.
  for (const imp of scan.imports) {
    const node = imp.node
    if (node.importKind === 'type') continue
    const src = imp.source as string
    if (/\.(css|scss|sass|less)(\?.*)?$/.test(src)) continue
    if (IMAGE_IMPORT.test(src)) {
      // The build's `ImageSource`, as a constant (the default import; there are no others).
      const image = options.image?.(scan, src)
      for (const spec of (node.specifiers ?? []) as Node[]) {
        const local = spec.local.name as string
        const fn = `img_${local.replace(/\$/g, '_d')}`
        const value =
          image === undefined
            ? 'fyrqo::Value::Undefined'
            : `fyrqo::image::source(${rustStr(JSON.stringify(image))})`
        out.push(`pub fn ${fn}() -> fyrqo::Result<fyrqo::Value> { Ok(${value}) }`)
        scope.set(local, { kind: 'value', rust: `super::${scan.rust}::${fn}()?` })
      }
      continue
    }
    for (const spec of (node.specifiers ?? []) as Node[]) {
      if (spec.importKind === 'type') continue
      const local = spec.local.name as string
      if (spec.type === 'ImportNamespaceSpecifier') {
        scope.set(local, { kind: 'npm', source: src })
        continue
      }
      const imported =
        spec.type === 'ImportDefaultSpecifier'
          ? 'default'
          : (spec.imported.name ?? spec.imported.value)
      if (FYRQO_SOURCES.has(src)) scope.set(local, { kind: 'builtin', name: imported })
      else if (OPENAPI_SOURCES.has(src))
        scope.set(local, {
          kind: 'builtin',
          name: imported === 'problem' ? 'problem' : `openapi.${imported}`,
        })
      else if (src === 'fyrqo/fmt' || src === '@fyrqo/fmt')
        scope.set(local, { kind: 'builtin', name: `fmt.${imported}` })
      else if (src === 'fyrqo/image' || src === '@fyrqo/image')
        scope.set(local, { kind: 'builtin', name: `image.${imported}` })
      else if (src === 'fyrqo/i18n' || src === '@fyrqo/i18n')
        scope.set(local, { kind: 'builtin', name: `i18n.${imported}` })
      else if (src.startsWith('rust:')) {
        const crate = src.slice(5).replace(/-/g, '_').replace(/\//g, '::')
        const wrapper = options.rustExports?.get(`${crate}.${imported}`)
        if (options.rustExports && !wrapper)
          throw new PortableError(
            `"${src}" has no \`#[fyrqo::export]\` function \`${imported}\`.`,
            scan.file,
            scan.source,
            spec.start,
          )
        scope.set(local, {
          kind: 'rust',
          path: `${crate}::${imported}`,
          ...(wrapper ? { wrapper } : {}),
        })
      } else if (src.startsWith('.') || src.startsWith('/')) {
        const target = options.resolve(scan, src)
        if (!target)
          throw new PortableError(`Cannot resolve "${src}".`, scan.file, scan.source, spec.start)
        const localName = target.exports.get(imported)
        const decl = localName ? target.locals.get(localName) : undefined
        if (!decl)
          throw new PortableError(
            `"${src}" has no portable export \`${imported}\`.`,
            scan.file,
            scan.source,
            spec.start,
          )
        scope.set(local, bindingFor(target, decl))
      } else scope.set(local, { kind: 'npm', source: src })
    }
  }
  // Top-level declarations.
  for (const d of scan.locals.values()) scope.set(d.name, bindingFor(scan, d))

  const islandSet = new Set(scan.islands)
  for (const d of scan.locals.values()) {
    if (d.kind === 'rust') {
      const b = bindingFor(scan, d) as { wrapper: string }
      if (options.rustExports && ![...options.rustExports.values()].includes(b.wrapper))
        throw new PortableError(
          `runtime(): \`${d.rust}\` is not a \`#[fyrqo::export]\` function in the app's crates.`,
          scan.file,
          scan.source,
          d.node.start,
        )
      continue
    }
    const rustName = declRust(d)
    // `export const prerender`: read by the build (`{ entries }` runs in TypeScript there), not a value of the module.
    if (d.kind === 'const' && d.name === 'prerender' && scan.exports.get(d.name) === d.name)
      continue
    // `export const before = [...]` / `after`: wired by the app, not a value.
    if (
      d.kind === 'const' &&
      ((d.name === 'before' && scan.options.before) || (d.name === 'after' && scan.options.after))
    ) {
      for (const h of scan.options[d.name === 'before' ? 'before' : 'after'] ?? [])
        if (
          scan.locals.get(h.name)?.kind !== 'fn' &&
          crateHookPath(scan, h.name, options.rustExports) === undefined
        )
          throw new PortableError(
            `\`${h.name}\` in \`${d.name}\` must be a function declared in this module, or a \`#[fyrqo::${d.name}]\` function of a crate, to be portable.`,
            scan.file,
            scan.source,
            d.node.start,
          )
      continue
    }
    for (const h of Object.values(scan.options.methods?.[d.name] ?? {}).flat())
      if (scan.locals.get(h.name)?.kind !== 'fn')
        throw new PortableError(
          `\`${h.name}\` in \`${d.name}\`'s hooks must be a function declared in this module to be portable.`,
          scan.file,
          scan.source,
          d.node.start,
        )
    // Schemas (`const User = s.object(…)`) only describe routes: nothing to run.
    if (d.kind === 'const' && describesApi(d.init, scope)) continue
    // Preferences are the reader's: read from the render context, nothing to run here.
    if (preferenceName(scan, d) !== undefined) continue
    if (d.kind === 'const') {
      const em = new Emitter(ctx, { async: false, ret: [{ kind: 'fn' }], island: false })
      const value = d.init ? em.expr(d.init, scope.child()) : 'fyrqo::Value::Undefined'
      out.push(`pub fn ${rustName}() -> fyrqo::Result<fyrqo::Value> { Ok(${value}) }`)
      continue
    }
    if (d.kind === 'state') {
      const em = new Emitter(ctx, { async: false, ret: [{ kind: 'fn' }], island: false })
      const value = d.init ? em.expr(d.init, scope.child()) : 'fyrqo::Value::Undefined'
      const safe = d.name.replace(/\$/g, '_d')
      out.push(`pub static ${rustName}: fyrqo::js::State = fyrqo::js::State::new();`)
      out.push(
        `pub fn s_${safe}_init() -> fyrqo::Value { (|| -> fyrqo::Result<fyrqo::Value> { Ok(${value}) })().unwrap_or_default() }`,
      )
      continue
    }
    const fn = d.fn as Node
    if (d.kind === 'component') {
      const island =
        islandSet.has(d.name) || (d.name === 'default' && islandSet.size > 0 && scan.clientOnly)
      if (scan.clientOnly && (islandSet.has(d.name) || scan.exports.get('default') === d.name)) {
        // A client-only page: the browser renders it, the server never runs its body.
        out.push(
          `pub async fn ${rustName}(r: fyrqo::Render, props: fyrqo::Value) -> fyrqo::Result<fyrqo::Value> { Ok(fyrqo::Value::Undefined) }`,
        )
        continue
      }
      let body: string
      try {
        body = component(ctx, fn, scope, island)
      } catch (e) {
        if (!(island && e instanceof PortableError)) throw e
        // An island the compiler can't render on the server: the browser renders it.
        options.clientOnlyIslands?.push(`${scan.id}#${d.name}: ${e.message.split('\n')[0]}`)
        out.push(
          `pub async fn ${rustName}(r: fyrqo::Render, props: fyrqo::Value) -> fyrqo::Result<fyrqo::Value> { let props = fyrqo::js::merge(vec![props, fyrqo::Value::object([("client:only", fyrqo::Value::Bool(true))])]); r.island(${rustStr(scan.id)}, ${rustStr(d.name)}, props, |_r| async { Ok(fyrqo::Value::Undefined) }, None).await }`,
        )
        continue
      }
      if (island) {
        out.push(
          `pub async fn ${rustName}(r: fyrqo::Render, props: fyrqo::Value) -> fyrqo::Result<fyrqo::Value> { let p = props.clone(); r.island(${rustStr(scan.id)}, ${rustStr(d.name)}, props, move |r| ${rustName}__body(r, p), None).await }`,
        )
        out.push(
          `async fn ${rustName}__body(r: fyrqo::Render, props: fyrqo::Value) -> fyrqo::Result<fyrqo::Value> { ${body} }`,
        )
      } else
        out.push(
          `pub async fn ${rustName}(r: fyrqo::Render, props: fyrqo::Value) -> fyrqo::Result<fyrqo::Value> { ${body} }`,
        )
      continue
    }
    // Functions: route handlers by export name, helpers otherwise.
    const exported = [...scan.exports].find(([, local]) => local === d.name)?.[0]
    const routeFn =
      exported &&
      (((scan.kind === 'page' || scan.kind === 'layout') &&
        (exported === 'loader' || exported === 'action')) ||
        (exported === 'guard' &&
          (scan.kind === 'page' || scan.kind === 'layout' || scan.kind === 'endpoint')))
    const endpoint =
      exported && scan.kind === 'endpoint' && /^(GET|POST|PUT|PATCH|DELETE|OPTIONS)$/.test(exported)
    const hook = exported === 'handle' && scan.kind === 'hooks'
    const channelFn = exported && scan.kind === 'channel'
    const jobFn = exported === 'default' && scan.kind === 'job'
    const role = hookRole(scan.options, d.name)
    if (role === 'before') {
      out.push(
        `pub async fn ${rustName}(ctx: std::sync::Arc<fyrqo::Ctx>) -> fyrqo::Result<fyrqo::app::Before> { ${handler(ctx, fn, scope, 'before')} }`,
      )
    } else if (role === 'after') {
      out.push(
        `pub async fn ${rustName}(ctx: std::sync::Arc<fyrqo::Ctx>, response: fyrqo::Response) -> fyrqo::Result<fyrqo::Response> { ${handler(ctx, fn, scope, 'after')} }`,
      )
    } else if (channelFn) {
      // Channel handlers: `(conn)` for join/leave, `(conn, data)` for events and calls.
      const em = new Emitter(ctx, { async: true, ret: [{ kind: 'fn' }], island: false })
      const inner = scope.child()
      const [c, data] = fn.params as Node[]
      const cp = c ? (c.type === 'TSParameterProperty' ? c.parameter : c) : undefined
      if (cp && cp.type !== 'Identifier')
        throw new PortableError(
          'Name the connection parameter (`conn`).',
          ctx.file,
          ctx.source,
          cp.start,
        )
      if (cp) inner.set(cp.name, { kind: 'conn', rust: 'conn' })
      const binds = data ? em.bindPattern(data, 'data', inner) : ''
      out.push(
        `pub async fn ${rustName}(conn: fyrqo::realtime::Conn, data: fyrqo::Value) -> fyrqo::Result<fyrqo::Value> { ${binds} ${fnBody(em, fn, inner)} }`,
      )
    } else if (jobFn) {
      out.push(
        `pub async fn ${rustName}(ctx: std::sync::Arc<fyrqo::Ctx>, payload: fyrqo::Value) -> fyrqo::Result<fyrqo::Value> { ${handler(ctx, fn, scope, 'job')} }`,
      )
    } else if (routeFn) {
      out.push(
        `pub async fn ${rustName}(ctx: std::sync::Arc<fyrqo::Ctx>) -> fyrqo::Result<fyrqo::Value> { ${handler(ctx, fn, scope, 'data')} }`,
      )
    } else if (endpoint) {
      out.push(
        `pub async fn ${rustName}(ctx: std::sync::Arc<fyrqo::Ctx>) -> fyrqo::Result<fyrqo::Response> { ${handler(ctx, fn, scope, 'response')} }`,
      )
    } else if (hook) {
      out.push(
        `pub async fn ${rustName}(ctx: std::sync::Arc<fyrqo::Ctx>, __next: fyrqo::Next) -> fyrqo::Result<fyrqo::Response> { ${handler(ctx, fn, scope, 'hook')} }`,
      )
    } else {
      const params = (fn.params as Node[]).map((_, i) => `p${i}: fyrqo::Value`).join(', ')
      const em = new Emitter(ctx, { async: !!d.async, ret: [{ kind: 'fn' }], island: false })
      const inner = scope.child()
      let binds = ''
      ;(fn.params as Node[]).forEach((p, i) => {
        binds += em.bindPattern(p, `p${i}`, inner)
      })
      out.push(
        `pub ${d.async ? 'async ' : ''}fn ${rustName}(${params}) -> fyrqo::Result<fyrqo::Value> { ${binds} ${fnBody(em, fn, inner)} }`,
      )
    }
  }
  return `${HEADER}\npub mod ${scan.rust} {\n${out.join('\n\n')}\n}\n`
}

function fnBody(em: Emitter, fn: Node, scope: Scope): string {
  if (fn.body.type !== 'BlockStatement' && fn.body.type !== 'FunctionBody')
    return `Ok(${em.expr(fn.body, scope)})`
  return `${em.block(fn.body.body, scope)}\n#[allow(unreachable_code)] Ok(fyrqo::Value::Undefined)`
}

function component(ctx: EmitContext, fn: Node, scope: Scope, island: boolean): string {
  const em = new Emitter(ctx, { async: true, ret: [{ kind: 'fn' }], island, render: true })
  const inner = scope.child()
  const binds = fn.params[0] ? em.bindPattern(fn.params[0], 'props', inner) : ''
  return `${binds} ${fnBody(em, fn, inner)}`
}

/** Loaders, actions and endpoints take `ctx`; `handle` takes `{ ctx, resolve }`; `after` hooks `{ ctx, response }`. */
function handler(
  ctx: EmitContext,
  fn: Node,
  scope: Scope,
  kind: 'data' | 'response' | 'hook' | 'before' | 'after' | 'job',
): string {
  const em = new Emitter(ctx, {
    async: true,
    ret: [
      {
        kind: kind === 'data' || kind === 'job' ? 'fn' : kind === 'before' ? 'before' : 'endpoint',
      },
    ],
    island: false,
  })
  const inner = scope.child()
  inner.set('\0ctx', { kind: 'ctx', rust: 'ctx' })
  const p = fn.params[0] as Node | undefined
  let binds = ''
  /** In an `after` hook: the response it was given, which it returns when it returns nothing else. */
  let given = 'response'
  if (p && kind === 'after') {
    const pat = p.type === 'TSParameterProperty' ? p.parameter : p
    if (pat.type !== 'ObjectPattern')
      throw new PortableError(
        'Write an `after` hook as `({ ctx, response }) => …` to be portable.',
        ctx.file,
        ctx.source,
        pat.start,
      )
    const props: Node[] = pat.properties
    for (const prop of props) {
      const key = prop.key?.name
      const local = prop.value?.type === 'Identifier' ? prop.value.name : undefined
      if (key === 'ctx' && local) inner.set(local, { kind: 'ctx', rust: 'ctx' })
      else if (key === 'response' && local) {
        given = `res_${local}`
        inner.set(local, { kind: 'response', rust: given })
        binds += `let mut ${given} = response;`
      } else
        throw new PortableError(
          'An `after` hook receives `{ ctx, response }`.',
          ctx.file,
          ctx.source,
          prop.start,
        )
    }
  } else if (p) {
    const pat = p.type === 'TSParameterProperty' ? p.parameter : p
    if (kind === 'hook') {
      if (pat.type !== 'ObjectPattern')
        throw new PortableError(
          'Write `handle` as `async ({ ctx, resolve }) => …` to be portable.',
          ctx.file,
          ctx.source,
          pat.start,
        )
      for (const prop of pat.properties as Node[]) {
        const key = prop.key?.name
        const local = prop.value?.type === 'Identifier' ? prop.value.name : undefined
        if (key === 'ctx' && local) inner.set(local, { kind: 'ctx', rust: 'ctx' })
        else if (key === 'resolve' && local) inner.set(local, { kind: 'resolve' })
        else
          throw new PortableError(
            '`handle` receives `{ ctx, resolve }`.',
            ctx.file,
            ctx.source,
            prop.start,
          )
      }
    } else if (pat.type === 'Identifier') inner.set(pat.name, { kind: 'ctx', rust: 'ctx' })
    else binds = em.bindPattern(pat, 'ctx.to_value()', inner)
  }
  // `route(spec, async (ctx, { params, query, body }) => …)`: the validated input (a method's `before` gets it too);
  // a job's payload.
  const input = fn.params[1] as Node | undefined
  if (input && kind === 'job')
    binds += em.bindPattern(
      input.type === 'TSParameterProperty' ? input.parameter : input,
      'payload',
      inner,
    )
  // A page action that implements a contract (`implement(contract, async (ctx, { body }) => …)`) gets it too.
  if (input && (kind === 'response' || kind === 'before' || kind === 'data'))
    binds += em.bindPattern(
      input.type === 'TSParameterProperty' ? input.parameter : input,
      'ctx.input()',
      inner,
    )
  if (fn.body.type !== 'BlockStatement' && fn.body.type !== 'FunctionBody') {
    if (kind === 'data' || kind === 'job') return `${binds} Ok(${em.expr(fn.body, inner)})`
    if (kind === 'before')
      return em.isResponse(fn.body, inner)
        ? `${binds} Ok(fyrqo::app::Before::Answer(${em.response(fn.body, inner)}))`
        : `${binds} Ok(fyrqo::app::Before::Next(${em.expr(fn.body, inner)}))`
    // An `after` arrow without a block returns what its expression is only when that is a response.
    if (kind === 'after') return `${binds} { let _ = ${em.expr(fn.body, inner)}; } Ok(${given})`
    return `${binds} Ok(${em.response(fn.body, inner)})`
  }
  const tail =
    kind === 'data' || kind === 'job'
      ? 'Ok(fyrqo::Value::Undefined)'
      : kind === 'before'
        ? 'Ok(fyrqo::app::Before::Next(fyrqo::Value::Undefined))'
        : kind === 'after'
          ? `Ok(${given})`
          : 'Err(fyrqo::other("The handler returned no response"))'
  return `${binds} ${em.block(fn.body.body, inner)}\n#[allow(unreachable_code)] ${tail}`
}

export { ident }
