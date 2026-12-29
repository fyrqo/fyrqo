/**
 * The functions of a TypeScript file that only calculate, as a module in Duoryn (RFC 0046). A function that Duoryn can't
 * have, or that calls one, stays JavaScript, with the reason and the place. What finds, compiles and loads the module is
 * not here.
 */

import { relative, sep } from 'node:path'
import { askTypes, type Types } from '../targets/checker.ts'
import { PortableError } from '../targets/errors.ts'
import { NEVER, type Type } from '../targets/types.ts'
import { mayChange } from './changes.ts'
import { deedsIn, orderOf } from './deeds.ts'
import { draws } from './draws.ts'
import { type DuoFunction, endpointsOf, type InputPart } from './endpoint.ts'
import { type HelperName, helperCode, modulesOf } from './helpers.ts'
import { HOOK, type HookList, type HookOf, hooksIn, Locals, localsCode } from './hooks.ts'
import { Files, type Found, isFound, linkOf, type Source } from './links.ts'
import { named } from './names.ts'
import { PAGE_PART_NAME, type PageFile } from './page-part.ts'
import { isPlain } from './positions.ts'
import {
  type Around,
  type Called,
  constantCode,
  fieldName,
  functionCode,
  type RecordName,
  recordCode,
  typeCode,
} from './print.ts'
import { DUORYN } from './rules.ts'
import { questionsOf } from './scan.ts'
import { Takers } from './take.ts'
import { type Known, LIVE, type SchemasOf, type Serving, Unit } from './unit.ts'

/** The functions of a file in Duoryn. */
export interface DuorynModule {
  /** The text of the module, or `undefined` when no function has a Duoryn form. */
  readonly code: string | undefined
  /** The functions that others may call, by the name that the file exports them with. */
  readonly functions: ReadonlyMap<string, Called>
  /** Why the others stay JavaScript, by their name in the file. */
  readonly stays: ReadonlyMap<string, PortableError>
}

/** Who calls the functions that a file exports. Compiled code never sees which of two alike objects it has. */
export type Callers = 'javascript' | 'duoryn'

/** A file with the types of its names. */
type Typed = readonly [Source, Types]

/** The files of an app, each of which becomes a module of its own with what it uses of the others. */
class App {
  /** Some file of a server has a component that a browser brings to life. */
  readonly hasIslands: boolean
  private readonly units: Unit[] = []
  private readonly bySource = new Map<Source, number>()
  private readonly recursive = new Map<string, boolean>()
  /** The functions that may give what is not theirs alone, with the place where they do. */
  readonly shared = new Map<string, number>()
  /** The functions that may cut through a character, also in one that they call (`HALF`). */
  readonly cuts = new Set<string>()
  /** The endpoints that show all fields of their input. */
  readonly exact = new Set<string>()
  /** What functions do outside of the program, by their path. */
  private readonly done = new Map<string, ReturnType<typeof deedsIn>>()
  /** What the hooks of the app add to `ctx.locals`, in an app that has some. */
  readonly locals: Locals | undefined
  /** Where JSON of another server is read after something that must be done once, by the unit. */
  readonly late = new Map<Unit, Set<number>>()

