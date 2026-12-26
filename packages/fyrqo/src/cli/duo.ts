/**
 * Functions in an app's own `.duo` files (Duoryn, RFC 0046), imported with `import { total } from 'duo:lib/prices'`,
 * which is `src/lib/prices.duo`. They run as WebAssembly wherever the app's JavaScript runs: in the server, in a Worker,
 * in an island. A module is loaded once, by the first call. Arguments and results are what JSON holds.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import type { BuildMetafile, BunPlugin } from 'bun'
import { scriptJson } from '#config/text'
import { display } from './boundary.ts'
import { compileDuo, type DuoConfig, type DuoOutput, duoSlug } from './duo-compiler.ts'
import { duoFile, readDuoTypes, writeDuoTypes } from './duo-types.ts'
import { COMPILE_IMPORTED } from './rust-wasm.ts'

/** How a bundle gets the WebAssembly module. */
export type DuoHost =
  /** Bun, Node and Deno read the file next to the bundle. */
  | { kind: 'file' }
  /** The dev server and the tests read it where the compiler's output is kept. */
  | { kind: 'local' }
  /** Edge hosts compile nothing: they import the file as a module. */
  | { kind: 'module' }
  /** The browser fetches it. `address`: takes the file to the browser's, and says where it is. */
  | { kind: 'browser'; address: (file: string, module: string) => string }

/** The module that calls the functions, and in it the code that the compiler made. */
const LIBRARY = 'fyrqo-duo'
const GLUE = 'fyrqo-duo-glue'

/** Its path. Bun 1.4 takes modules with the same path for one, also in different namespaces: each has its own. */
const pathIn = (namespace: string, file: string): string => `${file}?${namespace}`
const fileOf = (path: string): string => path.slice(0, path.lastIndexOf('?'))

/** The name of a module's file next to a bundle. */
const fileName = ({ name, wasm }: DuoOutput): string =>
  `fyrqo-duo-${duoSlug(name)}-${Bun.hash(readFileSync(wasm)).toString(36)}.wasm`

const reads = (place: string): string => `const compile = async () => {
  const { readFile } = await import('node:fs/promises')
  return WebAssembly.compile(await readFile(${place}))
}
`

/** `compile()`, which gives the WebAssembly module. */
function compiles(output: DuoOutput, host: DuoHost, file: string): string {
  const beside = scriptJson(`./${fileName(output)}`)
  if (host.kind === 'file') return reads(`new URL(${beside}, import.meta.url)`)
  if (host.kind === 'local') return reads(scriptJson(output.wasm))
  if (host.kind === 'module') return `import mod from ${beside}\n${COMPILE_IMPORTED}`
  const address = scriptJson(host.address(output.wasm, file))
  return `const compile = () => WebAssembly.compileStreaming(fetch(${address}))\n`
}

/**
 * The module of `duo:lib/prices`. The rest is behind an `import()`: a browser loads it for the first call, and a server
 * bundle has none of it when nothing is called there. A load that failed is tried again.
 */
function functionsModule(file: string, output: DuoOutput): string {
  const { functions } = readDuoTypes(output.types)
  // Its own name only in the list: a function may be called `delete`.
  const own = functions.map(
    ({ name, count }, i) =>
      `const fn${i} = async (...args) => (await library())(${scriptJson(name)}, args, ${count})\nexport { fn${i} as ${name} }`,
  )
  return `let loaded
const library = () =>
  (loaded ??= import(${scriptJson(`${LIBRARY}:${file}`)}).then((m) => m.open()).catch((error) => {
    loaded = undefined
    throw error
  }))
${own.join('\n')}
`
}

const libraryModule = (file: string, output: DuoOutput, host: DuoHost): string =>
  `import load from ${scriptJson(`${GLUE}:${file}`)}
import { rustArgs } from '@fyrqo/server/rust-args'
${compiles(output, host, file)}
export async function open() {
  const functions = load(await compile())
  return (name, args, count) => functions[name](...rustArgs(name, args, count, 'Duoryn'))
}
`

