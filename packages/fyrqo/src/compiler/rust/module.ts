/**
 * Compiles one portable TS/TSX module into a Rust module: components become async render
 * functions, loaders/actions/endpoints/hooks become async handlers, helpers become functions,
 * module constants become functions and module `let`s become per-process state.
 */

import { type Program, parseSync } from 'oxc-parser'
import type { RevalidateOptions, Rules } from '#router'
import type { RateLimit } from '#router/rules'
import { findIslands, nameDefault } from '../islands.ts'
import type { ReactiveLookup } from '../reactive-imports.ts'
import { nameOf } from '../routes.ts'
import { comparisonsOf, isListed } from '../targets/comparisons.ts'
import { respellEnums } from '../targets/enum-objects.ts'
import { Held, PortableError } from '../targets/errors.ts'
import { readInPlace } from '../targets/read-in-place.ts'
import type { Refusal } from '../targets/rule.ts'
import { LANGUAGE } from '../targets/rules/language.ts'
import { type Beside, bindingBeside, orStays, stayingFn } from './beside.ts'
import type { BrowserHelpers } from './browser-helpers.ts'
import { builtinName } from './builtin-names.ts'
import { isCodecLiteral } from './codecs.ts'
import { fileConstant, TopLevel } from './constants.ts'
import { crateHookPath } from './crate-hooks.ts'
import { bindingFor, declRust, exportedAs } from './decl-binding.ts'
import {
  type Binding,
  type EmitContext,
  Emitter,
  type Node,
  rustStr,
  Scope,
  unwrapTs,
} from './emit.ts'
import {
  declareError,
  type ErrorClass,
  type ErrorsOf,
  errorFields,
  failingIn,
  nameAbove,
} from './error-classes.ts'
import { objectTypes } from './form-types.ts'
import { bodyOf, boxedFn, param, plainFn } from './functions.ts'
import { handler } from './handler.ts'
import { checkHooks } from './hook-sources.ts'
import {
  type ClassParts,
  declareClass,
  declared,
  handOn,
  type Instance,
  instanceAt,
  instanceOf,
  madeOf,
  makerIn,
} from './instances.ts'
import { enumsOf, jobRun, type ModuleKind, moduleKind, runtimePair, rustModName } from './kind.ts'
import { given, propsOf, type Shape } from './members.ts'
import { OWN } from './names.ts'
import { declareFunctions, functionsOf, isOwnData, type OfObject } from './object-functions.ts'
import {
  checkOptions,
  describesApi,
  type HookRef,
  hookRole,
  isFnNode,
  readOption,
  routeHandler,
  routeHooks,
} from './options.ts'
import { HTTP_ERROR } from './own-errors.ts'
import { functionBody, taking } from './print.ts'
import type { Programs } from './programs.ts'
import { boxedName, callsItself } from './recursion.ts'
import { BUILD_FILE, exported, importOf, passedOn, type Reexport, typesOf } from './reexports.ts'
import { CONTEXT } from './rules/context.ts'
import { MODULES } from './rules/modules.ts'
import { emitStore, preferenceName, storeOf } from './store-module.ts'
import { checkTopLevel, isStyle } from './top-level.ts'
import { javaScript, unresolved } from './unresolved.ts'

