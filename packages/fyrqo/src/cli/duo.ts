/**
 * Functions in an app's own `.duo` files (Duoryn, RFC 0046), imported with `import { total } from 'duo:lib/prices'`,
 * which is `src/lib/prices.duo`. `languages/duoryn.ts` says where they run in a program beside the server, and where as
 * WebAssembly in the JavaScript that calls them. A program is started, and a module loaded, by the first call. Arguments
 * and results are what JSON holds.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import type { BuildMetafile, BunPlugin } from 'bun'
import { parseSync } from 'oxc-parser'
import { DUORYN_TIME_LIMIT } from '#config/defaults-duoryn'
import { scriptJson } from '#config/text'
import { display } from './boundary.ts'
import {
  compileDuo,
  type DuoConfig,
  type DuoNeeds,
  type DuoOutput,
  duoSlug,
} from './duo-compiler.ts'
import { buildDuoProgram, unitName } from './duo-program.ts'
import { duoFile, writeDuoTypes } from './duo-types.ts'
import type { LanguageBuild, LanguageUse } from './languages/build.ts'
import { hostOf } from './languages/hosts.ts'
import { choiceLine, HOSTS } from './languages/matrix.ts'
import { type System, thisSystem } from './languages/systems.ts'
import { isNative } from './runtimes.ts'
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
  /**
   * A program that the server starts: one with all files next to the bundle, or one for each file in the cache.
   * `compiled`: next to the bundle too, for a compiled server that calls it as well, so `writeProgram` comes later.
   */
  | { kind: 'program'; at: 'bundle' | 'cache' | 'compiled' }

/** How the functions of a bundle run. */
type DuoForm = 'wasm' | 'program'
const formOf = ({ kind }: DuoHost): DuoForm => (kind === 'program' ? 'program' : 'wasm')

/** The program next to a server's bundle. */
export const PROGRAM_FILE = 'fyrqo-duoryn'

/** What the permissions of Duoryn stand for, where a form has not all of them. */
const NEEDS: Record<string, string> = {
  files: 'files',
  connect: 'network connections',
  net: 'a server of its own',
  database: 'a database',
  env: 'environment variables',
  process: 'other programs',
  executable: 'other programs',
  input: 'the standard input',
  args: 'arguments of the command line',
}

/** What a function may use as WebAssembly. A program has all but what it is given at its start. */
const IN_WASM = ['console', 'clock', 'random', 'workspace']
const NOT_IN_PROGRAM = ['input', 'args']

