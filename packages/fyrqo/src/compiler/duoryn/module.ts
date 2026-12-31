/**
 * The functions of a TypeScript file that only calculate, as a module in Duoryn (RFC 0046). A function that Duoryn can't
 * have, or that calls one, stays JavaScript, with the reason and the place. What finds, compiles and loads the module is
 * not here.
 */

import { relative, sep } from 'node:path'
import { SEVERAL } from '../rust/request.ts'
import type { EnvBound } from '../rust/typed-bound.ts'
import { askTypes, type Types } from '../targets/checker.ts'
import { OF_CLASS } from '../targets/classes.ts'
import type { PortableError } from '../targets/errors.ts'
import type { Value } from '../targets/form.ts'
import { present, type RecordType, type Type } from '../targets/types.ts'
import { looksAt } from './after.ts'
import { Blanks } from './blank.ts'
import { mayChange } from './changes.ts'
import type { Called } from './code.ts'
import { contextCalls, joinedSaid, type Said, saidIn } from './contexts.ts'
import { callsIn, constantsIn, deedsIn, orderOf, regionsIn, throwsRedirect } from './deeds.ts'
import { actionOf, type DuoFunction, endpointsOf } from './endpoint.ts'
import { changedIn, isData, MayGive, typeOfConstant } from './given.ts'
import { Held } from './held.ts'
import { type HookOf, hookName, isLast, Locals } from './hooks.ts'
import { Files, type Found, IMAGE_FILE, type Source } from './links.ts'
import { ModuleText } from './module-text.ts'
import { type Deed, isOnce, isOutside } from './outside.ts'
import { HEAD } from './page-head.ts'
import { PAGE_AFTER_NAME, PAGE_PART_NAME, type PageFile } from './page-part.ts'
import { bodyReads } from './request.ts'
import { DUORYN } from './rules.ts'
import { questionsOf } from './scan.ts'
import { type Asks, type Natives, NO_SERVER, type ServerText } from './server-text.ts'
import { isMany } from './speech.ts'
import { isFixed, saysIn } from './speech-constants.ts'
import { type Known, LIVE, type Serving, Unit } from './unit.ts'
import { filesOf, type PageSources, strategiesIn, type Wanted } from './wanted.ts'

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
export type Typed = readonly [Source, Types]

/** A constant that the JavaScript gives. */
interface Given {
  readonly unit: Unit
  readonly name: string
  readonly type: Type
}

