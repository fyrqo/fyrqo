/** What a name of another file of the app is: `import { rate } from './rates.ts'`, also through `export … from`. */

import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, resolve, sep } from 'node:path'
import type { ImageOptions, ImageSource } from '#spec'
import { PortableError } from '../targets/errors.ts'
import type { Refusal } from '../targets/rule.ts'
import { Changes } from './changes.ts'
import { DUORYN } from './rules.ts'
import { type Scan, scan, type Taken } from './scan.ts'

/** A file of the app, read. */
export interface Source {
  readonly file: string
  readonly text: string
  readonly scan: Scan
  readonly changes: Changes
  /** The files that its imports load. */
  readonly loads: Map<string, Source | Refusal>
  /** The file that an import of this one finds. */
  resolves(spec: string): string | undefined
}

/** A name at the top of a file. */
export interface Found {
  readonly in: Source
  readonly name: string
}

export const isFound = (link: Found | Refusal): link is Found => 'in' in link

const PACKAGE = /[\\/]node_modules[\\/]/

/** The ends of a file's name that an import may leave out. */
const ENDS = ['', '.tsx', '.ts', '/index.tsx', '/index.ts']

/** What an app takes from Fyrqo and compiles like a file of its own: plain functions, without anything of a server. */
const OWN: ReadonlyMap<string, string> = new Map([
  ['fyrqo/fmt', resolve(import.meta.dir, '../../fmt/index.ts')],
  ['fyrqo/image', resolve(import.meta.dir, '../../image/server.tsx')],
])

/** What draws an `<Image>`, and the file with the options of all of them, which the build knows. */
export const IMAGE_FILE = OWN.get('fyrqo/image')
const IMAGE_OPTIONS = resolve(import.meta.dir, '../../image/options.ts')

/** The images of an app. */
export interface Images {
  readonly options: ImageOptions
  /** What an import of the file gives, when it is one of an image. */
  source(file: string): ImageSource | undefined
}

const CODE = /\.[cm]?[jt]sx?$/

function sourceOf(file: string, text: string, resolves: Source['resolves']): Source {
  const read = scan(file, text)
  return {
    file,
    text,
    scan: read,
    changes: new Changes(read.program, read),
    loads: new Map(),
    resolves,
  }
}

const IMAGE_TYPE = ["import type { ImageSource } from 'fyrqo/image'\n", ': ImageSource']

const optionsText = (options: ImageOptions): string =>
  `import type { ImageOptions } from '#spec'\nexport const IMAGES: ImageOptions = ${JSON.stringify(options)}\n`

/** Reads files, and the ones that they import. */
export class Files {
  private readonly known = new Map<string, Source | Refusal>()
  /** The files of Fyrqo that are compiled with the app. */
  private readonly library = new Set(OWN.values())

  /** The folder of the app, also by the name that a link to it stands for. */
  private readonly roots: readonly string[]

  constructor(
    root: string,
    /** The text of the files that is compiled, which may be another one than on the disk. */
    private readonly given: ReadonlyMap<string, string>,
    /** Writes the texts of a file as calls for their translations. */
    private readonly localized: (file: string, text: string) => string = (_, text) => text,
    private readonly images?: Images,
  ) {
    const real = existsSync(root) ? realpathSync(root) : root
    this.roots = [root, real].map((folder) => `${resolve(folder)}${sep}`)
  }

  /** The file, which is one that the build compiles. Its mistakes are the caller's to hear of. */
  read(file: string, text: string): Source {
    // An import of another file may have led here.
    const before = this.known.get(file)
    if (before && 'scan' in before) return before
    const source = sourceOf(
      file,
      this.library.has(file) ? text : this.localized(file, text),
      this.from(file),
    )
    this.known.set(file, source)
    const { imports, passed, all } = source.scan
    const from = [...imports.values(), ...passed.values()].map((taken) => taken.source)
    for (const spec of new Set([...from, ...all])) source.loads.set(spec, this.load(file, spec))
    return source
  }

  /** Reads a file of the app for what it changes. `undefined`: it was read already, or is no code. */
  look(file: string): Source | undefined {
    if (this.known.has(file) || !CODE.test(file) || file.endsWith('.d.ts')) return undefined
    const text = this.given.get(file) ?? readFileSync(file, 'utf8')
    const source = sourceOf(file, this.localized(file, text), this.from(file))
    for (const { name = '' } of source.changes.places) {
      const taken = source.scan.imports.get(name)
      if (taken) source.loads.set(taken.source, this.load(file, taken.source))
    }
    return source
  }

