import { realpathSync } from 'node:fs'
import { relative, sep } from 'node:path'
import type { BunPlugin } from 'bun'
import { parseSync } from 'oxc-parser'
import { type EnvOptions, inlineEnv, mayReadEnv } from './env.ts'
import type { ExtractedMessage, LocalizeOptions } from './i18n.ts'
import { type RouteIdIssue, routeFileId, routeIdIssues } from './routes.ts'
import { CompileError, type CompileMode, compile } from './transform.ts'

export interface FyrqoPluginOptions {
  mode: CompileMode
  /** Project root; island ids are paths relative to it. */
  root: string
  /** Called with every module that contains islands, for building the client manifest. */
  onIslands?: (file: string, id: string, names: string[]) => void
  /** Called for every `.css` file imported in ssr mode; the import itself becomes empty. */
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
}

/** Fails the build (`'error'`) or warns about route ids that name another route. */
function report(issues: RouteIdIssue[] | undefined, level: 'error' | 'warn' | false): void {
  if (!issues || issues.length === 0 || !level) return
  const text = issues.map((i) => `${i.message}\n${i.frame}`).join('\n\n')
  if (level === 'error') throw new CompileError(text)
  console.warn(`[fyrqo] ${text}`)
}

/** A module of an installed package. */
const IN_PACKAGE = /[\\/]node_modules[\\/]/
/** Scripts without JSX that are not in a package: only these are read here, the rest Bun loads itself. */
const APP_SCRIPT = /^(?!.*[\\/]node_modules[\\/]).*\.[cm]?[jt]s$/

function realPath(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

/** `+server.ts`, `+page.ts`, `+layout.ts`: route files without JSX. */
const ROUTE_SCRIPT = /[\\/]\+(server|page|layout)\.[jt]s$/

/** Bun bundler plugin that compiles `.tsx`/`.jsx` with the Fyrqo compiler. */
export function fyrqoPlugin(options: FyrqoPluginOptions): BunPlugin {
  const routes = options.routes
  const check = routes && routes.checkIds !== false ? routes : undefined
  // The app's own modules: a package's reads of `process.env` are its own business (and never inlined).
  // Bun names modules by their real path, so the root is compared as one too.
  const appRoot = realPath(options.root) + sep
  const envOf = (file: string): EnvOptions | undefined =>
    options.env && file.startsWith(appRoot) && !IN_PACKAGE.test(file) ? options.env : undefined
  return {
    name: `fyrqo:${options.mode}`,
    setup(build) {
      build.onLoad({ filter: /\.[jt]sx$/ }, async (args) => {
        const source = await Bun.file(args.path).text()
        const id = relative(options.root, args.path).split('\\').join('/')
        const routeFile = check ? routeFileId(check.dir, args.path) : undefined
        const i18n = options.i18n?.(args.path)
        const env = envOf(args.path)
        const result = compile(source, args.path, {
          mode: options.mode,
          id,
          ...(routeFile ? { routeFile } : {}),
          ...(i18n ? { i18n } : {}),
          ...(env ? { env } : {}),
        })
        if (result.messages) options.onMessages?.(args.path, result.messages)
        if (result.serverEnv) options.onServerEnv?.(args.path, result.serverEnv)
        report(result.routeIdIssues, check?.checkIds ?? false)
        if (result.islands.length > 0) options.onIslands?.(args.path, id, result.islands)
        return { contents: result.code, loader: args.path.endsWith('.jsx') ? 'js' : 'ts' }
      })
      // Modules without JSX are not compiled: route files are checked, and public variables inlined.
      if (check || options.env)
        build.onLoad({ filter: APP_SCRIPT }, async (args) => {
          const routeFile =
            check && ROUTE_SCRIPT.test(args.path) ? routeFileId(check.dir, args.path) : undefined
          const env = envOf(args.path)
          if (!routeFile && !env) return undefined
          const source = await Bun.file(args.path).text()
          const reads = env !== undefined && mayReadEnv(source)
          // Nothing to do: Bun loads the file itself.
          if (!routeFile && !reads) return undefined
          const program = parseSync(args.path, source, { lang: 'ts' }).program
          if (check && routeFile)
            report(routeIdIssues(source, args.path, program, routeFile), check.checkIds)
          let code = source
          if (env && reads) {
            const inlined = inlineEnv(source, program, env)
            code = inlined.code
            if (inlined.serverOnly.length > 0) options.onServerEnv?.(args.path, inlined.serverOnly)
          }
          return { contents: code, loader: /\.[cm]?js$/.test(args.path) ? 'js' : 'ts' }
        })
      if (options.mode === 'ssr' && options.onCss) {
        const onCss = options.onCss
        build.onLoad({ filter: /\.css$/ }, (args) => {
          onCss(args.path)
          return { contents: '', loader: 'js' }
        })
      }
    },
  }
}
