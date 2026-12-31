import { existsSync, readFileSync } from 'node:fs'
import { dirname, relative, sep } from 'node:path'
import type { BunPlugin, OnResolveArgs } from 'bun'
import { parseSync } from 'oxc-parser'
import { realPath } from '#config/fs'
import type { TrailingSlash } from '#config/paths'
import { CodeFiles } from './code-files.ts'
import { type EnvOptions, inlineEnv, mayReadEnv } from './env.ts'
import { type ExtractedMessage, type LocalizeOptions, localize } from './i18n.ts'
import type { HookCall } from './islands.ts'
import { OUTBOUND_IMPORT, readsGlobalFetch } from './outbound.ts'
import type { ReactiveLookup } from './reactive-imports.ts'
import { type RouteIdIssue, routeFileId, routeIdIssues, slashedLinks } from './routes.ts'
import { browserPart } from './server-exports.ts'
import { CompileError, type CompileMode, compile } from './transform.ts'

export interface FyrqoPluginOptions {
  mode: CompileMode
  transform?: typeof compile
  /** Project root; island ids are paths relative to it. */
  root: string
  /** Changes a module's source before it is compiled. */
  source?: (file: string, source: string) => string
  /** Changes a module's code after it was compiled. */
  output?: (file: string, code: string) => string
  /** Called with every module that contains islands, for building the client manifest. */
  onIslands?: (file: string, id: string, names: string[]) => void
  /** Says whether an imported hook uses reactive state: one for the server and the browser build of an app. */
  reactive?: ReactiveLookup
  /** Called with the components of a module that only an imported hook makes islands, or would. */
  onHooks?: (id: string, calls: HookCall[]) => void
  /** Called with the route files whose default export can be a component of another file. */
  onPassesOn?: (file: string) => void
  /** Called for every imported `.css` file; the import itself becomes empty. */
  onCss?: (file: string) => void
  /**
   * `src/routes`, and what to do when a route file's `PageProps<'/x'>` (or `LayoutProps`,
   * `RequestContext`, `EndpointHandler`) names another route: fail, warn, or nothing.
   */
  routes?: { dir: string; checkIds: 'error' | 'warn' | false }
  /** `i18n`: the localize options of a file (ids from the build's catalogs), or none to leave it. */
  i18n?: (file: string) => LocalizeOptions | undefined
  /** Called with the messages of every compiled file (with `i18n`). */
  onMessages?: (file: string, messages: ExtractedMessage[]) => void
  /**
   * Public environment variables (RFC 0015): `import.meta.env.<prefix>NAME` is inlined in the app's own modules
   * (those under `root`, outside `node_modules`).
   */
  env?: EnvOptions
  /**
   * Called with the other variables an app module reads (`process.env.SECRET`), once its server exports are
   * removed. The browser build fails on them; the server build has no use for it.
   */
  onServerEnv?: (file: string, reads: string[]) => void
  /** `app.trailingSlash`: what `href()` makes of a path. */
  slashes?: TrailingSlash | undefined
  /** Browser build: which route files it takes whole, and which it cuts down to their islands. */
  cuts?: RouteCuts
}

/**
 * The route files of one browser build. A file is cut down to its islands, unless another module of the build
 * imports it. That import may be read after the file was cut (`late`): then the build runs once more.
 */
export class RouteCuts {
  readonly files = new CodeFiles()
  private readonly imported = new Set<string>()
  private readonly cut = new Set<string>()

  /**
   * Records the route files that a module imports. Read from its source, not with a resolve hook: a hook that matches a
   * package's name and leaves it to Bun makes Bun 1.4 forget the package's `sideEffects`, and then every module of the
   * package that the app does not use stays in the browser's files.
   */
  read(source: string, from: string): void {
    for (const [, , path = ''] of source.matchAll(IMPORT)) {
      if (!ROUTE_IMPORT.test(path)) continue
      try {
        const file = Bun.resolveSync(path, dirname(from)).replace(/\?.*$/, '')
        if (ROUTE_FILE.test(file)) this.imported.add(file)
      } catch {
        // The bundler reports an import that leads nowhere.
      }
    }
  }

  /** Whether `file`, read now, gives its islands only. */
  only(file: string): boolean {
    if (this.imported.has(file)) return false
    this.cut.add(file)
    return true
  }

