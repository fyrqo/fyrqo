/**
 * The files that browser code names with `new URL('./file', import.meta.url)`: a picture, a WebAssembly module, the
 * script of a worker. A bundle is in another folder than the modules it was made of, so each file gets a place of its
 * own among the bundles, and the code its address. Scripts are bundled for it, with everything they import.
 */
import { copyFileSync, readFileSync, rmSync, statSync } from 'node:fs'
import { basename, extname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { BuildConfig, BuildMetafile, BuildOutput, BunPlugin } from 'bun'
import { parseSync, Visitor } from 'oxc-parser'
import { exactly } from '#adapters/utils/host'
import type { RouteCuts } from '#compiler'
import { realPath } from '#config/fs'
import {
  display,
  realOptions,
  type ServerOnlyOptions,
  type ServerOnlyReach,
  serverOnlyFile,
} from './boundary.ts'

/** A script with a bundle of its own. A worker made without `type: 'module'` can import nothing. */
export interface UrlScript {
  file: string
  classic: boolean
}

interface Reference extends UrlScript {
  /** Where the text that names it is in the code. */
  start: number
  end: number
  /** `?query` and `#fragment`, which stay. */
  suffix: string
}

/** An address of its own, a path of the site, or none at all. */
const OTHER = /^(?:[a-z][\w+.-]*:|[/#?]|$)/i
const SCRIPT = /\.[cm]?[jt]sx?$/
/** The modules of packages that Bun loads itself. */
const PACKAGE_SCRIPT = /[\\/]node_modules[\\/].*\.(?:[cm]?js|ts)$/
const HIDDEN = /[\\/]\.[^\\/]+$/

const isFile = (path: string): boolean =>
  statSync(path, { throwIfNoEntry: false })?.isFile() === true
const keyOf = ({ file, classic }: UrlScript): string => `${classic ? 'classic' : 'module'}:${file}`
/** What stands in the code for a script that has no bundle yet. */
const pending = (key: string): string => `fyrqo-script-${Bun.hash(key).toString(36)}:`

/** The file at an address. None has a slash in its name, which `%2F` stands for. */
function fileAt(url: URL): string | undefined {
  try {
    return realPath(fileURLToPath(url))
  } catch {
    return undefined
  }
}

/** The files that a module's code names. */
function references(module: string, code: string): Reference[] {
  if (!code.includes('import.meta.url') || !/\bnew\s+URL\b/.test(code)) return []
  const found: Reference[] = []
  /** Where the address of a worker without modules starts. */
  const classic = new Set<number>()
  const base = pathToFileURL(module)
  new Visitor({
    NewExpression({ callee, arguments: [address, second], start }) {
      if (callee.type !== 'Identifier' || !address) return
      const rest = second ? code.slice(second.start, second.end) : ''
      if (callee.name === 'Worker' || callee.name === 'SharedWorker') {
        if (!/\bmodule\b/.test(rest)) classic.add(address.start)
      } else if (callee.name === 'URL' && rest === 'import.meta.url') {
        const text =
          address.type === 'Literal'
            ? address.value
            : address.type === 'TemplateLiteral' && !address.expressions.length
              ? address.quasis[0]?.value.cooked
              : undefined
        const url = typeof text === 'string' && !OTHER.test(text) ? URL.parse(text, base) : null
        const file = url && fileAt(url)
        if (!file) return
        const at = { start: address.start, end: address.end, suffix: url.search + url.hash }
        found.push({ file, classic: classic.has(start), ...at })
      }
    },
  }).visit(parseSync(module, code, { lang: 'ts' }).program)
  return found
}

/** Whether a package's module names files, by its path and size: packages stay as they are while a dev server runs. */
const naming = new Map<string, boolean>()

export interface UrlFilesOptions extends ServerOnlyOptions {
  /** The folder of the browser build, and in it the one of the bundles. */
  clientDir: string
  assetDir: string
}

/** The files that the code of one browser build names. */
export class UrlFiles {
  /** The files that are served as they are, and where their copies are. */
  readonly copies = new Map<string, string>()
  /** Those of them that are for the server alone. */
  readonly reaches: ServerOnlyReach[] = []
  /** The addresses of the scripts that have a bundle. */
  readonly #bundles = new Map<string, string>()
  /** What the modules name, and which one does: scripts by their key, other files by their address. */
  readonly #scripts = new Map<string, UrlScript & { module: string }>()
  readonly #files = new Map<string, { file: string; module: string }>()
  /** The modules of packages that name files. Those of the last build are known: each one new takes a build more. */
  readonly #modules = new Set(
    [...naming].flatMap(([known, names]) => (names ? known.slice(0, known.lastIndexOf(':')) : [])),
  )
  /** The scripts being bundled, the innermost last. */
  readonly #bundling: string[] = []
  readonly #told = new Set<string>()
  readonly #options: UrlFilesOptions

  constructor(options: UrlFilesOptions) {
    this.#options = { ...options, ...realOptions(options) }
  }

  /** The scripts that have a bundle. */
  get scripts(): string[] {
    return [...this.#scripts].flatMap(([key, { file }]) => (this.#bundles.has(key) ? [file] : []))
  }

  /** Puts addresses in the place of the files that the code of a module names. */
  rewrite = (module: string, code: string): string => {
    let out = ''
    let at = 0
    for (const { file, classic, start, end, suffix } of references(module, code)) {
      if (!isFile(file)) {
        this.#missing(module, file)
        continue
      }
      const address = SCRIPT.test(file)
        ? this.#script({ file, classic }, module)
        : this.address(file, module)
      out += code.slice(at, start)
      out += address === undefined ? 'import.meta.url' : JSON.stringify(address + suffix)
      at = end
    }
    return out + code.slice(at)
  }

  /** Does it for the modules of packages that name files: Bun loads the others itself. */
  plugin(): BunPlugin {
    return {
      name: 'fyrqo:url-files',
      setup: (build) => {
        if (!this.#modules.size) return
        build.onLoad({ filter: exactly(this.#modules) }, async ({ path }) => ({
          contents: this.rewrite(path, await Bun.file(path).text()),
          loader: path.endsWith('.ts') ? 'ts' : path.endsWith('.js') ? 'jsx' : 'js',
        }))
      },
    }
  }

  #missing(module: string, file: string): void {
    const { root } = this.#options
    if (PACKAGE_SCRIPT.test(module) || this.#told.has(module + file)) return
    this.#told.add(module + file)
    console.warn(
      `[fyrqo] ${display(root, module)}: new URL(…) names ${display(root, file)}, which is no file. The browser would get a 404.`,
    )
  }

  /** The address of a script's bundle, or what stands for it until there is one. A script's own has no text. */
  #script(script: UrlScript, module: string): string | undefined {
    const key = keyOf(script)
    if (this.#bundling.at(-1) === key) return undefined
    this.#scripts.set(key, { ...script, module })
    return this.#bundles.get(key) ?? pending(key)
  }

  /** The address in the browser of a file that `module` names. The build copies it when the code has the address. */
  address = (file: string, module: string): string => {
    const hash = Bun.hash(readFileSync(file)).toString(36)
    const address = `/${this.#options.assetDir}/a-${hash}${extname(file).toLowerCase()}`
    this.#files.set(address, { file, module })
    return address
  }

  /** Whether a build read modules of packages that name files, and did not know it. */
  #found(metafile: BuildMetafile | undefined): boolean {
    const before = this.#modules.size
    for (const [input, { bytes }] of Object.entries(metafile?.inputs ?? {})) {
      if (!PACKAGE_SCRIPT.test(input)) continue
      const file = resolve(input)
      const known = `${file}:${bytes}`
      if (!naming.has(known))
        naming.set(
          known,
          references(file, readFileSync(file, 'utf8')).some((named) => isFile(named.file)),
        )
      if (naming.get(known)) this.#modules.add(file)
    }
    return this.#modules.size > before
  }

  /** The code of a bundle and its chunks, when it can name a file. */
  async #code({ outputs }: BuildOutput): Promise<string> {
    if (!this.#files.size && !this.#scripts.size) return ''
    const scripts = outputs.filter(({ path }) => path.endsWith('.js'))
    return (await Promise.all(scripts.map((output) => output.text()))).join('\n')
  }

  /** Copies the files that are in the code. A page's module also names some that only its server part reads. */
  #copy(code: string): void {
    const { root, clientDir } = this.#options
    for (const [address, { file, module }] of this.#files) {
      if (!code.includes(address) || this.copies.has(file)) continue
      const target = join(clientDir, address)
      copyFileSync(file, target)
      this.copies.set(file, target)
      const why = HIDDEN.test(file) ? 'a hidden file' : serverOnlyFile(file, this.#options)
      if (why === undefined) continue
      const name = display(root, file)
      this.reaches.push({ target: name, ...(why && { why }), chain: [display(root, module), name] })
    }
  }

  /**
   * Bundles the browser code, or the script `script` that it names, until all of it has the addresses it needs and no
   * route file is cut that another module imports. The bundles of the scripts are part of what it returns.
   */
  async bundle(
    config: (script?: UrlScript) => BuildConfig,
    cuts: RouteCuts,
    script?: UrlScript,
  ): Promise<BuildOutput> {
    const { root, clientDir } = this.#options
    const parts: BuildOutput[] = []
    if (script) this.#bundling.push(keyOf(script))
    try {
      for (;;) {
        const built = await Bun.build(config(script))
        const again = cuts.late() || (built.success && this.#found(built.metafile))
        if (!again && !built.success) return built
        const code = again ? '' : await this.#code(built)
        const next = [...this.#scripts].filter(([key]) => code.includes(pending(key)))
        if (!again && !next.length) {
          this.#copy(code)
          return joined(withoutEmpty(built, clientDir), parts)
        }
        for (const { path } of built.outputs) rmSync(path, { force: true })
        for (const [key, { file, classic, module }] of next) {
          if (this.#bundling.includes(key))
            throw new Error(
              `${display(root, module)} names ${display(root, file)} in a new URL(…), and that script names it too. One of the two needs the address of the other from outside, in a message.`,
            )
          const part = await this.bundle(config, cuts, { file, classic })
          if (!part.success) return part
          const entry = part.outputs.find(({ kind }) => kind === 'entry-point')
          if (!entry) throw new Error(`No client output for ${display(root, file)}`)
          const names = relative(clientDir, entry.path).split(/[\\/]/)
          this.#bundles.set(key, `/${names.map(encodeURIComponent).join('/')}`)
          parts.push(part)
        }
      }
    } finally {
      if (script) this.#bundling.pop()
    }
  }
}

/**
 * A build without the empty files that Bun leaves for a stylesheet or for types in a module of several entries. No file
 * imports one, so no browser asks for it.
 */
function withoutEmpty(built: BuildOutput, clientDir: string): BuildOutput {
  const files = Object.entries(built.metafile?.outputs ?? {})
  const imported = new Set(files.flatMap(([, { imports }]) => imports.map(({ path }) => path)))
  const empty = files.filter(
    ([path, { bytes, entryPoint }]) =>
      bytes === 0 && !entryPoint && path.endsWith('.js') && !imported.has(path),
  )
  if (!built.metafile || !empty.length) return built
  const names = new Set(empty.map(([path]) => basename(path)))
  // Bun writes these, and does not name all of them among its outputs.
  for (const [path] of empty) rmSync(join(clientDir, path), { force: true })
  return {
    ...built,
    outputs: built.outputs.filter(({ path }) => !names.has(basename(path))),
    metafile: {
      ...built.metafile,
      outputs: Object.fromEntries(files.filter(([path]) => !names.has(basename(path)))),
    },
  }
}

/** A build and those of the scripts it names, as one. */
function joined(built: BuildOutput, parts: readonly BuildOutput[]): BuildOutput {
  // A module that is in several is as in the first one: there, an `import()` has a file of its own.
  const metafiles = [...parts, built].flatMap(({ metafile }) => metafile ?? [])
  return {
    success: built.success,
    logs: built.logs,
    outputs: [built, ...parts].flatMap(({ outputs }) => outputs),
    metafile: {
      inputs: Object.assign({}, ...metafiles.map(({ inputs }) => inputs)),
      outputs: Object.assign({}, ...metafiles.map(({ outputs }) => outputs)),
    },
  }
}