export { type ModuleKind, moduleKind, rustModName } from './kind.ts'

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
  /** What it exports of other modules. */
  reexports: Reexport[]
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
    rateLimit?: RateLimit
    /** `export const connections = { limit, key }` in a channel, as literals. */
    connections?: Pick<RateLimit, 'limit' | 'key'>
    /** `export const rules = { … }` (RFC 0019 §7), as a literal. */
    rules?: Rules
    /** `export const cdn` in src/hooks.ts: the app's own CDN purge, which runs on the TypeScript runtime only. */
    cdn?: boolean
    /** `export const idempotent = { ttl }`: the literal `ttl`, or `null` for the default. */
    idempotent?: number | null
    /** `export const before = [auth, background(log)]`: the hooks, by local name (RFC 0019 §6). */
    before?: HookRef[]
    /** `export const after = [headers, background(audit)]`. */
    after?: HookRef[]
    /** `export const POST = route({ before, after, … }, …)`: a method's own hooks, by exported local name. */
    methods?: Record<string, { before?: HookRef[]; after?: HookRef[]; rules?: Rules }>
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
  /** Why Rust has nothing for it, for what stays JavaScript (a class). */
  refused?: PortableError
  /** For a function in an object at the top of the file, `users.find`: the object. */
  of?: OfObject
  /** For an object with such functions: all of it. `init` is what is left without them. */
  whole?: Node
  /** The functions of the file that the object has under names of its own, by their paths. */
  named?: ReadonlyMap<string, string>
  /** For a class of errors. */
  error?: ErrorClass
  /** For a class whose methods are functions of the module: what they are. */
  parts?: ClassParts
}

export function scanModule(
  file: string,
  id: string,
  source: string,
  kind: ModuleKind = moduleKind(file),
  reactive?: ReactiveLookup,
  /** What can't be compiled may stay JavaScript: a class is then a constant that Rust refuses. */
  beside = false,
): ModuleScan {
  const parsed = parseSync(file, source, { lang: file.endsWith('.tsx') ? 'tsx' : 'ts' })
  const fatal = parsed.errors.find((e) => e.severity === 'Error')
  if (fatal)
    throw new PortableError(javaScript(file) ?? MODULES.syntax(fatal.message), file, source, 0)
  const program = parsed.program
  if (!/\bssr\s*=\s*false\b/.test(source)) {
    const named = nameDefault(program, source)
    if (named !== source) return scanModule(file, id, named, kind, reactive, beside)
  }
  respellEnums(program)
  readInPlace(program)
  const scan: ModuleScan = {
    file,
    id,
    rust: rustModName(id),
    kind,
    source,
    program,
    locals: new Map(),
    exports: new Map(),
    reexports: [],
    imports: [],
    clientOnly: false,
    islands: [],
    options: {},
  }
  const declare = (d: Node, exported: boolean, isDefault = false): void => {
    // `declare const X: string`: for the type checker only.
    if (d.declare) return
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
          throw new PortableError(MODULES.topPattern(), file, source, v.start)
        const name = v.id.name as string
        if (exported && kind === 'hooks' && name === 'drivers')
          throw new PortableError(MODULES.drivers(), file, source, v.start)
        if (exported && kind === 'hooks' && name === 'cdn') {
          scan.options.cdn = true
          continue
        }
        const init = v.init ? unwrapTs(v.init) : null
        // A page's `action` may be a `route()` or `implement()` too (RFC 0019): its spec is `ACTION <pattern>`.
        const action = kind === 'page' && name === 'action'
        const routed = d.kind === 'const' && (kind === 'endpoint' || action) && routeHandler(init)
        if (routed) {
          const hooks = routeHooks(init, file, source, action)
          if (hooks.before || hooks.after || hooks.rules)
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
          if (exported && d.kind === 'const')
            readOption(scan.options, name, init, kind, file, source)
        }
        if (exported) scan.exports.set(name, name)
      }
      return
    }
    if (d.type === 'TSEnumDeclaration' && exported) scan.exports.set(d.id.name, d.id.name)
    if (d.type === 'ClassDeclaration') {
      const element = nameOf(d.superClass)?.startsWith('HTML')
      const why = element ? LANGUAGE.customElement() : LANGUAGE.classDeclaration()
      const refused = new PortableError(why, file, source, d.start)
      const name = nameOf(d.id)
      const isKnown = !element && (declareError(scan, d, refused) || declareClass(scan, d, refused))
      if (!name || !isKnown) {
        if (!beside || element || !name) throw refused
        scan.locals.set(name, { name, kind: 'const', node: d, init: d, refused })
      }
      if (exported) scan.exports.set(isDefault ? 'default' : name, name)
    }
  }
  const aliases = new Map<string, Node>()
  for (const stmt of program.body as Node[]) {
    switch (stmt.type) {
      case 'ImportDeclaration':
        scan.imports.push({ source: stmt.source.value, node: stmt })
        break
      case 'ExportAllDeclaration':
        if (stmt.exportKind !== 'type') scan.reexports.push(...passedOn(scan, stmt))
        break
      case 'ExportNamedDeclaration':
        if (stmt.exportKind === 'type') break
        if (stmt.declaration) declare(stmt.declaration, true)
        else if (stmt.source) scan.reexports.push(...passedOn(scan, stmt))
        else
          for (const spec of stmt.specifiers as Node[]) {
            if (spec.exportKind === 'type') continue
            const local = spec.local.name ?? spec.local.value
            const exported = spec.exported.name ?? spec.exported.value
            aliases.set(exported, spec)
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
        else if (d.type === 'Identifier') {
          aliases.set('default', d)
          scan.exports.set('default', d.name)
        } else if (isFnNode(unwrapTs(d))) {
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
        } else throw new PortableError(MODULES.exportDefault(), file, source, d.start)
        break
      }
      default:
        declare(stmt, false)
    }
  }
  // Resolve aliases after the declarations. Missing hooks must never become an unguarded route.
  const [enums, types] = [enumsOf(program), typesOf(program)]
  for (const [name, at] of aliases) {
    const of = scan.exports.get(name) ?? ''
    const local = scan.locals.get(of)
    if (!local && enums.has(of)) continue
    if (!local && types.has(of)) scan.exports.delete(name)
    else if (!local) {
      const from = kind === 'module' ? importOf(scan, of) : undefined
      if (!from) throw new PortableError(MODULES.exportImported(name), file, source, at.start)
      scan.exports.delete(name)
      scan.reexports.push({ name, ...from, start: at.start })
    } else if (local.kind === 'const')
      readOption(scan.options, name, local.init ?? null, kind, file, source)
  }
  checkOptions(scan, kind)
  declareFunctions(scan)
  scan.clientOnly = kind === 'page' && scan.options.ssr === false
  const found = { clientPage: scan.clientOnly, file, reactive }
  scan.islands = findIslands(program, source, found).sites.map((i) => i.name)
  return scan
}

