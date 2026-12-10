import { relative } from 'node:path'
import type { BunPlugin } from 'bun'
import { parseSync } from 'oxc-parser'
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
}

/** Fails the build (`'error'`) or warns about route ids that name another route. */
function report(issues: RouteIdIssue[] | undefined, level: 'error' | 'warn' | false): void {
  if (!issues || issues.length === 0 || !level) return
  const text = issues.map((i) => `${i.message}\n${i.frame}`).join('\n\n')
  if (level === 'error') throw new CompileError(text)
  console.warn(`[fyrqo] ${text}`)
}

/** Bun bundler plugin that compiles `.tsx`/`.jsx` with the Fyrqo compiler. */
export function fyrqoPlugin(options: FyrqoPluginOptions): BunPlugin {
  const routes = options.routes
  const check = routes && routes.checkIds !== false ? routes : undefined
  return {
    name: `fyrqo:${options.mode}`,
    setup(build) {
      build.onLoad({ filter: /\.[jt]sx$/ }, async (args) => {
        const source = await Bun.file(args.path).text()
        const id = relative(options.root, args.path).split('\\').join('/')
        const routeFile = check ? routeFileId(check.dir, args.path) : undefined
        const i18n = options.i18n?.(args.path)
        const result = compile(source, args.path, {
          mode: options.mode,
          id,
          ...(routeFile ? { routeFile } : {}),
          ...(i18n ? { i18n } : {}),
        })
        if (result.messages) options.onMessages?.(args.path, result.messages)
        report(result.routeIdIssues, check?.checkIds ?? false)
        if (result.islands.length > 0) options.onIslands?.(args.path, id, result.islands)
        return { contents: result.code, loader: args.path.endsWith('.jsx') ? 'js' : 'ts' }
      })
      // `+server.ts` (no JSX): checked, not compiled.
      if (check)
        build.onLoad({ filter: /[\\/]\+(server|page|layout)\.[jt]s$/ }, async (args) => {
          const source = await Bun.file(args.path).text()
          const routeFile = routeFileId(check.dir, args.path)
          if (routeFile) {
            const program = parseSync(args.path, source, { lang: 'ts' }).program
            report(routeIdIssues(source, args.path, program, routeFile), check.checkIds)
          }
          return { contents: source, loader: args.path.endsWith('.js') ? 'js' : 'ts' }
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