/** The files that a bundle has code for. `outputs`: by path. On Windows Bun writes `/` where the paths have `\\`. */
export function usedOutputs<T>(
  outputs: ReadonlyMap<string, T>,
  metafile: Pick<BuildMetafile, 'outputs'> | undefined,
): T[] {
  const slashes = (path: string): string => path.replaceAll('\\', '/')
  const used = new Set(
    Object.values(metafile?.outputs ?? {}).flatMap(({ inputs }) =>
      Object.entries(inputs)
        .filter(([key, { bytesInOutput }]) => key.startsWith(`${LIBRARY}:`) && bytesInOutput > 0)
        .map(([key]) => slashes(fileOf(key.slice(LIBRARY.length + 1)))),
    ),
  )
  return [...outputs].flatMap(([file, made]) => (used.has(slashes(file)) ? [made] : []))
}

/** The `.duo` files of one build. */
export class DuoFiles {
  /** What the compiler made of each file that the build has read. */
  private readonly outputs = new Map<string, DuoOutput>()

  constructor(private readonly config: DuoConfig) {}

  /** The other files that a `.duo` file is made of. */
  sources(file: string): readonly string[] {
    return this.outputs.get(file)?.sources ?? []
  }

  /** Writes the types of the files that the build has read. An app that imports none gets no file. */
  writeTypes(): void {
    writeDuoTypes(this.config, this.outputs.values())
  }

  private resolve(name: string, importer: string): string {
    const { root, srcDir } = this.config
    const file = duoFile(this.config, name)
    const by = importer ? `${display(root, importer)}: ` : ''
    if (relative(srcDir, file).startsWith('..'))
      throw new Error(`${by}\`duo:${name}\` is not in ${display(root, srcDir)}/.`)
    if (!existsSync(file))
      throw new Error(`${by}there is no ${display(root, file)} for \`duo:${name}\`.`)
    return file
  }

  /** Resolves `duo:` imports, beside `frameworkResolver`. */
  plugin(host: DuoHost): BunPlugin {
    return {
      name: 'fyrqo:duo',
      setup: (build) => {
        const { outdir } = build.config
        const output = (file: string): DuoOutput => {
          const found = this.outputs.get(file)
          if (!found) throw new Error(`${file} was not compiled`)
          return found
        }
        // The file itself is the module, so that what looks at the app's files (the watcher, the server-only rule) sees it.
        build.onResolve({ filter: /^duo:/ }, ({ path, importer }) => ({
          path: this.resolve(path.slice('duo:'.length), importer),
        }))
        build.onLoad({ filter: /\.duo$/ }, async ({ path }) => {
          const made = await compileDuo(this.config, path)
          this.outputs.set(path, made)
          return { contents: functionsModule(path, made), loader: 'js' }
        })
        for (const namespace of [LIBRARY, GLUE]) {
          build.onResolve({ filter: new RegExp(`^${namespace}:`) }, ({ path }) => ({
            path: pathIn(namespace, path.slice(namespace.length + 1)),
            namespace,
          }))
          build.onLoad({ filter: /.*/, namespace }, ({ path }) => {
            const file = fileOf(path)
            const made = output(file)
            return {
              contents: namespace === GLUE ? made.js : libraryModule(file, made, host),
              loader: 'js',
            }
          })
        }
        if (host.kind === 'module')
          build.onResolve({ filter: /^\.\/fyrqo-duo-.+\.wasm$/ }, ({ path }) => ({
            path,
            external: true,
          }))
        if ((host.kind !== 'module' && host.kind !== 'file') || !outdir) return
        // Next to the bundle go the modules that it has code for.
        build.onEnd(({ metafile }) => {
          for (const made of usedOutputs(this.outputs, metafile)) {
            mkdirSync(outdir, { recursive: true })
            copyFileSync(made.wasm, join(outdir, fileName(made)))
          }
        })
      },
    }
  }
}
