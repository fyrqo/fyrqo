import { relative } from 'node:path'
import type { BunPlugin } from 'bun'
import { type CompileMode, compile } from './transform.ts'

export interface FyrqoPluginOptions {
  mode: CompileMode
  /** Project root; island ids are paths relative to it. */
  root: string
  /** Called with every module that contains islands, for building the client manifest. */
  onIslands?: (file: string, id: string, names: string[]) => void
  /** Called for every `.css` file imported in ssr mode; the import itself becomes empty. */
  onCss?: (file: string) => void
}

/** Bun bundler plugin that compiles `.tsx`/`.jsx` with the Fyrqo compiler. */
export function fyrqoPlugin(options: FyrqoPluginOptions): BunPlugin {
  return {
    name: `fyrqo:${options.mode}`,
    setup(build) {
      build.onLoad({ filter: /\.[jt]sx$/ }, async (args) => {
        const source = await Bun.file(args.path).text()
        const id = relative(options.root, args.path).split('\\').join('/')
        const result = compile(source, args.path, { mode: options.mode, id })
        if (result.islands.length > 0) options.onIslands?.(args.path, id, result.islands)
        return { contents: result.code, loader: args.path.endsWith('.jsx') ? 'js' : 'ts' }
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