/** The enums a module exports whose values only running code gives: an import of one doesn't compile. */
export function exportedEnums({ program, exports }: ModuleScan): string[] {
  const enums = enumsOf(program)
  return [...exports.values()].filter((name) => enums.has(name))
}

export interface Resolved {
  /** The scanned module a relative import points to. */
  module?: ModuleScan
}

export interface EmitOptions {
  schemaConstants?: ReadonlySet<Decl>
  /** Resolves a relative import of `scan` to the module it names. */
  resolve: (scan: ModuleScan, source: string) => ModuleScan | undefined
  /** `resolve` knows the packages that are compiled too, not only relative imports. */
  packages?: boolean
  /** Keeps what Rust refuses in the JavaScript beside the program. Without it, the build stops there. */
  beside?: Beside
  /** Islands that failed to translate: rendered client-only. Filled in. */
  clientOnlyIslands?: string[]
  /** See `EmitContext`. Filled in. */
  tsOnly?: string[]
  /** `#[fyrqo::export]` functions by `crate.name` → wrapper path. */
  rustExports?: Map<string, string>
  /** The functions of the program beside the server. */
  programs?: Programs
  /** Cloudflare bindings by name → kind, for `platform.env.X`. */
  bindings?: Record<string, string>
  /**
   * What a file is that `scan` imports: the `ImageSource` of an image (`fyrqo/image`), as the TS build computes it, or
   * the value of a `.json` file. Without it, such an import is `undefined`.
   */
  file?: (scan: ModuleScan, source: string) => unknown
  /** The app has `codecs` in src/hooks.ts: an endpoint may return data, written by `Accept`. */
  codecs?: boolean
  /** Whether an import of `scan` names a package that is a style sheet (`import '@fontsource/inter'`). */
  isStyle?: (scan: ModuleScan, source: string) => boolean
  /** A check next to a dev bundle, where `import.meta.env.DEV` is `true`. In the app that is built it is not. */
  dev?: boolean
  /** The functions that may be there for the browser alone. Filled in. */
  helpers?: BrowserHelpers
  /** The app's modules whose top-level code only browsers need (`browserModules`). */
  browser?: ReadonlySet<ModuleScan>
}