/** What a function needs that a form has not: `files, which WebAssembly has not`. */
export function lacking({ needs }: DuoNeeds, form: DuoForm): string | undefined {
  const missing = needs.filter((need) =>
    form === 'wasm' ? !IN_WASM.includes(need) : NOT_IN_PROGRAM.includes(need),
  )
  if (missing.length === 0) return undefined
  const words = [...new Set(missing.map((need) => NEEDS[need] ?? `\`${need}\``))].join(' and ')
  return `${words}, which ${form === 'wasm' ? 'WebAssembly' : 'a function that a server calls'} does not have`
}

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
function compiles(
  output: DuoOutput,
  host: Exclude<DuoHost, { kind: 'program' }>,
  file: string,
): string {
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
function functionsModule(file: string, output: DuoOutput, form: DuoForm): string {
  // Its own name only in the list: a function may be called `delete`.
  const own = output.functions.map((fn, i) => {
    const without = lacking(fn, form)
    const body = without
      ? `throw new Error(${scriptJson(`${fn.name} can't run here: it needs ${without}`)})`
      : `(await library())(${scriptJson(fn.name)}, args, ${fn.parameters.length})`
    return `const fn${i} = async (...args) => ${without ? `{ ${body} }` : body}\nexport { fn${i} as ${fn.name} }`
  })
  return `let loaded
const library = () =>
  (loaded ??= import(${scriptJson(`${LIBRARY}:${file}`)}).then((m) => m.open()).catch((error) => {
    loaded = undefined
    throw error
  }))
${own.join('\n')}
`
}

const libraryModule = (
  file: string,
  output: DuoOutput,
  host: Exclude<DuoHost, { kind: 'program' }>,
): string =>
  `import load from ${scriptJson(`${GLUE}:${file}`)}
import { rustArgs } from '@fyrqo/server/rust-args'
${compiles(output, host, file)}
export async function open() {
  const functions = load(await compile())
  return (name, args, count) => functions[name](...rustArgs(name, args, count, 'Duoryn'))
}
`

/** The same with the program. `file`: the code that says where it is. */
function programModule(output: DuoOutput, config: DuoConfig, file: string, stays: boolean): string {
  const { processes, timeLimit } = config.duoryn ?? {}
  const options = [
    `file: ${file}`,
    "language: 'Duoryn'",
    "settings: 'duoryn'",
    `timeLimit: ${limitOf(timeLimit)}`,
    ...(processes ? [`processes: ${processes}`] : []),
    ...(stays ? [] : ['stays: false']),
  ]
  return `import { program } from '@fyrqo/serve/program'
import { rustArgs } from '@fyrqo/server/rust-args'
export async function open() {
  const it = program({ ${options.join(', ')} })
  return (name, args, count) =>
    it.call(${scriptJson(unitName(output.name, ''))} + name, name, rustArgs(name, args, count, 'Duoryn'), count)
}
`
}

/** `duoryn.timeLimit` in milliseconds, 0 for none. */
export const limitOf = (limit: number | false = DUORYN_TIME_LIMIT): number => limit || 0

/** The names that a module imports from another as values, or `undefined` when it can use all. */
function importedNames(source: string, file: string, from: string): string[] | undefined {
  const names: string[] = []
  const { module } = parseSync(file, source)
  let all = module.dynamicImports.length > 0 && source.includes(from)
  for (const { moduleRequest, entries } of module.staticImports)
    for (const { importName, isType } of moduleRequest.value === from ? entries : []) {
      if (isType) continue
      if (importName.kind === 'Name' && importName.name) names.push(importName.name)
      else all = true
    }
  for (const { entries } of module.staticExports)
    if (entries.some((entry) => entry.moduleRequest?.value === from)) all = true
  return all ? undefined : names
}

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
  /** Who imports each of them, with the form that it has there: `<form>\0<file>\0<importer>`. */
  private readonly importers = new Set<string>()
  /** The files that the JavaScript beside a compiled server calls. */
  private bundled: readonly DuoOutput[] = []

  constructor(
    private readonly config: DuoConfig,
    /** The form of the functions where the server is deployed. */
    private readonly deployed: DuoForm = 'wasm',
    /** What a program is made for. */
    private readonly system: System | undefined = thisSystem(),
  ) {}

  /**
   * Why the build can't be deployed: a function that is imported and needs what its host has not. `on`: the host's name
   * and why the form there is no better one.
   */
  problem(on: string): string | undefined {
    for (const known of this.importers) {
      const [form = '', file = '', importer = '', name = ''] = known.split('\0')
      const output = this.outputs.get(file)
      if (!output) continue
      const names = importedNames(readFileSync(importer, 'utf8'), importer, `duo:${name}`)
      for (const fn of output.functions) {
        const without = lacking(fn, form === 'browser' ? 'wasm' : this.deployed)
        if (!without || (names && !names.includes(fn.name))) continue
        const { root } = this.config
        const where = form === 'browser' ? 'the browser' : on
        return `${display(root, importer)}: \`${fn.name}\` of ${display(root, file)} can't run ${form === 'browser' ? 'in' : 'on'} ${where}. It needs ${without}.`
      }
    }
    return undefined
  }

  /** The names of the files that the server uses. */
  files(): string[] {
    const server = [...this.importers].filter((known) => known.startsWith('server\0'))
    return [...new Set(server.map((known) => known.split('\0')[3] ?? ''))].sort()
  }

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

  /** Compiles a program with these files. */
  private program(files: readonly DuoOutput[], name?: string): Promise<string> {
    const limit = limitOf(this.config.duoryn?.timeLimit)
    return buildDuoProgram(this.config, files, limit, this.system, name)
  }

  /** The same next to a server. */
  private async writeProgram(files: readonly DuoOutput[], dir: string): Promise<void> {
    copyFileSync(await this.program(files), join(dir, PROGRAM_FILE))
  }

  /** Compiles the file `name`, which code of the server imports. */
  async read(name: string, importer: string): Promise<DuoOutput> {
    const file = this.resolve(name, importer)
    this.importers.add(['server', file, importer, name].join('\0'))
    const made = await compileDuo(this.config, file)
    this.outputs.set(file, made)
    return made
  }

  /** What `read` has made of the file `name`. */
  made(name: string): DuoOutput {
    const found = this.outputs.get(this.resolve(name, ''))
    if (!found) throw new Error(`${name}.duo was not compiled`)
    return found
  }

  /**
   * Writes the program of a compiled server to `dir`, with the files `names` and those that the JavaScript beside it
   * calls. Returns the names of all, or `undefined` when there are none.
   */
  async writeCompiled(names: readonly string[], dir: string): Promise<string[]> {
    const files = [...this.outputs.values()].filter(
      (made) => names.includes(made.name) || this.bundled.includes(made),
    )
    if (files.length) await this.writeProgram(files, dir)
    return files.map(({ name }) => `${name}.duo`).sort()
  }

  /** The code that says where the program with a file's functions is. */
  private async programAt(
    host: { at: 'bundle' | 'cache' | 'compiled' },
    made: DuoOutput,
  ): Promise<string> {
    if (host.at === 'cache') return scriptJson(await this.program([made], `app/${made.name}`))
    return `(await import('node:url')).fileURLToPath(new URL('./${PROGRAM_FILE}', import.meta.url))`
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
        build.onResolve({ filter: /^duo:/ }, ({ path, importer }) => {
          const name = path.slice('duo:'.length)
          const file = this.resolve(name, importer)
          const form = host.kind === 'browser' ? 'browser' : 'server'
          if (importer) this.importers.add([form, file, importer, name].join('\0'))
          return { path: file }
        })
        build.onLoad({ filter: /\.duo$/ }, async ({ path }) => {
          const made = await compileDuo(this.config, path)
          this.outputs.set(path, made)
          return { contents: functionsModule(path, made, formOf(host)), loader: 'js' }
        })
        for (const namespace of [LIBRARY, GLUE]) {
          build.onResolve({ filter: new RegExp(`^${namespace}:`) }, ({ path }) => ({
            path: pathIn(namespace, path.slice(namespace.length + 1)),
            namespace,
          }))
          build.onLoad({ filter: /.*/, namespace }, async ({ path }) => {
            const file = fileOf(path)
            const made = output(file)
            const contents =
              namespace === GLUE
                ? made.js
                : host.kind === 'program'
                  ? programModule(
                      made,
                      this.config,
                      await this.programAt(host, made),
                      host.at !== 'cache',
                    )
                  : libraryModule(file, made, host)
            return { contents, loader: 'js' }
          })
        }
        if (host.kind === 'module')
          build.onResolve({ filter: /^\.\/fyrqo-duo-.+\.wasm$/ }, ({ path }) => ({
            path,
            external: true,
          }))
        const beside = host.kind === 'program' && host.at !== 'cache'
        if ((host.kind !== 'module' && host.kind !== 'file' && !beside) || !outdir) return
        // Next to the bundle go the modules that it has code for.
        build.onEnd(async ({ metafile }) => {
          const used = usedOutputs(this.outputs, metafile)
          if (host.kind === 'program' && host.at === 'compiled') {
            this.bundled = used
            return
          }
          if (used.length === 0) return
          mkdirSync(outdir, { recursive: true })
          if (beside) await this.writeProgram(used, outdir)
          else for (const made of used) copyFileSync(made.wasm, join(outdir, fileName(made)))
        })
      },
    }
  }
}