  constructor(
    private readonly root: string,
    sources: readonly Typed[],
    /** Files that are only looked at for what they change. */
    private readonly others: readonly Typed[],
    /** Who calls the functions that a file exports. */
    readonly callers: Callers,
    /** The functions of `.duo` files by their path in the form, and whose endpoints a server has. */
    readonly duo: ReadonlyMap<string, DuoFunction> = new Map(),
    readonly serving?: Pick<Serving, 'duo'> & {
      readonly asks: Asks
      /** Where the browser finds the code of the islands of a file. */
      urls(file: string): string | undefined
      readonly files: ReadonlySet<Source>
      readonly pages: ReadonlyMap<string, PageFile>
      readonly hooks: readonly HookOf[]
    },
  ) {
    for (const [source] of sources) this.bySource.set(source, this.bySource.size)
    const pathOf = ({ in: source, name }: Found): string => `${this.bySource.get(source)} ${name}`
    this.locals = serving?.hooks.length ? new Locals() : undefined
    this.hasIslands = !!serving && sources.some(([{ scan }]) => scan.islands.size > 0)
    for (const [source, types] of sources) {
      const own = serving && {
        islands: this.hasIslands,
        endpoints: serving.files.has(source),
        schemas: serving.asks.schemas,
        page: serving.pages.get(source.file),
        hooks: serving.hooks.filter((hook) => hook.in === source),
        duo: serving.duo,
      }
      this.units.push(new Unit(source, types, pathOf, own))
    }
    for (const unit of this.units) {
      this.fixed(unit)
      this.straight(unit)
    }
    // A function throws when it calls one that does, as each one of a `.duo` file may.
    const all = this.units.flatMap((unit) => [...unit.known.values()])
    for (let more = true; more; ) {
      more = false
      for (const known of all) {
        const throws = (to: string): boolean => this.duo.has(to) || !!this.knownOf(to)?.throws
        if (known.throws || ![...known.calls].some(throws)) continue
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

  /** Notes that the function at `path` may cut through a character. Those that call it then throw as well. */
  cut(path: string): void {
    if (this.cuts.has(path)) return
    this.cuts.add(path)
    const known = this.knownOf(path)
    if (known) known.throws = true
    for (const unit of this.units)
      for (const [name, { uses }] of unit.known) if (uses.has(path)) this.cut(unit.path(name))
  }

  /** All that the function at `path` calls, also through others. It is among them when it calls itself. */
  private called(path: string, all = new Set<string>()): ReadonlySet<string> {
    for (const to of this.knownOf(path)?.uses ?? []) {
      if (all.has(to)) continue
      all.add(to)
      this.called(to, all)
    }
    return all
  }

  /** Whether the function at `path` does something besides its result, also through others. */
  acts(path: string): boolean {
    return [path, ...this.called(path)].some(
      (to) => this.duo.get(to)?.effects || this.deeds(to).has('sends'),
    )
  }

  /** Whether the function at `path` calls another server, also through others. */
  asks(path: string): boolean {
    return [path, ...this.called(path)].some((to) => this.deeds(to).size > 0)
  }

  private deeds(path: string): ReturnType<typeof deedsIn> {
    const known = this.done.get(path) ?? deedsIn(this.knownOf(path)?.fn)
    this.done.set(path, known)
    return known
  }

  /** The strategies of the islands that the function at `path` draws, also through others. */
  islands(path: string): readonly string[] {
    return [path, ...this.called(path)].flatMap((to) => strategiesIn(this.knownOf(to)?.fn))
  }

  /** Refuses calls of other servers that JavaScript may have to do once more after something that must be done once. */
  private outside({ unit, name, layouts }: Wanted): void {
    const path = unit.path(name)
    if (
      this.serving?.asks.perHost &&
      [unit, ...(layouts ?? [])].some((of) => this.asks(of.path(name)))
    )
      unit.attempt(name, () => unit.refuse(DUORYN.callsPerHost(), unit.known.get(name)?.fn.at ?? 0))
    // A page that does something has no form at all (`once`).
    if (layouts) return
    const { again, late } = orderOf(path, (to) => {
      const duo = this.duo.get(to)
      const known = this.knownOf(to)
      return duo ? { effects: duo.effects === true } : known && { form: known.fn }
    })
    for (const { path: of, at } of late) {
      const to = this.at(of)?.unit
      if (to) this.late.set(to, (this.late.get(to) ?? new Set()).add(at))
    }
    if (!again) return
    const at = again.path === path ? again.at : (unit.known.get(name)?.fn.at ?? 0)
    unit.attempt(name, () => unit.refuse(DUORYN.askedAgain(), at))
  }

  /** Leaves out the async functions of `unit` that call themselves. */
  private straight(unit: Unit): void {
    for (const [name, { fn }] of unit.known) {
      const path = unit.path(name)
      if (fn.waits && this.called(path).has(path))
        unit.attempt(name, () => unit.refuse(DUORYN.asyncCircle(), fn.at))
    }
  }

  /** What is known of the module so far: it is written again when that grows, as it holds for all of it. */
  get learned(): number {
    return this.shared.size + this.cuts.size + this.exact.size + (this.locals?.learned ?? 0)
  }

  /** Refuses what JavaScript may have to run once more, after it did something: a page that fails, or a cut. */
  once({ unit, name, layouts, hook }: Wanted): void {
    const { told } = this.serving?.asks ?? {}
    if (hook === 'after') this.last(unit, name, told)
    for (const of of hook === 'after' ? [] : [unit, ...(layouts ?? [])]) {
      const path = of.path(name)
      if (!(layouts || hook || told || this.cuts.has(path)) || !this.acts(path)) continue
      const why = hook
        ? DUORYN.hookActs()
        : layouts
          ? DUORYN.pageActs()
          : told
            ? DUORYN.toldAgain()
            : DUORYN.cutAgain()
      of.attempt(name, () => of.refuse(why, of.known.get(name)?.fn.at ?? 0))
    }
  }

  /** Refuses what an `after` hook may not do: the route has done its work, so the JavaScript can't take over any more. */
  private last(unit: Unit, name: string, told: boolean | undefined): void {
    const path = unit.path(name)
    const known = unit.known.get(name)
    if (!known) return
    const throws = [...known.calls].some((to) => this.duo.has(to) || this.knownOf(to)?.throws)
    const why =
      this.acts(path) || this.asks(path)
        ? DUORYN.hookActs()
        : throws
          ? DUORYN.afterThrows()
          : told && known.throws
            ? DUORYN.toldAgain()
            : undefined
    if (why) unit.attempt(name, () => unit.refuse(why, known.fn.at))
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
    return DUORYN.staysJavaScript(name.replace(LIVE, ''), unit === from ? '' : where)
  }

  private unitOf(source: Source): Unit | undefined {
    return this.units[this.bySource.get(source) ?? -1]
  }

  /** The endpoints and pages all of whose files have a form, and why the others have none. */
  server(sources: readonly Source[], pages: readonly PageSources[]): ServerText {
    const all: Wanted[] = sources.flatMap((source) => {
      const unit = this.unitOf(source)
      return unit
        ? [...endpointsOf(source.scan)].map(([method, { name }]) => ({ unit, method, name }))
        : []
    })
    for (const { page, layouts } of pages) {
      const unit = this.unitOf(page)
      const around = layouts.flatMap((layout) => this.unitOf(layout) ?? [])
      if (unit) all.push({ unit, method: 'GET', name: PAGE_PART_NAME, layouts: around })
    }
    const errorsOf = (wanted: readonly Wanted[]): PortableError[] => [
      ...new Set(
        wanted.flatMap(({ unit, name, layouts = [] }) =>
          [unit, ...layouts].flatMap((of) => of.stays.get(name) ?? []),
        ),
      ),
    ]
    const hooks = (this.serving?.hooks ?? []).flatMap(({ in: source, item, list }): Wanted[] => {
      const unit = this.unitOf(source)
      return unit ? [{ unit, method: '', name: item.name + HOOK[list], hook: list }] : []
    })
    for (const one of [...hooks, ...all]) this.outside(one)
    let wanted = all
    // Each round finds more that has no form, until all of it is known: whoever reads the reasons wants them at once.
    for (let known = -1; ; ) {
      const [first] = wanted
      const text = first && new ModuleText(this, first.unit).server(wanted, hooks)
      for (const one of [...hooks, ...wanted]) this.once(one)
      // They run before every route.
      const around = errorsOf(hooks)
      if (around.length) return { ...NO_SERVER, around }
      const errors = errorsOf(wanted)
      if (!errors.length && (text || !first))
        return { ...(text ?? NO_SERVER), stays: errorsOf(all) }
      if (errors.length && errors.length === known) {
        // A file goes as a whole: its endpoints may share what it holds.
        const files = new Set(errors.map(({ file }) => file))
        wanted = wanted.filter(
          ({ unit, layouts = [] }) =>
            ![unit, ...layouts].some(({ source }) => files.has(source.file)),
        )
        known = -1
      } else known = errors.length
    }
  }

  module(source: Source): DuorynModule {
    const unit = this.units[this.bySource.get(source) ?? -1]
    if (!unit) throw new Error(`${source.file} was not read.`)
    for (;;) {
      const text = new ModuleText(this, unit).write()
      // Without a text one more function turned out to stay JavaScript.
      if (!text) continue
      const stays = new Map(unit.stays)
      // JavaScript only calls what the file exports.
      for (const name of new Set(source.scan.exports.values())) {
        const at = this.shared.get(unit.path(name))
        if (at === undefined || this.callers === 'duoryn' || stays.has(name)) continue
        stays.set(name, unit.error(DUORYN.givenBack(), at))
      }
      return { ...text, stays }
    }
  }
}

/** The strategies of the islands in `form`. */
function strategiesIn(form: unknown): string[] {
  if (typeof form !== 'object' || form === null) return []
  const op = Reflect.get(form, 'op')
  const own = op === 'island' ? [String(Reflect.get(form, 'strategy'))] : []
  // A page that is one is on screen from the start.
  if (op === 'part' && Reflect.get(form, 'island')) own.push('load')
  return [...own, ...Object.values(form).flatMap(strategiesIn)]
}

/** An endpoint to compile. */
interface Wanted {
  readonly unit: Unit
  readonly method: string
  readonly name: string
  /** Of a page: its layouts, the outermost first. */
  readonly layouts?: readonly Unit[]
  /** It is a hook, which runs before or after all endpoints and pages. */
  readonly hook?: HookList
}

/** The files of a page: its layouts with the outermost first. */
interface PageSources {
  readonly page: Source
  readonly layouts: readonly Source[]
}

/** A compiled endpoint. */
export interface Endpoint {
  readonly file: string
  readonly method: string
  /** Its function, which takes the request and then `inputs`, each made by its `taker`. */
  readonly name: string
  readonly inputs: readonly EndpointInput[]
  /** It changes something outside of the program. */
  readonly acts?: boolean
  /** Of a page, whose function gives a `Shown`: the functions of its layouts, the outermost first. */
  readonly layouts?: readonly string[]
  /** It may have islands, and some of them start with the page (`client:load`). */
  readonly islands?: 'load' | 'later' | undefined
}

/** A checked input of an endpoint. */
export interface EndpointInput {
  readonly part: InputPart
  /** The function that makes it of checked JSON. */
  readonly taker: string
  /** The function that tells whether JSON has the fields of the type alone, where the endpoint shows them all. */
  readonly exact?: string | undefined
  readonly type: Type
  /** What Duoryn calls the type, and those in it: `typeCode()`. */
  readonly named: (type: Type) => string
}

/** The endpoints of a server, and all functions, records and constants that they need. */
export interface ServerText {
  readonly code: string
  /** The standard modules that it uses. */
  readonly modules: readonly string[]
  readonly endpoints: readonly Endpoint[]
  /** The functions of the app's hooks. */
  readonly hooks: ServerHooks
  /** Why the endpoints of the other files have no form. */
  readonly stays: readonly PortableError[]
  /** Why a hook has no form, and with it no endpoint. */
  readonly around?: readonly PortableError[]
}

/** The functions of the hooks that run around each route, in the order of their lists. */
export interface ServerHooks {
  readonly before: readonly string[]
  /** `throws`: whether it gives a `Result`. */
  readonly after: readonly { readonly name: string; readonly throws: boolean }[]
  /** The fields of `ctx.locals` that `after` reads, by their name in Duoryn: without one, the JavaScript answers. */
  readonly needed: readonly string[]
}

export const NO_HOOKS: ServerHooks = { before: [], after: [], needed: [] }

/** What a server has none of whose routes has a form. */
export const NO_SERVER: ServerText = {
  code: '',
  modules: [],
  endpoints: [],
  hooks: NO_HOOKS,
  stays: [],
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
  private readonly takers: Takers

  constructor(
    private readonly app: App,
    private readonly unit: Unit,
  ) {
    this.takers = new Takers(this.around(unit))
  }

  write(): Pick<DuorynModule, 'code' | 'functions'> | undefined {
    const { exports, functions: all } = this.unit.source.scan
    const locals = new Set(exports.values())
    const paths = new Map(
      [...all.keys()]
        .filter((name) => locals.has(name) && !this.unit.stays.has(name))
        .map((name) => [name, this.unit.path(name)] as const)
        .filter(([, path]) => this.app.callers === 'duoryn' || !this.app.shared.has(path)),
    )
    const own = this.around(this.unit)
    for (const path of paths.values()) own.called(path, 0)
    const { learned } = this.app
    const whole = this.bodies(new Set(paths.values()))
    // What a function gives counts for those that call it, which may stand before it.
    if (!whole || this.app.learned > learned) return undefined
    const uses = modulesOf(this.helpers).map((name) => `use ${name}`)
    const parts = [...uses, ...recordCode(own), ...helperCode(this.helpers), ...this.code]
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

  /** Writes the functions that were called, and those that they call. `open`: those that others may call. */
  private bodies(open: ReadonlySet<string>): boolean {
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
    return whole
  }

  /** The endpoints `wanted` with all that they need, and with what takes their checked input. */
  server(
    wanted: readonly Wanted[],
    hooks: readonly Wanted[],
  ): Omit<ServerText, 'stays'> | undefined {
    const { takers } = this
    const endpoints: Endpoint[] = []
    const open = new Set<string>()
    let whole = true
    // The hooks first: what they give is known when the code that reads it is written.
    const before: string[] = []
    const after: { name: string; throws: boolean }[] = []
    for (const { unit, name, hook } of hooks) {
      const known = unit.known.get(name)
      if (!known || unit.stays.has(name)) continue
      open.add(unit.path(name))
      const called = this.around(unit).called(unit.path(name), known.fn.at)
      if (hook === 'after') after.push({ name: called.name, throws: called.throws })
      else before.push(called.name)
    }
    for (const { unit, method, name, layouts } of wanted) {
      const known = unit.known.get(name)
      if (!known || unit.stays.has(name)) continue
      whole =
        unit.attempt(name, () => {
          const inputs = (known.inputs ?? []).map(({ part, at }, i) => {
            const type = known.params[i] ?? NEVER
            const taker = takers.taker(type, at)
            const exact = this.app.exact.has(unit.path(name)) ? takers.exact(type) : undefined
            const named = (of: Type): string => typeCode(this.around(unit), of)
            return { part, taker, exact, type, named }
          })
          const [own = '', ...around] = [unit, ...(layouts ?? [])].map((of) => {
            open.add(of.path(name))
            return this.around(of).called(of.path(name), known.fn.at).name
          })
          const acts = this.app.acts(unit.path(name))
          const of = { file: unit.source.file, method, name: own, inputs, acts }
          const drawn = [unit, ...(layouts ?? [])].flatMap((from) =>
            this.app.islands(from.path(name)),
          )
          const islands = drawn.length ? (drawn.includes('load') ? 'load' : 'later') : undefined
          endpoints.push(layouts ? { ...of, layouts: around, islands } : of)
        }) && whole
    }
    const { learned } = this.app
    whole = this.bodies(open) && whole
    if (!whole || this.app.learned > learned) return undefined
    const own = this.around(this.unit)
    const modules = modulesOf(this.helpers)
    const locals = this.app.locals ? localsCode(own) : []
    const needed = [...(this.app.locals?.needed ?? [])].map(fieldName)
    const parts = [
      ...locals,
      ...recordCode(own),
      ...helperCode(this.helpers),
      ...takers.code,
      ...this.code,
    ]
    return { code: `${parts.join('\n\n')}\n`, modules, endpoints, hooks: { before, after, needed } }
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
      cuts: () => {
        if (self !== undefined) this.app.cut(self)
      },
      exact: () => {
        const inputs = self === undefined ? undefined : this.app.knownOf(self)?.inputs
        // It is written once more when one is found to need it.
        if (self === undefined || !inputs?.length || functions.get(self)?.exact) return false
        this.app.exact.add(self)
        return true
      },
      live: self !== undefined && (self.endsWith(LIVE) || this.app.knownOf(self)?.live === true),
      islands: this.app.hasIslands,
      page: self?.endsWith(` ${PAGE_PART_NAME}`) === true,
      compared: this.app.serving?.asks.compared,
      locals: this.app.locals,
      draws: (value) => draws(value, (path) => this.app.knownOf(path)?.fn),
      urlOf: (file) => this.app.serving?.urls(file),
      halves: self !== undefined && (this.app.cuts.has(self) || this.app.asks(self)),
      outside: this.app.serving && {
        late: (at) => this.app.late.get(unit)?.has(at) ?? false,
        reader: (type, at) => this.takers.reader(type, at),
      },
      shares: () => {
        const at = self === undefined ? undefined : this.app.knownOf(self)?.fn.at
        if (self !== undefined && at !== undefined) this.app.shared.set(self, at)
      },
      called: (path, at) => {
        const duo = this.app.duo.get(path)
        if (duo) return { ...duo, throws: true, own: true }
        const [to, known] = [this.app.at(path), this.app.knownOf(path)]
        if (!to || !known) return unit.refuse(this.app.stays(unit, path), at)
        let called = functions.get(path)
        if (!called) {
          const { params, gives, throws } = known
          const own = !this.app.shared.has(path)
          const endpoint = known.inputs !== undefined
          const acts = endpoint || this.app.acts(path) || this.app.asks(path)
          const name = named('f_', to.name, taken)
          const exact = this.app.exact.has(path)
          called = { name, params, gives, throws, own, endpoint, acts, exact }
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
        const { value } = known
        const plain = value.op === 'text' && isPlain(value.value)
        return { code: name, type: known.type, made: true, plain }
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
  callers: Callers = 'javascript',
): Map<string, DuorynModule> {
  const app = new App(root, sources, others, callers)
  return new Map(wanted.map((source) => [source.file, app.module(source)]))
}

/** The types in a file that TypeScript has not read. */
const UNKNOWN: Types = { at: () => undefined, signature: () => undefined, errors: [] }

/**
 * The modules of the app at `root` made of its `files`, which are given by their absolute path with their text. The
 * files that they import are read as well. Each module has all in it that its functions need. `others`: the rest of the
 * app's code, which may change a constant that a function reads. `callers`: who calls what a file exports, as JavaScript sees
 * whether it gets an object that it gave.
 */
export async function duorynModules(
  root: string,
  files: ReadonlyMap<string, string>,
  others: readonly string[] = [],
  callers: Callers = 'javascript',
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
  return writeDuoryn(root, sources.map(withTypes), wanted, looked.map(withTypes), callers)
}

const DUO = 'duo:'

/** A function of a `.duo` file that endpoints may call. */
export interface DuoCallable extends DuoFunction {
  /** The import and the name in it: `duo:lib/primes`, `primes`. */
  readonly from: string
  readonly exported: string
}

/** What the options of an app mean for its compiled code. */
export interface Asks {
  /** The app limits its calls to one host (`server.fetch.connectionsPerHost`). */
  readonly perHost?: boolean
  /**
   * `security.report` compares the scripts of each page, and these of its headers, with those that the build knows. Code
   * that could make a difference stays JavaScript, which reports it.
   */
  readonly compared?: ReadonlySet<string> | undefined
  /** The app hears of errors (`handleError`): the JavaScript answers the request again and tells it. */
  readonly told?: boolean | undefined
  readonly schemas?: SchemasOf | undefined
  /** The app's `src/hooks.ts` with its text, and which hooks it has. */
  readonly hooks?:
    | {
        readonly file: string
        readonly text: string
        readonly lists: readonly HookList[]
      }
    | undefined
}

/** The pages of a server, by the absolute paths of their files. */
export interface Pages {
  /** Each file with its text. */
  readonly files: ReadonlyMap<string, PageFile & { readonly text: string }>
  /** `layouts`: the outermost first. */
  readonly routes: readonly { readonly page: string; readonly layouts: readonly string[] }[]
  /** Where the browser finds the code of the islands of a file, by its absolute path. */
  readonly urls?: (file: string) => string | undefined
}

/**
 * The endpoints of the route `files` of the app at `root`, given with their text, and its `pages`, that have a Duoryn
 * form. `callables`: the functions of the `.duo` files with these names, which these or what they import from the app
 * call.
 */
export async function duorynServer(
  root: string,
  files: ReadonlyMap<string, string>,
  callables: (names: readonly string[]) => Promise<readonly DuoCallable[]>,
  pages: Pages = { files: new Map(), routes: [] },
  asks: Asks = {},
): Promise<ServerText> {
  const texts = [...pages.files].map(([file, { text }]) => [file, text] as const)
  const all = new Files(root, new Map([...files, ...texts]))
  const wanted = [...files].map(([file, text]) => all.read(file, text))
  const around = asks.hooks && all.read(asks.hooks.file, asks.hooks.text)
  let hooks: readonly HookOf[] = []
  try {
    if (around)
      hooks = (asks.hooks?.lists ?? []).flatMap((list) =>
        hooksIn(around, list, (refusal, at) => {
          throw new PortableError(refusal, around.file, around.text, at)
        }),
      )
  } catch (error) {
    if (!(error instanceof PortableError)) throw error
    return { ...NO_SERVER, around: [error] }
  }
  const shown = new Map(texts.map(([file, text]) => [file, all.read(file, text)]))
  const sources = all.sources()
  const types = await askTypes(
    root,
    new Map(
      sources.map((of) => [of.file, questionsOf(of.text, of.scan, of.changes.names)] as const),
    ),
  )
  const pathOf = (from: string, name: string): string => `duo ${from} ${name}`
  const named = sources.flatMap(({ scan }) => [...scan.imports.values()].map((i) => i.source))
  const names = new Set(
    named.flatMap((name) => (name.startsWith(DUO) ? name.slice(DUO.length) : [])),
  )
  const callable = names.size ? await callables([...names].sort()) : []
  const duo = new Map(callable.map((fn) => [pathOf(fn.from, fn.exported), fn] as const))
  const typed = sources.map((source): Typed => [source, types.get(source.file) ?? UNKNOWN])
  const app = new App(root, typed, [], 'duoryn', duo, {
    files: new Set(wanted),
    pages: pages.files,
    hooks,
    urls: pages.urls ?? (() => undefined),
    asks,
    duo: (from, name) => {
      const path = pathOf(from, name)
      const fn = duo.get(path)
      return fn && { path, params: fn.params.length }
    },
  })
  const routes = pages.routes.flatMap(({ page, layouts }) => {
    const [own, ...around] = [page, ...layouts].flatMap((file) => shown.get(file) ?? [])
    return own ? [{ page: own, layouts: around }] : []
  })
  return app.server(wanted, routes)
}