  /** Whether a file was cut that turned out to be imported. Starts over, with those known. */
  late(): boolean {
    const late = [...this.cut].some((file) => this.imported.has(file))
    this.cut.clear()
    return late
  }
}

/** Fails the build (`'error'`) or warns about route ids that name another route, once by `told`. */
function report(
  issues: RouteIdIssue[] | undefined,
  level: 'error' | 'warn' | false,
  told: Set<string>,
): void {
  if (!issues || issues.length === 0 || !level) return
  const text = issues.map((i) => `${i.message}\n${i.frame}`).join('\n\n')
  if (level === 'error') throw new CompileError(text)
  if (!told.has(text)) console.warn(`[fyrqo] ${text}`)
  told.add(text)
}

/** A module of an installed package. */
const IN_PACKAGE = /[\\/]node_modules[\\/]/
/** Scripts without JSX that are not in a package: only these are read here, the rest Bun loads itself. */
const APP_SCRIPT = /^(?!.*[\\/]node_modules[\\/]).*\.[cm]?[jt]s$/

/** `+server.ts`, `+page.ts`, `+layout.ts`: route files without JSX. */
const ROUTE_SCRIPT = /[\\/]\+(server|page|layout)\.[jt]s$/
/** Those that answer with HTML, so may be imported by an island. */
const PAGE_SCRIPT = /[\\/]\+(?!server\.)[\w-]+\.[jt]s$/
/** What a module imports: `from '…'`, `import '…'`, `import('…')`, `require('…')`. One in a comment does no harm. */
const IMPORT = /\b(?:from|import|require)\s*\(?\s*(['"`])([^'"`\n]+)\1/g
/** An import that may lead to a route file: `../routes/+layout.tsx`, `./+page`, a name of the app's own (`#layout`). */
const ROUTE_IMPORT = /(^|[\\/])\+[\w-]+(\.[jt]sx?)?(\?.*)?$|^(?!fyrqo(\/|$))[^./\\]/
const ROUTE_FILE = /[\\/]\+[^\\/]+$/

/**
 * The namespace of a stylesheet that a module wants as text, for the shadow root of an element:
 * `import css from './card.css' with { type: 'text' }`. No page shows its rules.
 */
const CSS_TEXT = 'css-text'
/** The file that an input of a build is. */
export const inputFile = (input: string): string => input.replace(/^css-text:(.+)\?text$/, '$1')
/** An import of a stylesheet and its `type`, also in an `import('…', { with: … })`. */
const CSS_TYPE =
  /(['"`])([^'"`\n]+\.css)\1[\s,{]*with[\s:]*\{\s*['"]?type['"]?\s*:\s*['"](\w+)['"]/g

/** Whether a module imports a stylesheet as text. Bun 1.4 does not tell a plugin, so the module is read there. */
function wantsText({ with: attributes, path, importer }: OnResolveArgs): boolean {
  if (attributes) return attributes.type === 'text'
  const code = existsSync(importer) ? readFileSync(importer, 'utf8') : ''
  return [...code.matchAll(CSS_TYPE)].some(([, , css, type]) => css === path && type === 'text')
}

/** Bun bundler plugin that compiles `.tsx`/`.jsx` with the Fyrqo compiler. */
export function fyrqoPlugin(options: FyrqoPluginOptions): BunPlugin {
  const routes = options.routes
  const check = routes && routes.checkIds !== false ? routes : undefined
  // The app's own modules: a package's reads of `process.env` are its own business (and never inlined).
  // Bun names modules by their real path, so the root is compared as one too.
  const appRoot = realPath(options.root) + sep
  const ownModule = (file: string): boolean => file.startsWith(appRoot) && !IN_PACKAGE.test(file)
  const envOf = (file: string): EnvOptions | undefined =>
    options.env && ownModule(file) ? options.env : undefined
  // The server bundle: the app's own `fetch` calls get `server.fetch`'s limits (RFC 0025, `./outbound.ts`).
  const ssr = options.mode === 'ssr'
  const outbound = (file: string, source: string): string =>
    ssr && ownModule(file) && readsGlobalFetch(file, source) ? OUTBOUND_IMPORT : ''
  const unchanged = (_file: string, source: string): string => source
  const { source: given = unchanged, output = unchanged, slashes } = options
  const change = (file: string, source: string): string =>
    ownModule(file) ? slashedLinks(file, given(file, source), slashes) : given(file, source)
  // A server can be bundled more than once.
  const told = new Set<string>()
  return {
    name: `fyrqo:${options.mode}`,
    setup(build) {
      const { cuts } = options
      build.onLoad({ filter: /\.[jt]sx$/ }, async (args) => {
        const source = change(args.path, await Bun.file(args.path).text())
        if (!IN_PACKAGE.test(args.path)) cuts?.read(source, args.path)
        const id = relative(options.root, args.path).split('\\').join('/')
        const routeFile = check ? routeFileId(check.dir, args.path) : undefined
        const i18n = options.i18n?.(args.path)
        const env = envOf(args.path)
        const result = (options.transform ?? compile)(source, args.path, {
          mode: options.mode,
          id,
          ...(routeFile ? { routeFile } : {}),
          ...(i18n ? { i18n } : {}),
          ...(env ? { env } : {}),
          ...(options.reactive ? { reactive: options.reactive } : {}),
          ...(cuts?.only(args.path) ? { islandsOnly: true, files: cuts.files } : {}),
        })
        if (result.hooks) options.onHooks?.(id, result.hooks)
        if (result.passesOn) options.onPassesOn?.(args.path)
        if (result.messages) options.onMessages?.(args.path, result.messages)
        if (result.serverEnv) options.onServerEnv?.(args.path, result.serverEnv)
        report(result.routeIdIssues, check?.checkIds ?? false, told)
        if (result.islands.length > 0) options.onIslands?.(args.path, id, result.islands)
        return {
          contents: output(args.path, result.code) + outbound(args.path, source),
          loader: args.path.endsWith('.jsx') ? 'js' : 'ts',
        }
      })
      // In modules without JSX, declared scripts are localized, route files checked, public variables inlined, and `fetch`
      // bounded on the server.
      if (check || options.env || ssr || options.i18n || cuts || slashes === 'always')
        build.onLoad({ filter: APP_SCRIPT }, async (args) => {
          const kind = ROUTE_SCRIPT.exec(args.path)?.[1]
          // Without JSX, a page or a layout passes on a component of another file.
          if (kind === 'page' || kind === 'layout') options.onPassesOn?.(args.path)
          const routeFile = check && kind ? routeFileId(check.dir, args.path) : undefined
          const env = envOf(args.path)
          const i18n = options.i18n?.(args.path)
          const page = !ssr && PAGE_SCRIPT.test(args.path)
          if (!i18n && !routeFile && !page && !cuts && !ownModule(args.path)) return undefined
          const text = await Bun.file(args.path).text()
          const changed = change(args.path, text)
          cuts?.read(changed, args.path)
          // A browser module imports from this page or layout: not what runs on the server.
          const source = page
            ? browserPart(changed, parseSync(args.path, changed, { lang: 'ts' }).program, args.path)
            : changed
          const reads = env !== undefined && mayReadEnv(source)
          let code = source
          if (routeFile || reads) {
            const program = parseSync(args.path, source, { lang: 'ts' }).program
            if (check && routeFile)
              report(routeIdIssues(source, args.path, program, routeFile), check.checkIds, told)
            if (env && reads) {
              const inlined = inlineEnv(source, program, env)
              code = inlined.code
              if (inlined.serverOnly.length > 0)
                options.onServerEnv?.(args.path, inlined.serverOnly)
            }
          }
          if (i18n) {
            const localized = localize(code, args.path, i18n)
            options.onMessages?.(args.path, localized.messages)
            code = localized.code
          }
          const contents = output(args.path, code) + outbound(args.path, source)
          // Nothing to do: Bun loads the file itself.
          if (contents === text) return undefined
          return { contents, loader: /\.[cm]?js$/.test(args.path) ? 'js' : 'ts' }
        })
      const { onCss } = options
      if (onCss) {
        build.onResolve({ filter: /\.css$/ }, (args) =>
          wantsText(args)
            ? // A path of its own: Bun 1.4 has one module for a path, and the file can be a page's stylesheet too.
              { path: `${Bun.resolveSync(args.path, args.resolveDir)}?text`, namespace: CSS_TEXT }
            : undefined,
        )
        build.onLoad({ filter: /\?text$/, namespace: CSS_TEXT }, async ({ path }) => ({
          contents: await Bun.file(path.slice(0, -'?text'.length)).text(),
          loader: 'text',
        }))
        build.onLoad({ filter: /\.css$/ }, (args) => {
          onCss(args.path)
          return { contents: '', loader: 'js' }
        })
      }
    },
  }
}
