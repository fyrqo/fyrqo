import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseSync } from 'oxc-parser'
import { BROWSER_DEFINE, compile, envReads, type ModuleFiles, mayReadEnv } from '#compiler'
import { SERVER_ONLY_DIR, SRC_DIR } from '#config/defaults'
import { within } from '#config/fs'
import type { ResolverOptions } from './module-resolver.ts'
import { appModules, reactiveModules } from './reactive-modules.ts'

/** Options for the Fyrqo component compiler in a Vite project. */
export interface FyrqoViteOptions {
  /** Select JSX modules by their project-relative path with forward slashes. */
  include?: (id: string) => boolean
  /** Additional project-relative folders that must never reach the browser. */
  serverOnly?: readonly string[]
  /** Component names discovered on each compilation, including an empty list after the last one is removed. */
  onIslands?: (id: string, names: readonly string[], mode: 'dom' | 'ssr') => void
}

interface ViteConfig {
  root: string
  env: Record<string, unknown>
  envPrefix?: string | string[] | undefined
  define?: Record<string, unknown> | undefined
  resolve?: Pick<ResolverOptions, 'alias'>
}
interface TransformContext {
  ssr?: boolean | undefined
}
/** The dev server's modules, of which this plugin needs only which file each comes from. */
interface HotContext<Module> {
  environment: { moduleGraph: { getModulesByFile(file: string): Iterable<Module> | undefined } }
}

const DOM = 'virtual:fyrqo/dom'
const SSR = 'virtual:fyrqo/ssr'
const SERVER = /^fyrqo\/(?:server(?:-only)?|openapi|serve|vite(?:\/server)?|adapters\/.+)(?:[?#]|$)/
const ASSET = /[?&](?:raw|url|worker|sharedworker|inline)(?:[=&#]|$)/

function checkEnv(file: string, code: string, config: ViteConfig): void {
  // Vitest runs a browser's modules in Node, which has the variables.
  if (!mayReadEnv(code) || process.env.VITEST) return
  const { program } = parseSync(file, code, { lang: /\.[jt]sx$/.test(file) ? 'tsx' : 'ts' })
  const prefixes = [config.envPrefix ?? []].flat()
  for (const { object, name } of envReads(program)) {
    if (
      object === 'process.env'
        ? name === 'NODE_ENV'
        : name === 'SSR' ||
          Object.hasOwn(config.env, name) ||
          prefixes.some((p) => p && name.startsWith(p))
    )
      continue
    const read = `${object}.${name}`
    // What the app puts into the bundle itself.
    if ([read, object].some((key) => Object.hasOwn(config.define ?? {}, key))) continue
    throw new Error(
      `[fyrqo] ${file}: ${read} is not a public Vite variable. For a value that everybody may read, set define: { '${read}': JSON.stringify(…) } in the Vite config, or give it a name with envPrefix (${prefixes.join(', ')})`,
    )
  }
}

/** The source map of code that has each statement on its line of the source. */
function lineMap(file: string, source: string, code: string) {
  const lines = Math.min(source.split('\n').length, code.split('\n').length)
  // One entry a line: the first column, in the same line of the source.
  const mappings = Array.from({ length: lines }, (_, i) => (i ? 'AACA' : 'AAAA')).join(';')
  return { version: 3 as const, names: [], sources: [file], sourcesContent: [source], mappings }
}

/** Compile Fyrqo components for Vite's browser and SSR environments. No Vite import is needed. */
export function fyrqo(options: FyrqoViteOptions = {}) {
  let config: ViteConfig
  let dirs: string[]
  /** The components whose hooks led to a file, by that file. */
  const callers = new Map<string, Set<string>>()
  /** The app's modules, as the hooks led to them. Read again when a file has changed. */
  let files: ModuleFiles | undefined
  const renew = (): void => {
    files = undefined
  }
  return {
    name: 'fyrqo',
    enforce: 'pre' as const,
    config() {
      // The app, the helpers and its components must share the very same signals and render context.
      return {
        resolve: { dedupe: ['fyrqo'] },
        optimizeDeps: {
          exclude: ['fyrqo'],
          // Vite scans JSX before transform hooks. Avoid a phantom React dependency in a pure Fyrqo app.
          ...(options.include
            ? {}
            : { rolldownOptions: { transform: { jsx: { importSource: 'fyrqo' } } } }),
        },
        ssr: { noExternal: ['fyrqo'] },
        // Vite bundles a worker with these alone: the same rules hold for what it imports. The app's own list stays.
        worker: { plugins: (): { name: string }[] => [fyrqo(options)] },
        environments: { client: { define: BROWSER_DEFINE } },
      }
    },
    configResolved(resolved: ViteConfig) {
      config = resolved
      dirs = [join(SRC_DIR, SERVER_ONLY_DIR), ...(options.serverOnly ?? [])].map((d) =>
        join(config.root, d),
      )
    },
    resolveId(source: string, _importer?: string, context?: TransformContext) {
      if (!context?.ssr && (source === SSR || SERVER.test(source))) {
        throw new Error(`[fyrqo] ${source} is server-only`)
      }
      if (source === DOM) return fileURLToPath(import.meta.resolve('#dom'))
      if (source === SSR) return fileURLToPath(import.meta.resolve('#server/runtime'))
      return null
    },
    transform(source: string, id: string, context?: TransformContext) {
      const suffix = id.search(/[?#]/)
      const file = suffix < 0 ? id : id.slice(0, suffix)
      if (!isAbsolute(file)) return null
      const mode = context?.ssr ? 'ssr' : 'dom'
      if (
        mode === 'dom' &&
        (/\.server\.[cm]?[jt]sx?$/.test(file) || dirs.some((d) => within(d, file)))
      ) {
        throw new Error(`[fyrqo] ${relative(config.root, file)} is server-only`)
      }
      if (!within(config.root, file)) return null
      const path = relative(config.root, file).split(sep).join('/')
      if (/(?:^|\/)node_modules\//.test(path)) return null
      if (!/\.[cm]?[jt]sx?$/.test(file) || ASSET.test(id)) return null
      // Another plugin's file, with the variables that its framework knows.
      if (options.include?.(path) === false) return null
      if (!/\.[jt]sx$/.test(file)) {
        if (mode === 'dom') checkEnv(file, source, config)
        return null
      }
      files ??= appModules({ root: config.root, alias: config.resolve?.alias })
      const { read, ...known } = files
      const { code, islands } = compile(source, file, {
        mode,
        keepLines: true,
        id: path,
        domRuntime: DOM,
        ssrRuntime: SSR,
        reactive: reactiveModules({
          ...known,
          read(hook) {
            callers.set(hook, (callers.get(hook) ?? new Set()).add(file))
            return read(hook)
          },
        }),
      })
      // The client compiler has first removed route loaders, actions and their private imports.
      if (mode === 'dom') checkEnv(file, code, config)
      options.onIslands?.(path, islands, mode)
      return { code, map: lineMap(file, source, code) }
    },
    /** A new build and a changed file (`hotUpdate` follows): the hooks are read again. */
    buildStart: renew,
    watchChange: renew,
    /** Vite keeps the compiled importers of an edited file. A hook decides what its callers are: compile them again. */
    hotUpdate<Module>(
      this: HotContext<Module>,
      { file, modules }: { file: string; modules: Module[] },
    ): Module[] | undefined {
      const { moduleGraph } = this.environment
      const again = [...(callers.get(resolve(file)) ?? [])].flatMap((caller) => [
        ...(moduleGraph.getModulesByFile(caller) ?? []),
      ])
      return again.length > 0 ? [...new Set([...modules, ...again])] : undefined
    },
  }
}