/** Duoryn's part of a build. */
export async function openDuoryn(use: LanguageUse): Promise<LanguageBuild> {
  const { config, runs } = use
  const compiled = isNative(config.backend.runtime)
  // The server of a compiled runtime is no part of this bundle: what stays JavaScript has a bundle of its own.
  const deployed = compiled ? undefined : use.choice()
  const form: DuoForm = deployed?.form === 'program' ? 'program' : 'wasm'
  const duo = new DuoFiles(config, form, deployed?.system)
  // The program that is deployed runs here too when this is such a machine.
  const here = form === 'program' && deployed?.system === thisSystem()
  const edge = config.adapter?.serverTarget === 'browser'
  const host: DuoHost = runs
    ? here
      ? { kind: 'program', at: 'cache' }
      : { kind: 'local' }
    : form === 'program'
      ? { kind: 'program', at: 'bundle' }
      : { kind: edge ? 'module' : 'file' }
  return {
    server: duo.plugin(host),
    browser: (address) => duo.plugin({ kind: 'browser', address }),
    sources: (file) => duo.sources(file),
    problem: () =>
      deployed && duo.problem(HOSTS[hostOf(config)] + (deployed.why ? ` (${deployed.why})` : '')),
    written: () => duo.writeTypes(),
    lines: () => (deployed ? duo.files().map((name) => choiceLine(`${name}.duo`, deployed)) : []),
  }
}
