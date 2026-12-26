/**
 * The functions of a TypeScript file that only calculate, as a module in Duoryn (RFC 0046). A function that Duoryn can't
 * have, or that calls one, stays JavaScript, with the reason and the place. What finds, compiles and loads the module is
 * not here.
 */

import { relative, sep } from 'node:path'
import { askTypes, type Types } from '../targets/checker.ts'
import type { PortableError } from '../targets/errors.ts'
import { mayChange } from './changes.ts'
import { type HelperName, helperCode } from './helpers.ts'
import { Files, type Found, isFound, linkOf, type Source } from './links.ts'
import { named } from './names.ts'
import {
  type Around,
  type Called,
  constantCode,
  functionCode,
  type RecordName,
  recordCode,
} from './print.ts'
import { DUORYN } from './rules.ts'
import { questionsOf } from './scan.ts'
import { type Known, Unit } from './unit.ts'

/** The functions of a file in Duoryn. */
export interface DuorynModule {
  /** The text of the module, or `undefined` when no function has a Duoryn form. */
  readonly code: string | undefined
  /** The functions that others may call, by the name that the file exports them with. */
  readonly functions: ReadonlyMap<string, Called>
  /** Why the others stay JavaScript, by their name in the file. */
  readonly stays: ReadonlyMap<string, PortableError>
}

/** A file with the types of its names. */
type Typed = readonly [Source, Types]

/** The files of an app, each of which becomes a module of its own with what it uses of the others. */
class App {
  private readonly units: Unit[] = []
  private readonly bySource = new Map<Source, number>()
  private readonly recursive = new Map<string, boolean>()

  constructor(
    private readonly root: string,
    sources: readonly Typed[],
    /** Files that are only looked at for what they change. */
    private readonly others: readonly Typed[],
  ) {
    for (const [source] of sources) this.bySource.set(source, this.bySource.size)
    const pathOf = ({ in: source, name }: Found): string => `${this.bySource.get(source)} ${name}`
    for (const [source, types] of sources) this.units.push(new Unit(source, types, pathOf))
    for (const unit of this.units) this.fixed(unit)
    // A function throws when it calls one that does.
    const all = this.units.flatMap((unit) => [...unit.known.values()])
    for (let more = true; more; ) {
      more = false
      for (const known of all) {
        if (known.throws || ![...known.calls].some((to) => this.knownOf(to)?.throws)) continue
        known.throws = true
        more = true
      }
    }
  }

  /** Leaves out the constants of `unit` whose value may be another one later. */
  private fixed(unit: Unit): void {
    for (const [name, { type }] of unit.values) {
      const item = unit.source.scan.constants.get(name)
      if (!item) continue
      const own = this.units.map(({ source, types }): Typed => [source, types])
      for (const [source, types] of [...own, ...this.others]) {
        const change = source.changes.places.find((place) => {
          const link = place.name === undefined ? undefined : linkOf(source, place.name)
          const isIt = link
            ? isFound(link) && link.in === unit.source && link.name === name
            : source === unit.source && place.name === name
          return mayChange(place, types, type, isIt)
        })
        if (!change) continue
        const line = source.text.slice(0, change.at).split('\n').length
        const where = source === unit.source ? `in line ${line}` : this.placed(source, line)
        unit.attempt(name, () => unit.refuse(DUORYN.changed(name, where), item.at))
        break
      }
    }
  }

  private placed({ file }: Source, line: number | undefined): string {
    return `${relative(this.root, file).split(sep).join('/')}${line ? `, line ${line}` : ''}`
  }

  /** The file and the name that a path stands for. */
  at(path: string): { unit: Unit; name: string } | undefined {
    const [, index, name = ''] = /^(\d+) (.*)$/s.exec(path) ?? []
    const unit = this.units[Number(index)]
    return unit && { unit, name }
  }

  knownOf(path: string): Known | undefined {
    const to = this.at(path)
    return to?.unit.stays.has(to.name) ? undefined : to?.unit.known.get(to.name)
  }

  /** Whether the function at `path` calls itself, or one that does, through any others. */
  recurses(path: string, around: readonly string[] = []): boolean {
    const known = this.recursive.get(path)
    if (known !== undefined) return known
    if (around.includes(path)) return true
    const inside = [...around, path]
    const does = [...(this.knownOf(path)?.uses ?? [])].some((to) => this.recurses(to, inside))
    // Inside of a circle, the answer for the others is not known before all of it was seen.
    if (does || around.length === 0) this.recursive.set(path, does)
    return does
  }

  /** What to say in `from` of `path`, which stays JavaScript. */
  stays(from: Unit, path: string): ReturnType<typeof DUORYN.staysJavaScript> {
    const { unit = from, name = path } = this.at(path) ?? {}
    const where = this.placed(unit.source, unit.stays.get(name)?.line)
    return DUORYN.staysJavaScript(name, unit === from ? '' : where)
  }

  module(source: Source): DuorynModule {
    const unit = this.units[this.bySource.get(source) ?? -1]
    if (!unit) throw new Error(`${source.file} was not read.`)
    for (;;) {
      const text = new ModuleText(this, unit).write()
      // Without a text one more function turned out to stay JavaScript.
      if (text) return { ...text, stays: unit.stays }
    }
  }
}

