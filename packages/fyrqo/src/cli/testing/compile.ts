import { mkdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import type { BunPlugin } from 'bun'
import { compile } from '#compiler'
import { reactiveModules } from '../reactive-modules.ts'
import { areaSpecifier } from '../resolve.ts'

const here = import.meta.dir
const runtime = (area: string): string => Bun.resolveSync(areaSpecifier(area), here)

/** A route module (`+page.tsx`, `+layout.tsx`, `+server.tsx`…): its loaders and actions are what a test calls. */
const ROUTE_FILE = /[\\/]\+[\w.-]+\.[jt]sx$/

/**
 * Compiles an app's `.tsx`/`.jsx` (and the tests themselves) as the browser build does, so a test can render
 * components and islands with their signals live. Route modules compile as the server build does instead, so
 * their `loader`, `action` and handlers are there to call. Registered by `fyrqo/test/dom`.
 */
export function browserCompile(root: string): BunPlugin {
  const domRuntime = runtime('@fyrqo/dom')
  const ssrRuntime = runtime('@fyrqo/server/runtime')
  const reactive = reactiveModules()
  return {
    name: 'fyrqo:test-dom',
    setup(build) {
      build.onLoad({ filter: /\.[jt]sx$/ }, async (args) => {
        if (args.path.includes(`${'/'}node_modules${'/'}`)) return undefined
        const source = await Bun.file(args.path).text()
        const id = relative(root, args.path).split('\\').join('/')
        const { code } = ROUTE_FILE.test(args.path)
          ? compile(source, args.path, { mode: 'ssr', id, ssrRuntime, reactive })
          : compile(source, args.path, { mode: 'dom', id, domRuntime, reactive })
        return { contents: code, loader: args.path.endsWith('.jsx') ? 'js' : 'ts' }
      })
    },
  }
}

let seq = 0

/**
 * Imports `file` as the server build compiles it (server rendering, server exports kept). Bundled into the
 * app's work folder, so its own imports resolve as they do in the app.
 */
export async function importForServer(
  file: string,
  root = process.cwd(),
): Promise<Record<string, unknown>> {
  const outdir = join(root, '.fyrqo', 'test', String(process.pid))
  mkdirSync(outdir, { recursive: true })
  const ssrRuntime = runtime('@fyrqo/server/runtime')
  const reactive = reactiveModules()
  const out = await Bun.build({
    entrypoints: [file],
    outdir,
    naming: `m${seq++}-[hash].js`,
    target: 'bun',
    format: 'esm',
    // Packages (fyrqo itself among them) load from the app at run time: one copy of signals and stores.
    packages: 'external',
    plugins: [
      {
        name: 'fyrqo:test-ssr',
        setup(build) {
          build.onResolve({ filter: /.*/ }, (args) =>
            args.path === ssrRuntime ? { path: ssrRuntime, external: true } : undefined,
          )
          build.onLoad({ filter: /\.[jt]sx$/ }, async (args) => {
            const source = await Bun.file(args.path).text()
            const id = relative(root, args.path).split('\\').join('/')
            const { code } = compile(source, args.path, { mode: 'ssr', id, ssrRuntime, reactive })
            return { contents: code, loader: args.path.endsWith('.jsx') ? 'js' : 'ts' }
          })
        },
      },
    ],
    throw: false,
  })
  const path = out.outputs[0]?.path
  if (!out.success || !path)
    throw new Error(
      `[fyrqo/test] ${file} did not build:\n${out.logs.map((l) => l.message).join('\n')}`,
    )
  return import(path)
}