const isHooksCodecs = (scan: ModuleScan, name: string): boolean =>
  scan.kind === 'hooks' && scan.exports.get('codecs') === name

const raise = (error: unknown): never => {
  throw error
}

const HEADER =
  '#[allow(non_upper_case_globals, unused_variables, unused_mut, unused_labels, unused_braces, unused_parens, non_snake_case, unreachable_code, dead_code, unused_imports, clippy::all)]'

export function emitModule(scan: ModuleScan, options: EmitOptions): string {
  const { beside } = options
  checkTopLevel(scan, options)
  const ctx: EmitContext = {
    file: scan.file,
    source: scan.source,
    comparisons: comparisonsOf(scan.program),
    types: objectTypes(scan.program),
    uses: new Set(),
    readStates: [],
    tsOnly: options.tsOnly,
    ...(options.bindings ? { bindings: options.bindings } : {}),
    ...(options.codecs ? { codecs: true } : {}),
    ...(beside
      ? {
          beside: (em, node, at, why, unused) => beside.expression(em, node, at, scan, why, unused),
          again: (call, value, at) => beside.again(scan, call, value, at),
        }
      : {}),
  }
  const scope = new Scope()
  const out: string[] = []
  const loads = new Set<ModuleScan>()
  const boxed = (m: ModuleScan, d: Decl): boolean =>
    (d.kind === 'component' || (d.kind === 'fn' && !!d.async)) &&
    (d.of?.hasThis || callsItself(m, d.of?.name ?? d.name, options.resolve))
  /** The class of the app that `name` is in `m`, unless one of its methods has no form in Rust. */
  const classNamed = (m: ModuleScan, name: string): Instance | undefined => {
    const found = declared(m, name, options.resolve)
    const decl = found?.module.locals.get(found.local)
    if (!found || !decl?.parts || beside?.why(found.module, decl.name)) return undefined
    return instanceOf(found.module, decl, bind, classNamed)
  }
  ctx.classNamed = (name) => classNamed(scan, name)
  const bind = (m: ModuleScan, d: Decl): Binding => {
    const failing = d.error && failingIn(m, d, errors)
    if (failing) return { kind: 'failing', of: failing }
    const of = d.parts && classNamed(m, d.name)
    const make = of && makerIn(m, d, bind)
    if (make) return { kind: 'class', make, of }
    const b = (beside && bindingBeside(m, d, beside)) ?? bindingFor(m, d)
    const { whole } = d
    if (whole && (b.kind === 'value' || b.kind === 'stays')) {
      const member = functionsOf(m, d, bind)
      return b.kind === 'stays'
        ? { ...b, member }
        : { ...b, member, has: (names) => isOwnData(unwrapTs(whole), names) }
    }
    if (b.kind === 'fn' && b.stays) return b
    if (b.kind === 'value') {
      const instance = madeOf(d.init, (name) => classNamed(m, name))
      return instance ? { ...b, instance } : b
    }
    if (b.kind !== 'fn' && b.kind !== 'component') return b
    const own = boxed(m, d) ? { boxed: `super::${m.rust}::${boxedName(declRust(d))}` } : {}
    return b.kind === 'fn'
      ? { ...b, ...own, classNamed: (name) => classNamed(m, name) }
      : { ...b, ...own }
  }
  const errors: ErrorsOf = {
    resolve: options.resolve,
    stays: (m, name) => beside?.why(m, name) !== undefined,
    bind: (m, d) => bind(m, d),
  }
  /** What the name `imported` of `src` is here. */
  const bindImport = (src: string, imported: string, fail: (why: Refusal) => never): Binding => {
    if (src === 'fyrqo/server' && imported === 'HttpError')
      return { kind: 'failing', of: HTTP_ERROR }
    const builtin = builtinName(src, imported)
    if (builtin) return { kind: 'builtin', name: builtin }
    if (src.startsWith('rust:')) {
      const crate = src.slice(5).replace(/-/g, '_').replace(/\//g, '::')
      const wrapper = options.rustExports?.get(`${crate}.${imported}`)
      if (options.rustExports && !wrapper) fail(MODULES.rustExport(src, imported))
      return { kind: 'rust', path: `${crate}::${imported}`, ...(wrapper ? { wrapper } : {}) }
    }
    const program = options.programs?.binding(src, imported)
    if (program) return program === 'missing' ? fail(MODULES.noExport(src, imported)) : program
    const relative = src.startsWith('.') || src.startsWith('/')
    const target = relative || options.packages ? options.resolve(scan, src) : undefined
    if (!target) {
      if (!relative) return { kind: 'npm', source: src, name: imported }
      return fail(unresolved(scan.file, src) ?? MODULES.unresolved(`Cannot resolve "${src}".`))
    }
    loads.add(target)
    const found = exported(target, imported, options.resolve)
    if (!found) return fail(MODULES.noExport(src, imported))
    // A module of the app that passes on what a package or Fyrqo exports.
    if (!found.module) return bindImport(found.source, found.imported, fail)
    const decl = found.module.locals.get(found.local)
    if (decl) return bind(found.module, decl)
    return enumsOf(found.module.program).has(found.local)
      ? { kind: 'enum' }
      : fail(MODULES.noExport(src, imported))
  }
  // Imports.
  for (const imp of scan.imports) {
    const node = imp.node
    if (node.importKind === 'type') continue
    const src = imp.source as string
    if (isStyle(src)) continue
    if (BUILD_FILE.test(src)) {
      const value = options.file?.(scan, src)
      for (const spec of (node.specifiers ?? []) as Node[]) {
        const { items, binding } = fileConstant(scan, spec, value)
        out.push(...items)
        scope.set(spec.local.name, binding)
      }
      continue
    }
    // `import './setup.ts'`: its constants are made, as JavaScript makes them when it loads the module.
    const loaded = (node.specifiers ?? []).length === 0 ? options.resolve(scan, src) : undefined
    if (loaded) loads.add(loaded)
    for (const spec of (node.specifiers ?? []) as Node[]) {
      if (spec.importKind === 'type') continue
      const local = spec.local.name as string
      const fail = (why: Refusal): never => {
        throw new PortableError(why, scan.file, scan.source, spec.start)
      }
      if (spec.type === 'ImportNamespaceSpecifier') {
        scope.set(local, { kind: 'npm', source: src, whole: true })
        continue
      }
      const imported =
        spec.type === 'ImportDefaultSpecifier'
          ? 'default'
          : (spec.imported.name ?? spec.imported.value)
      scope.set(local, bindImport(src, imported, fail))
    }
  }
  for (const { name, imported, source, start } of scan.reexports) {
    const fail = (why: Refusal): never => {
      throw new PortableError(why, scan.file, scan.source, start)
    }
    if (name !== undefined) bindImport(source, imported, fail)
    else if (!options.resolve(scan, source))
      fail(unresolved(scan.file, source) ?? MODULES.exportAllOf(source))
  }
  // Top-level declarations.
  for (const name of enumsOf(scan.program)) scope.set(name, { kind: 'enum' })
  for (const d of scan.locals.values()) scope.set(d.name, bind(scan, d))
  checkHooks(scan, scope)
  nameAbove(scan, scope, errors)
  ctx.errorFields = errorFields(scan, errors)
  const top = new TopLevel(
    ctx,
    scope,
    [...loads].map((m) => m.rust),
  )

  const islandSet = new Set(scan.islands)
  const held = new Held(beside !== undefined)
  for (const d of scan.locals.values()) {
    try {
      if (d.kind === 'rust') {
        const b = bindingFor(scan, d) as { wrapper: string }
        if (options.rustExports && ![...options.rustExports.values()].includes(b.wrapper))
          throw new PortableError(
            MODULES.runtimePair(String(d.rust)),
            scan.file,
            scan.source,
            d.node.start,
          )
        continue
      }
      const made = declRust(d)
      // `export const prerender`: read by the build (`{ entries }` runs in TypeScript there), not a value of the module.
      if (d.kind === 'const' && d.name === 'prerender' && scan.exports.get(d.name) === d.name)
        continue
      // `export const docs`: read by the build for the API reference page (RFC 0031 §7), never at run time.
      if (d.kind === 'const' && d.name === 'docs' && scan.exports.get(d.name) === d.name) continue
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
              MODULES.hookFunction(h.name, d.name),
              scan.file,
              scan.source,
              d.node.start,
            )
        continue
      }
      const { rules: _, ...methodHooks } = scan.options.methods?.[d.name] ?? {}
      for (const h of Object.values(methodHooks).flat())
        if (scan.locals.get(h.name)?.kind !== 'fn')
          throw new PortableError(
            MODULES.methodHook(h.name, d.name),
            scan.file,
            scan.source,
            d.node.start,
          )
      // Schemas (`const User = s.object(…)`) only describe routes: nothing to run.
      if (d.kind === 'const' && (options.schemaConstants?.has(d) || describesApi(d.init, scope)))
        continue
      // Body codecs are the TS runtime's: `codecs` in src/hooks.ts, and each `{ type, decode, encode }` (RFC 0031 §6).
      if (d.kind === 'const' && (isCodecLiteral(d.init) || isHooksCodecs(scan, d.name))) continue
      // Preferences are the reader's: read from the render context, nothing to run here.
      if (preferenceName(scan, d) !== undefined) continue
      const store = storeOf(scan, d)
      if (store) {
        out.push(...emitStore(store, ctx, scope))
        continue
      }
      // The functions of a class of which one has no form in Rust: it stays JavaScript as a whole.
      const ofClass = d.of?.isClass ? scan.locals.get(d.of.name) : undefined
      if (ofClass && beside?.why(scan, ofClass.name)) continue
      if (beside && bindingBeside(scan, d, beside)) {
        out.push(...stayingFn(scan, d, beside))
        continue
      }
      if (d.error) {
        // It extends one that stays: only the JavaScript has such.
        if (!failingIn(scan, d, errors)) orStays(scan, d, beside, () => raise(d.refused))
        continue
      }
      if (d.parts) {
        // One with a field for an instance of a class that stays: only the JavaScript has such.
        const other = [...d.parts.fields.values()].some((type) => {
          const of = declared(scan, type, options.resolve)
          const isClass = of?.module.locals.get(of.local)?.node.type === 'ClassDeclaration'
          return isClass && !classNamed(scan, type)
        })
        if (other && d.refused) orStays(scan, d, beside, () => raise(d.refused))
        continue
      }
      // The functions of the list stand where the code calls them.
      if (d.kind === 'const' && isListed(scan.program, d.name, ctx.comparisons)) continue
      if (d.kind === 'const' || d.kind === 'state') {
        if (d.init && instanceAt(d.init, scope)) handOn(d.init)
        out.push(
          ...orStays(scan, d, beside, () => {
            if (d.refused) raise(d.refused)
            return d.kind === 'const' ? top.constant(d.name, d.init) : top.state(d.name, d.init)
          }),
        )
        continue
      }
      const fn = d.fn as Node
      if (d.kind === 'component') {
        if (boxed(scan, d))
          out.push(
            boxedFn(
              made,
              [
                { name: 'r', type: 'fyrqo::Render' },
                { name: 'props', type: 'fyrqo::Value' },
              ],
              'fyrqo::Result<fyrqo::Value>',
            ),
          )
        const island =
          islandSet.has(d.name) || (d.name === 'default' && islandSet.size > 0 && scan.clientOnly)
        if (scan.clientOnly && (islandSet.has(d.name) || scan.exports.get('default') === d.name)) {
          // A client-only page: the browser renders it, the server never runs its body.
          out.push(
            `pub async fn ${made}(r: fyrqo::Render, props: fyrqo::Value) -> fyrqo::Result<fyrqo::Value> { Ok(fyrqo::Value::Undefined) }`,
          )
          continue
        }
        // The app starts with a module's default component, and a component of its own has run its module by then.
        const load = scan.exports.get('default') === d.name ? 'load()?; ' : ''
        let body: string
        try {
          const shape = scan.exports.get('default') === d.name ? propsOf(scan.kind) : undefined
          body = component(ctx, fn, scope, island, shape)
        } catch (e) {
          if (!(island && e instanceof PortableError)) throw e
          // An island the compiler can't render on the server: the browser renders it.
          options.clientOnlyIslands?.push(`${scan.id}#${d.name}: ${e.message.split('\n')[0]}`)
          out.push(
            `pub async fn ${made}(r: fyrqo::Render, props: fyrqo::Value) -> fyrqo::Result<fyrqo::Value> { let props = fyrqo::js::merge(vec![props, fyrqo::Value::object([("client:only", fyrqo::Value::Bool(true))])]); r.island(${rustStr(scan.id)}, ${rustStr(d.name)}, props, |_r| async { Ok(fyrqo::Value::Undefined) }, None).await }`,
          )
          continue
        }
        if (island) {
          out.push(
            `pub async fn ${made}(r: fyrqo::Render, props: fyrqo::Value) -> fyrqo::Result<fyrqo::Value> { ${load}let p = r.island_props(${rustStr(scan.id)}, &props); r.island(${rustStr(scan.id)}, ${rustStr(d.name)}, props, move |r| ${made}${OWN.body.text}(r, p), None).await }`,
          )
          out.push(
            `async fn ${made}${OWN.body.text}(r: fyrqo::Render, props: fyrqo::Value) -> fyrqo::Result<fyrqo::Value> { ${body} }`,
          )
        } else
          out.push(
            `pub async fn ${made}(r: fyrqo::Render, props: fyrqo::Value) -> fyrqo::Result<fyrqo::Value> { ${load}${body} }`,
          )
        continue
      }
      // Functions: route handlers by export name, helpers otherwise.
      const exported = exportedAs(scan, d)
      const routeFn =
        exported &&
        (((scan.kind === 'page' || scan.kind === 'layout') &&
          (exported === 'loader' || exported === 'action')) ||
          (exported === 'guard' &&
            (scan.kind === 'page' || scan.kind === 'layout' || scan.kind === 'endpoint')))
      const endpoint =
        exported &&
        scan.kind === 'endpoint' &&
        /^(GET|POST|PUT|PATCH|DELETE|OPTIONS)$/.test(exported)
      const hook = exported === 'handle' && scan.kind === 'hooks'
      const channelFn = exported && scan.kind === 'channel'
      const jobFn = exported === 'default' && scan.kind === 'job'
      const role = hookRole(scan.options, d.name)
      if (role === 'before') {
        out.push(
          `pub async fn ${made}(ctx: std::sync::Arc<fyrqo::Ctx>) -> fyrqo::Result<fyrqo::app::Before> { load()?; ${handler(ctx, fn, scope, 'before')} }`,
        )
      } else if (role === 'after') {
        out.push(
          `pub async fn ${made}(ctx: std::sync::Arc<fyrqo::Ctx>, response: fyrqo::Response) -> fyrqo::Result<fyrqo::Response> { load()?; ${handler(ctx, fn, scope, 'after')} }`,
        )
      } else if (channelFn) {
        // Channel handlers: `(conn)` for join/leave, `(conn, data)` for events and calls.
        const em = new Emitter(ctx, { async: true, ret: [{ kind: 'fn' }], island: false })
        const inner = scope.child()
        const [c, data] = fn.params as Node[]
        const cp = c ? (c.type === 'TSParameterProperty' ? c.parameter : c) : undefined
        if (cp && cp.type !== 'Identifier')
          throw new PortableError(CONTEXT.connectionName(), ctx.file, ctx.source, cp.start)
        if (cp) inner.set(cp.name, { kind: 'conn', variable: 'conn' })
        const binds = data ? taking(em.bind(data, param('data'), inner)) : ''
        out.push(
          `pub async fn ${made}(conn: fyrqo::realtime::Conn, data: fyrqo::Value) -> fyrqo::Result<fyrqo::Value> { load()?; ${binds} ${functionBody(bodyOf(em, fn, inner, []))} }`,
        )
      } else if (jobFn) {
        out.push(
          `pub async fn ${made}(ctx: std::sync::Arc<fyrqo::Ctx>, payload: fyrqo::Value) -> fyrqo::Result<fyrqo::Value> { load()?; ${handler(ctx, fn, scope, 'job')} }`,
        )
      } else if (routeFn || endpoint) {
        const emit = () => handler(ctx, fn, scope, endpoint ? 'response' : 'data')
        // What a guard decides holds for the whole request: it runs in the program.
        const body =
          beside && exported !== 'guard'
            ? beside.route(scan, d, endpoint ? 'endpoint' : 'load', emit)
            : emit()
        out.push(
          `pub async fn ${made}(ctx: std::sync::Arc<fyrqo::Ctx>) -> fyrqo::Result<fyrqo::${endpoint ? 'Response' : 'Value'}> { load()?; ${body} }`,
        )
      } else if (hook) {
        out.push(
          `pub async fn ${made}(ctx: std::sync::Arc<fyrqo::Ctx>, __next: fyrqo::Next) -> fyrqo::Result<fyrqo::Response> { load()?; ${handler(ctx, fn, scope, 'hook')} }`,
        )
      } else {
        const runs = given(scan.kind, exported)
        const emit = () => plainFn(ctx, scope, fn, made, !!d.async, runs, boxed(scan, d))
        const own = { mod: scan.rust, name: made, waits: !!d.async, params: d.params ?? 0 }
        const isHelper = !d.of && (!exported || scan.kind === 'module')
        const code =
          isHelper && options.helpers ? () => options.helpers?.code(own, emit) ?? [] : emit
        out.push(...(runs ? emit() : orStays(scan, ofClass ?? d, beside, code)))
      }
    } catch (error) {
      held.hold(error)
    }
  }
  held.release()
  out.push(top.load())
  return `${HEADER}\npub mod ${scan.rust} {\n${out.join('\n\n')}\n}\n`
}

/** A component's body. `shape`: the members of the props the runtime gives it. */
function component(
  ctx: EmitContext,
  fn: Node,
  scope: Scope,
  island: boolean,
  shape: Shape | undefined,
): string {
  const em = new Emitter(ctx, { async: true, ret: [{ kind: 'fn' }], island, render: true })
  const inner = scope.child()
  const takes = em.bind(fn.params[0], param('props'), inner, { shape, known: 'object' })
  return functionBody(bodyOf(em, fn, inner, takes))
}