/** One try at the text of a module. */
class ModuleText {
  private readonly taken = new Set<string>()
  private readonly functions = new Map<string, Called>()
  /** The constants that something reads, by their path, with their name. */
  private readonly held = new Map<string, string>()
  private readonly written = new Set<string>()
  private readonly helpers = new Set<HelperName>()
  private readonly records: RecordName[] = []
  private readonly code: string[] = []

  constructor(
    private readonly app: App,
    private readonly unit: Unit,
  ) {}

  write(): Pick<DuorynModule, 'code' | 'functions'> | undefined {
    const { exports, functions: all } = this.unit.source.scan
    const locals = new Set(exports.values())
    const paths = new Map(
      [...all.keys()]
        .filter((name) => locals.has(name) && !this.unit.stays.has(name))
        .map((name) => [name, this.unit.path(name)]),
    )
    const own = this.around(this.unit)
    for (const path of paths.values()) own.called(path, 0)
    const open = new Set(paths.values())
    let whole = true
    // What a function calls and reads joins these while they are written.
    for (const [path, called] of this.functions) {
      const to = this.app.at(path)
      const known = this.app.knownOf(path)
      if (!to || !known) continue
      const ok = to.unit.attempt(to.name, () =>
        this.code.push(functionCode(this.around(to.unit, path), known.fn, called, !open.has(path))),
      )
      whole = this.constants() && ok && whole
    }
    if (!whole) return undefined
    const parts = [...recordCode(own), ...helperCode(this.helpers), ...this.code]
    return {
      code: this.functions.size === 0 ? undefined : `${parts.join('\n\n')}\n`,
      functions: new Map(
        [...exports].flatMap(([name, local]) => {
          const called = this.functions.get(paths.get(local) ?? '')
          return called ? [[name, called]] : []
        }),
      ),
    }
  }

  /** What a function or a constant of `unit` has around it in this module. `self`: the path of the function. */
  private around(unit: Unit, self?: string): Around {
    const { taken, helpers, records, functions, held } = this
    return {
      types: unit.types,
      taken,
      helpers,
      records,
      refuse: (refusal, at) => unit.refuse(refusal, at),
      recurses: (path) =>
        this.app.recurses(path) || (self !== undefined && this.app.recurses(self)),
      called: (path, at) => {
        const [to, known] = [this.app.at(path), this.app.knownOf(path)]
        if (!to || !known) return unit.refuse(this.app.stays(unit, path), at)
        let called = functions.get(path)
        if (!called) {
          const { params, gives, throws } = known
          called = { name: named('f_', to.name, taken), params, gives, throws }
          functions.set(path, called)
        }
        return called
      },
      constant: (path, at) => {
        const to = this.app.at(path)
        const known = to?.unit.values.get(to.name)
        if (!to || !known || to.unit.stays.has(to.name))
          return unit.refuse(this.app.stays(unit, path), at)
        const name = held.get(path) ?? named('c_', to.name, taken)
        held.set(path, name)
        return { code: name, type: known.type, made: true }
      },
    }
  }

  /** Writes the constants that were read since the last time. */
  private constants(): boolean {
    let whole = true
    for (const [path, name] of this.held) {
      const to = this.app.at(path)
      const known = to?.unit.values.get(to.name)
      const at = to?.unit.source.scan.constants.get(to.name)?.at
      if (!to || !known || at === undefined || this.written.has(name)) continue
      this.written.add(name)
      const ok = to.unit.attempt(to.name, () =>
        this.code.push(constantCode(this.around(to.unit), name, known.value, known.type, at)),
      )
      whole &&= ok
    }
    return whole
  }
}

/** The modules of the files `wanted`. `sources`: these and all files that they load. */
export function writeDuoryn(
  root: string,
  sources: readonly Typed[],
  wanted: readonly Source[],
  others: readonly Typed[] = [],
): Map<string, DuorynModule> {
  const app = new App(root, sources, others)
  return new Map(wanted.map((source) => [source.file, app.module(source)]))
}

/** The types in a file that TypeScript has not read. */
const UNKNOWN: Types = { at: () => undefined, signature: () => undefined, errors: [] }

/**
 * The modules of the app at `root` made of its `files`, which are given by their absolute path with their text. The
 * files that they import are read as well. Each module has all in it that its functions need. `others`: the rest of the
 * app's code, which may change a constant that a function reads.
 */
export async function duorynModules(
  root: string,
  files: ReadonlyMap<string, string>,
  others: readonly string[] = [],
): Promise<ReadonlyMap<string, DuorynModule>> {
  const all = new Files(root, files)
  const wanted = [...files].map(([file, text]) => all.read(file, text))
  const looked = others.flatMap((file) => all.look(file) ?? [])
  const sources = all.sources()
  const typed = looked.filter(({ file }) => /tsx?$/.test(file))
  const types = await askTypes(
    root,
    new Map([
      ...sources.map((of) => [of.file, questionsOf(of.text, of.scan, of.changes.names)] as const),
      ...typed.map(
        (of) => [of.file, { source: of.text, names: of.changes.names, functions: [] }] as const,
      ),
    ]),
  )
  const withTypes = (source: Source): Typed => [source, types.get(source.file) ?? UNKNOWN]
  return writeDuoryn(root, sources.map(withTypes), wanted, looked.map(withTypes))
}