/** The files of an app, each of which becomes a module of its own with what it uses of the others. */
export class App {
  /** Some file of a server has a component that a browser brings to life. */
  readonly hasIslands: boolean
  /** The app draws an `<Image>`. */
  readonly hasImages: boolean
  private readonly units: Unit[] = []
  private readonly bySource = new Map<Source, number>()
  private readonly recursive = new Map<string, boolean>()
  /** The functions that may give what is not theirs alone, with the place where they do. */
  readonly shared = new Map<string, number>()
  /** The functions that may cut through a character, also in one that they call (`HALF`). */
  readonly cuts = new Set<string>()
  /** Those that may do it after they have done something that must be done once. */
  readonly tooLate = new Set<string>()
  /** The functions with a side of a test that has no form, and why. */
  readonly losses = new Map<string, PortableError>()
  /** The functions that have an object with fewer fields than JavaScript has in it, or in another order. */
  readonly loose = new Set<string>()
  /** The records whose JSON is shown and that may come from outside (`carried.ts`). */
  readonly carrying: RecordType[] = []
  /** What elements say that are empty texts. */
  readonly blanks = new Blanks()
  /** What functions do outside of the program, by their path. */
  private readonly done = new Map<string, ReturnType<typeof deedsIn>>()
  /** What functions with the context say of an answer, by their path. */
  private readonly said = new Map<string, Said>()
  /** The constants that it reads itself. */
  private readonly read = new Map<string, ReturnType<typeof constantsIn>>()
  /** What the hooks of the app add to `ctx.locals`, in an app that has some. */
  readonly locals: Locals | undefined
  /** The constants that the JavaScript beside the program may give it. */
  private readonly mayGive: MayGive | undefined
  /** The constants that have one name only. */
  private readonly held: Held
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
      readonly natives?: Natives | undefined
      readonly inEnv?: EnvBound | undefined
      /** What the app says of the values of its sessions (`SessionData`), in one that has them. */
      readonly session?: Type | undefined
      /** Where the browser finds the code of the islands of a file. */
      urls(file: string): string | undefined
      readonly files: ReadonlySet<Source>
      readonly pages: ReadonlyMap<string, PageFile>
      readonly hooks: readonly HookOf[]
      /** The hooks on the way to a route, by its file. */
      readonly asked: ReadonlyMap<string, readonly HookOf[]>
    },
  ) {
    for (const [source] of sources) this.bySource.set(source, this.bySource.size)
    const pathOf = ({ in: source, name }: Found): string => `${this.bySource.get(source)} ${name}`
    const hooks = serving ? [...serving.hooks, ...[...serving.asked.values()].flat()] : []
    this.locals = hooks.length ? new Locals() : undefined
    this.hasIslands = !!serving && sources.some(([{ scan }]) => scan.islands.size > 0)
    this.hasImages = sources.some(([{ file }]) => file === IMAGE_FILE)
    for (const [source, types] of sources) {
      const own = serving && {
        islands: this.hasIslands,
        heads: serving.pages.size > 0,
        endpoints: serving.files.has(source),
        schemas: serving.asks.schemas,
        env: serving.asks.env,
        lang: isMany(serving.asks.speech) ? SEVERAL : serving.asks.lang,
        speaks: serving.asks.speech !== undefined,
        preferences: serving.asks.preferences,
        natives: serving.natives,
        inEnv: serving.inEnv,
        actions: serving.asks.actions,
        page: serving.pages.get(source.file),
        hooks: hooks.filter((hook) => hook.in === source),
        typesOf: (of: Source) => sources.find(([one]) => one === of)?.[1],
        sourceAt: (file: string) => sources.find(([one]) => one.file === file)?.[0],
        duo: serving.duo,
      }
      this.units.push(new Unit(source, types, pathOf, own))
    }
    this.held = new Held(this.typed().map(([source]) => source))
    this.mayGive = serving?.asks.gives ? new MayGive(this.typed(), this.held) : undefined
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

  /** All files whose code runs in the app. */
  private typed(): Typed[] {
    return [...this.units.map(({ source, types }): Typed => [source, types]), ...this.others]
  }

  /** Leaves out the constants of `unit` whose value may be another one later. */
  private fixed(unit: Unit): void {
    const { constants, functions } = unit.source.scan
    for (const [name, { type }] of unit.values) this.fixedAs(unit, name, type, [name])
    // The functions of an object at the top of the file, which other code may replace (`objects.ts`).
    const ofObjects = new Map<string, string[]>()
    for (const name of functions.keys()) {
      const [object = ''] = name.split(OF_CLASS)
      if (object === name || !constants.has(object)) continue
      ofObjects.set(object, [...(ofObjects.get(object) ?? []), name])
    }
    for (const [name, those] of ofObjects) {
      const type = typeOfConstant(unit, name)
      if (type) this.fixedAs(unit, name, type, those)
    }
  }

  /** Leaves out `those` of `unit` when the constant `name`, which has the type `type`, may be changed. */
  private fixedAs(unit: Unit, name: string, type: Type, those: readonly string[]): void {
    const item = unit.source.scan.constants.get(name)
    if (!item) return
    const change = changedIn(this.typed(), unit, name, (place, types, isIt) =>
      mayChange(place, types, type, isIt, this.held.has(unit.source, name)),
    )
    if (!change) return
    const { source, line } = change
    const where = source === unit.source ? `in line ${line}` : this.placed(source, line)
    for (const one of those)
      unit.attempt(one, () => unit.refuse(DUORYN.changed(name, where), item.at))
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

  /** What the function at `path` does, or what the value of the constant is. */
  private formOf(path: string): unknown {
    const to = this.at(path)
    return this.knownOf(path)?.fn ?? to?.unit.values.get(to.name)?.value
  }

  /** The functions that the one at `path` calls, and the constants that it reads. */
  private usedBy(path: string): readonly string[] {
    const to = this.at(path)
    const read = this.read.get(path) ?? constantsIn(this.formOf(path))
    this.read.set(path, read)
    return [...(this.knownOf(path)?.uses ?? to?.unit.values.get(to.name)?.uses ?? []), ...read]
  }

  /**
   * All that the function or the constant at `path` calls and reads, also through others. It is among them when it calls
   * itself.
   */
  private called(path: string, all = new Set<string>()): ReadonlySet<string> {
    for (const to of this.usedBy(path)) {
      if (all.has(to)) continue
      all.add(to)
      this.called(to, all)
    }
    return all
  }

  /** Whether the function at `path` does something besides its result, also through others. */
  acts(path: string): boolean {
    return [path, ...this.called(path)].some(
      (to) => this.duo.get(to)?.effects || [...this.deeds(to)].some(isOnce),
    )
  }

  /** Whether an object that the function or the constant at `path` gives may be a loose one. */
  loosens(path: string): boolean {
    return this.loose.size > 0 && [path, ...this.called(path)].some((to) => this.loose.has(to))
  }

  /** Whether the function at `path` calls another server, also through others. */
  asks(path: string): boolean {
    return this.does(path, isOutside)
  }

  /** Whether the function or the constant at `path` says something in the language of the request, of which there are some. */
  speaks(path: string): boolean {
    if (!isMany(this.serving?.asks.speech)) return false
    // The browser has texts for an island, also where the server shows none.
    return this.does(path, (deed) => deed === 'speaks') || this.islands(path).length > 0
  }

  /** Whether JavaScript has worked out something of the constant with this `value` in the language of the code. */
  settles(value: Value): boolean {
    return isFixed(
      value,
      (part) =>
        deedsIn(part).has('speaks') ||
        [...callsIn(part), ...constantsIn(part)].some((to) => this.speaks(to)),
    )
  }

  /** Whether one of the things that the function at `path` does is `such`, also through others. */
  does(path: string, such: (deed: Deed) => boolean = (deed) => deed !== 'speaks'): boolean {
    return [path, ...this.called(path)].some((to) => [...this.deeds(to)].some(such))
  }

  /** Whether other servers have to do with what `form` does. */
  actsIn(form: unknown): boolean {
    return (
      [...deedsIn(form)].some(isOutside) ||
      [...callsIn(form)].some((to) => this.asks(to) || this.acts(to))
    )
  }

  /** Whether `form` does something that must be done once. */
  changesIn(form: unknown): boolean {
    return [...deedsIn(form)].some(isOnce) || [...callsIn(form)].some((to) => this.acts(to))
  }

  /** The same without the objects of `bindings`, whose calls come one after the other. */
  waitsIn(form: unknown): boolean {
    const isCall = (deed: Deed): boolean => isOutside(deed) && deed !== 'gets' && deed !== 'changes'
    return (
      [...deedsIn(form)].some(isCall) ||
      [...callsIn(form)].some((to) => this.does(to, isCall) || this.duo.get(to)?.effects === true)
    )
  }

  private deeds(path: string): ReturnType<typeof deedsIn> {
    if (this.mayGive?.read.has(path)) return new Set<Deed>(['given'])
    const known = this.done.get(path)
    if (known) return known
    const deeds = deedsIn(this.formOf(path))
    this.done.set(path, deeds)
    return deeds
  }

  /**
   * The constant at `path`, when it stays JavaScript and that may say what it is, or what is at `fields` of it. `type`: of
   * what the place reads. Whoever reads one has other effects.
   */
  given(path: string, fields: readonly string[], type: Type | undefined): Given | undefined {
    const to = this.at(path)
    if (!to) return undefined
    const { stays, packaged, values, source } = to.unit
    if (isMany(this.serving?.asks.speech) && saysIn(source, to.name)) return undefined
    // `const CHAIN = main` has a form, and what is in it has none.
    const isOut = stays.has(to.name) || packaged.has(to.name)
    if (!isOut && values.get(to.name)?.type.is !== 'unclear') return undefined
    const of = fields.length ? type : typeOfConstant(to.unit, to.name)
    if (!of || !isData(of) || !this.mayGive?.has(to.unit, to.name, fields, of)) return undefined
    this.mayGive.read.add(path)
    return { ...to, type: of }
  }

  /** What the function at `path`, which gets the request, reads and says of an answer, also through others. */
  says(path: string): Said {
    const known = this.said.get(path)
    if (known) return known
    const seen = new Set([path])
    for (const one of seen) for (const to of contextCalls(this.formOf(one))) seen.add(to)
    const said = joinedSaid([...seen].map((one) => saidIn(this.formOf(one))))
    this.said.set(path, said)
    return said
  }

  /** Whether the function at `path` may throw a redirect, also through others. */
  leads(path: string): boolean {
    return [path, ...this.called(path)].some((to) => throwsRedirect(this.knownOf(to)?.fn))
  }

  /** Refuses a route, or a function that it gives the context to, that may read the body of the request twice. */
  private bodyOnce(wanted: Wanted): void {
    const seen = (path: string): Set<string> => {
      const all = new Set([path])
      for (const one of all) for (const to of contextCalls(this.formOf(one))) all.add(to)
      return all
    }
    const reads = (path: string): boolean =>
      [...seen(path)].some((one) => bodyReads(this.knownOf(one)?.fn.body).length > 0)
    for (const { unit, name } of filesOf(wanted)) {
      const own = unit.path(name)
      for (const path of seen(own)) {
        const to = this.at(path)
        const { layouts, hook } = wanted
        const none = path === own && (layouts || hook || unit.known.get(name)?.hasBody)
        const at = bodyReads(this.knownOf(path)?.fn.body, reads)[none ? 0 : 1]
        if (to && at !== undefined)
          to.unit.attempt(to.name, () => to.unit.refuse(DUORYN.bodyAgain(), at))
      }
    }
  }

  /** The strategies of the islands that the function at `path` draws, also through others. */
  islands(path: string): readonly string[] {
    return [path, ...this.called(path)].flatMap((to) => strategiesIn(this.knownOf(to)?.fn))
  }

  /** Refuses a page whose HTML goes out in parts: a component waits where visitors see something else meanwhile. */
  private whole(wanted: Wanted): void {
    const { unit, name } = wanted
    const waits = (to: string): boolean => {
      const known = this.knownOf(to)
      return known?.fn.waits === true && present(known.gives).is === 'markup'
    }
    const files = filesOf(wanted)
    const paths = files.map((of) => of.unit.path(of.name))
    const loading = files.flatMap((of, i) =>
      this.serving?.pages.get(of.unit.source.file)?.loading ? [...this.called(paths[i] ?? '')] : [],
    )
    const inside = paths.flatMap((one) =>
      [one, ...this.called(one)].flatMap((to) => regionsIn(this.formOf(to))),
    )
    const drawn = [...loading, ...inside.flatMap((to) => [to, ...this.called(to)])]
    if (drawn.some(waits))
      unit.attempt(name, () => unit.refuse(DUORYN.pageWaits(), unit.known.get(name)?.fn.at ?? 0))
  }

  /** Refuses calls of other servers that JavaScript may have to do once more after something that must be done once. */
  private outside(wanted: Wanted): void {
    const { unit, name, layouts } = wanted
    const path = unit.path(name)
    if (
      this.serving?.asks.perHost &&
      filesOf(wanted).some((of) => this.asks(of.unit.path(of.name)))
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
    return (
      this.shared.size +
      this.cuts.size +
      this.loose.size +
      this.carrying.length +
      this.blanks.learned +
      (this.mayGive?.read.size ?? 0) +
      (this.locals?.learned ?? 0)
    )
  }

  /** Refuses what JavaScript may have to run once more, after it did something: a page that fails, or a cut. */
  once(wanted: Wanted): void {
    const { unit, name, layouts, hook, action, asked = [] } = wanted
    // Who draws the page behind an action gets its error too.
    const told = !action && this.serving?.asks.told
    this.behind(unit, name, asked)
    if (isLast(hook)) this.last(unit, name, told)
    for (const of of isLast(hook) ? [] : filesOf(wanted)) {
      const path = of.unit.path(of.name)
      const all = [path, ...this.called(path)]
      const isLate = all.some((one) => this.tooLate.has(one))
      if (!(layouts || hook || told || isLate) || !this.acts(path)) continue
      const why = hook
        ? DUORYN.hookActs()
        : layouts
          ? DUORYN.pageActs()
          : told
            ? DUORYN.toldAgain()
            : DUORYN.cutAgain()
      const [lost] =
        layouts || hook
          ? []
          : all.flatMap((one) => (this.tooLate.has(one) && this.losses.get(one)) || [])
      of.unit.attempt(of.name, () => {
        if (lost) throw lost
        of.unit.refuse(why, of.unit.known.get(of.name)?.fn.at ?? 0)
      })
    }
  }

  /** Refuses what the `after` hooks of `route()` can't see or do behind their method `name`. */
  private behind(unit: Unit, name: string, asked: readonly Wanted[]): void {
    const path = unit.path(name)
    const hooks = asked.flatMap((one) =>
      one.inner && isLast(one.hook) ? (one.unit.known.get(one.name) ?? []) : [],
    )
    if (!hooks.length) return
    const said = this.says(path)
    // What a method sets on its context comes to the answer after they have run, and stands on it here before.
    const apart = (said.more || said.set.size > 0) && hooks.some(({ fn }) => looksAt(fn))
    // An error of one behind a method that has done its work can't be answered once more.
    const late = this.acts(path) && hooks.some(({ throws }) => throws)
    if (!apart && !late) return
    const why = apart ? DUORYN.afterContext() : DUORYN.afterThrows()
    unit.attempt(name, () => unit.refuse(why, unit.known.get(name)?.fn.at ?? 0))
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
    const packaged = unit.packaged.get(name)
    if (packaged) return { rule: packaged.rule, text: packaged.reason }
    const { line, reason } = unit.stays.get(name) ?? {}
    const where = unit === from && line ? `line ${line}` : this.placed(unit.source, line)
    const shown = name.replace(LIVE, '').replace(HEAD, '').split(OF_CLASS).join('.')
    return DUORYN.staysJavaScript(shown, where, reason)
  }

  private unitOf(source: Source): Unit | undefined {
    return this.units[this.bySource.get(source) ?? -1]
  }

  /** The endpoints and pages all of whose files have a form, and why the others have none. */
  server(sources: readonly Source[], pages: readonly PageSources[]): ServerText {
    const all: Wanted[] = sources.flatMap((source) => {
      const unit = this.unitOf(source)
      return unit
        ? [...endpointsOf(source.scan)].map(([method, { name }]) => ({
            unit,
            method,
            name,
            asked: this.hooksOf(this.serving?.asked.get(source.file)).filter(
              (hook) => !hook.inner || hook.method === method,
            ),
          }))
        : []
    })
    for (const { page, layouts } of pages) {
      const unit = this.unitOf(page)
      const around = layouts.flatMap((layout) => this.unitOf(layout) ?? [])
      const asked = this.hooksOf(this.serving?.asked.get(page.file))
      if (!unit) continue
      all.push({ unit, method: 'GET', name: PAGE_PART_NAME, layouts: around, asked })
      const action = this.serving?.asks.actions && actionOf(page.scan)
      if (!action) continue
      all.push({ unit, method: 'POST', name: action.name, action: true, asked })
      all.push({ unit, method: 'POST', name: PAGE_AFTER_NAME, layouts: around, after: true })
    }
    const errorsOf = (wanted: readonly Wanted[]): PortableError[] => [
      ...new Set(
        wanted.flatMap((one) => [
          ...(one.asked ?? []).flatMap((hook) => hook.unit.stays.get(hook.name) ?? []),
          ...filesOf(one).flatMap((of) => of.unit.stays.get(of.name) ?? []),
        ]),
      ),
    ]
    const hooks = this.hooksOf(this.serving?.hooks)
    const own = all.flatMap(({ asked = [] }) => asked)
    for (const one of [...hooks, ...own, ...all]) {
      this.outside(one)
      this.bodyOnce(one)
    }
    for (const one of all) this.whole(one)
    this.inTurn(hooks)
    for (const one of all) {
      const { unit, asked = [], after } = one
      const before = after ? all.filter((of) => of.action && of.unit === unit) : []
      this.inTurn([...hooks, ...asked, ...before], one)
    }
    let wanted = all
    const actions = new Set(all.flatMap(({ unit, action }) => (action ? [unit] : [])))
    // Each round finds more that has no form, until all of it is known: whoever reads the reasons wants them at once.
    for (let known = -1; ; ) {
      const [first] = wanted
      const text = first && new ModuleText(this, first.unit).server(wanted, hooks)
      for (const one of [...hooks, ...own, ...wanted]) this.once(one)
      // They run before every route.
      const around = errorsOf(hooks)
      if (around.length) return { ...NO_SERVER, around }
      const errors = errorsOf(wanted)
      if (!errors.length && (text || !first))
        return {
          ...(text ?? NO_SERVER),
          stays: errorsOf(all.filter(({ after }) => !after)),
          drawn: errorsOf(all.filter(({ after }) => after)),
          closed: this.closed(all),
        }
      if (errors.length && errors.length === known) {
        // A file goes as a whole: its endpoints may share what it holds.
        const files = new Set(errors.map(({ file }) => file))
        wanted = wanted.filter(
          (one) =>
            !one.asked?.some((hook) => hook.unit.stays.has(hook.name)) &&
            // The page of an action may be drawn elsewhere.
            (actions.has(one.unit)
              ? !filesOf(one).some((of) => of.unit.stays.has(of.name))
              : !filesOf(one).some((of) => files.has(of.unit.source.file))),
        )
        // The page behind an action is one for its two sides.
        const both = ({ unit }: Wanted): boolean =>
          wanted.filter((one) => one.unit === unit && !one.after).length === 2
        wanted = wanted.filter((one) => !one.after || both(one))
        known = -1
      } else known = errors.length
    }
  }

  /**
   * Refuses to read a cookie that was set before on the way of a request, through the hooks and `route`: the program reads
   * what the visitor sent. Between two of the app's hooks it is the one that reads, and otherwise the route.
   */
  private inTurn(hooks: readonly Wanted[], route?: Wanted): void {
    const set = new Set<string>()
    const around = (last: boolean): readonly Wanted[] =>
      hooks.filter(({ hook }) => isLast(hook) === last)
    const own = route ? [...(route.layouts ?? []).map((unit) => ({ ...route, unit })), route] : []
    this.sessionInTurn(around, own, route)
    for (const one of [...around(false), ...own, ...around(true)]) {
      const said = this.says(one.unit.path(one.name))
      const again = [...said.read].find((name) => set.has(name))
      if (again !== undefined) {
        const { unit, name } = route ?? one
        const at = unit.known.get(name)?.fn.at ?? 0
        unit.attempt(name, () => unit.refuse(DUORYN.cookieLater(again), at))
        return
      }
      for (const name of said.set) set.add(name)
    }
  }

  /** The same of the session. The loaders of a page and its layouts run side by side, so none reads what another one changes. */
  private sessionInTurn(
    around: (last: boolean) => readonly Wanted[],
    own: readonly Wanted[],
    route?: Wanted,
  ): void {
    const said = ({ unit, name }: Wanted) => this.says(unit.path(name)).session
    const reads = (one: Wanted): boolean => said(one).read
    const changed = (all: readonly Wanted[]): boolean => all.some((one) => said(one).changed)
    // The page behind an action is given what that has changed, and the hooks after it are not.
    const [first, acted] = [false, true].map((is) =>
      around(false).filter(({ action = false }) => action === is),
    )
    const [before = [], actions = [], after] = [first, acted, around(true)]
    const late =
      before.find((one, i) => reads(one) && changed(before.slice(0, i))) ??
      own.find((one) => reads(one) && changed([...before, ...own.filter((of) => of !== one)])) ??
      after.find((one) => reads(one) && changed([...before, ...own, ...actions]))
    if (!late) return
    const { unit, name } = route ?? late
    const at = unit.known.get(name)?.fn.at ?? 0
    unit.attempt(name, () => unit.refuse(DUORYN.sessionLater(), at))
  }

  private hooksOf(hooks: readonly HookOf[] = []): Wanted[] {
    return hooks.flatMap((hook): Wanted[] => {
      const { in: source, list, method = '' } = hook
      const unit = this.unitOf(source)
      const name = hookName(hook)
      return unit ? [{ unit, method, name, hook: list, inner: method !== '' }] : []
    })
  }

  /** Why hooks keep routes in the JavaScript. */
  private closed(routes: readonly Wanted[]): Map<string, PortableError> {
    return new Map(
      routes.flatMap(({ unit, asked = [] }) => {
        const why = asked.flatMap((hook) => hook.unit.stays.get(hook.name) ?? [])[0]
        return why ? [[unit.source.file, why] as const] : []
      }),
    )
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
      for (const [name, { fn, generic }] of unit.known)
        if (generic && !stays.has(name)) stays.set(name, unit.error(DUORYN.generic(), fn.at))
      return { ...text, stays }
    }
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
export const UNKNOWN: Types = {
  at: () => undefined,
  holds: () => false,
  holdsEach: () => false,
  signature: () => undefined,
  method: () => undefined,
  field: () => false,
  given: () => undefined,
  claimed: () => undefined,
  chosen: () => undefined,
  errors: [],
}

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
      ...sources.map((of) => [of.file, questionsOf(of.text, of.scan, of.changes.offsets)] as const),
      ...typed.map(
        (of) => [of.file, { source: of.text, names: of.changes.offsets, functions: [] }] as const,
      ),
    ]),
  )
  const withTypes = (source: Source): Typed => [source, types.get(source.file) ?? UNKNOWN]
  return writeDuoryn(root, sources.map(withTypes), wanted, looked.map(withTypes), callers)
}