  /** All files that were read. */
  sources(): Source[] {
    return [...this.known.values()].filter((known) => 'scan' in known)
  }

  private load(from: string, spec: string): Source | Refusal {
    const file = OWN.get(spec) ?? this.fileOf(from, spec)
    const own = !!file && (OWN.has(spec) || this.library.has(from))
    if (own) this.library.add(file)
    if (
      !file ||
      (!own && (!this.roots.some((root) => file.startsWith(root)) || PACKAGE.test(file)))
    )
      return spec.startsWith('duo:') ? DUORYN.fromDuoryn(spec) : DUORYN.fromPackage(spec)
    const isJson = file.endsWith('.json')
    const image = this.images?.source(file)
    const known = this.known.get(isJson || image ? `${file}.ts` : file)
    if (known) return known
    if (isJson) return this.data(file, spec, this.given.get(file) ?? readFileSync(file, 'utf8'))
    if (image) return this.data(file, spec, JSON.stringify(image), IMAGE_TYPE)
    if (file === IMAGE_OPTIONS && this.images)
      return this.read(file, optionsText(this.images.options))
    if (!/\.tsx?$/.test(file) || file.endsWith('.d.ts')) return DUORYN.fromOther(spec)
    try {
      return this.read(file, this.given.get(file) ?? readFileSync(file, 'utf8'))
    } catch (error) {
      if (!(error instanceof PortableError)) throw error
      const wrong = DUORYN.fromBroken(spec, error.reason)
      this.known.set(file, wrong)
      return wrong
    }
  }

  /**
   * A file of data as the constant that an import of it is, with this `json`. TypeScript finds the same type for a JSON
   * file. `type`: the one of others, with its import.
   */
  private data(file: string, spec: string, json: string, type = ['', '']): Source | Refusal {
    const [taken, name] = type
    try {
      return this.read(
        `${file}.ts`,
        `${taken}const data${name} = ${json.trim()}\nexport { data as default }\n`,
      )
    } catch (error) {
      if (error instanceof PortableError) return DUORYN.fromBroken(spec, error.reason)
      throw error
    }
  }

  private from(file: string): Source['resolves'] {
    return (spec) => OWN.get(spec) ?? this.fileOf(file, spec)
  }

  /** The file that an import loads: the one that the bundler takes, or else one that is only given. */
  private fileOf(from: string, spec: string): string | undefined {
    try {
      return Bun.resolveSync(spec, dirname(from))
    } catch {
      const base = resolve(dirname(from), spec)
      return spec.startsWith('.')
        ? ENDS.map((end) => base + end).find((file) => this.given.has(file))
        : undefined
    }
  }
}

/** What `taken` names in `from`. */
function follow(
  from: Source,
  { source, imported }: Taken,
  seen: ReadonlySet<string>,
): Found | Refusal {
  if (imported === undefined) return DUORYN.wholeFile(source)
  const to = from.loads.get(source)
  if (!to) return DUORYN.fromPackage(source)
  if (!('scan' in to)) return to
  return exportOf(to, imported, source, seen)
}

/** The export `name` of `of`, which an import calls `source`. */
function exportOf(
  of: Source,
  name: string,
  source: string,
  before: ReadonlySet<string>,
): Found | Refusal {
  const { exports, imports, passed, all } = of.scan
  const key = `${of.file}\n${name}`
  // Two files that export all of each other.
  if (before.has(key)) return DUORYN.noExport(name, source)
  const seen = new Set([...before, key])
  const local = exports.get(name)
  if (local !== undefined) {
    const again = imports.get(local)
    return again ? follow(of, again, seen) : { in: of, name: local }
  }
  const named = passed.get(name)
  if (named) return follow(of, named, seen)
  if (name === 'default') return DUORYN.noExport(name, source)
  const found = all
    .map((from) => follow(of, { source: from, imported: name }, seen))
    .filter(isFound)
  const [first] = found
  // Two different ones are none, as in JavaScript.
  return first && found.every((one) => one.in === first.in && one.name === first.name)
    ? first
    : DUORYN.noExport(name, source)
}

/** What a file exports as `name`, itself or from another one of the app. */
export const exportedAs = (of: Source, name: string): Found | Refusal =>
  exportOf(of, name, of.file, new Set())

/** What the name `local` of a file is, which it imports. */
export const linkOf = (of: Source, local: string): Found | Refusal | undefined => {
  const taken = of.scan.imports.get(local)
  return taken && follow(of, taken, new Set())
}
