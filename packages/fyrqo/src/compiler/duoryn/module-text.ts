/** The text of a module or of a server in Duoryn, which is written until all is known that it needs. */
import type { PortableError } from '../targets/errors.ts'
import { missing, NEVER, present, type RecordType, same, type Type } from '../targets/types.ts'
import { NO_MORE, recordsIn } from './carried.ts'
import type { Around, Called, Code, RecordName } from './code.ts'
import { saysSome } from './contexts.ts'
import { draws } from './draws.ts'
import { constantCode, functionCode } from './function-code.ts'
import { Givens } from './given.ts'
import { type HelperName, helperCode, modulesOf } from './helpers.ts'
import { HOOK, isLast, localsCode, OF_METHOD } from './hooks.ts'
import { type Instance, Instances, instanceOf, pathIn, typesFor } from './instances.ts'
import type { App, DuorynModule } from './module.ts'
import { ENDPOINT_NEEDS, named } from './names.ts'
import { isPagePart } from './page-part.ts'
import { isPlain } from './positions.ts'
import { fieldName, recordCode, typeCode } from './record-types.ts'
import { DUORYN } from './rules.ts'
import { FORM, SENT } from './search.ts'
import type {
  AfterHook,
  Endpoint,
  EndpointInput,
  MethodHooks,
  RouteHooks,
  ServerHooks,
  ServerText,
} from './server-text.ts'
import { LANGUAGE } from './speech.ts'
import { Takers } from './take.ts'
import { LIVE, type Unit } from './unit.ts'
import { filesOf, type Wanted } from './wanted.ts'

/** One try at the text of a module. */
export class ModuleText {
  private readonly taken = new Set<string>()
  private readonly functions = new Map<string, Called>()
  /** The constants that something reads, by their path, with their name. */
  private readonly held = new Map<string, string>()
  private readonly written = new Set<string>()
  /** The constants that the build has worked out, by their code. */
  private readonly tables = new Map<string, string>()
  /** The records of functions that say something of the answer, by the type of what they give. */
  private readonly tells = new Map<string, string>()
  private readonly helpers = new Set<HelperName>()
  /** What the program leaves to the JavaScript when a request gets there, by its place. */
  private readonly losses = new Map<string, PortableError>()
  private readonly records: RecordName[] = []
  private readonly code: string[] = []
  private readonly takers: Takers
  private readonly givens = new Givens(this.taken)
  private readonly instances = new Instances()
  /** The records that carry their JSON in this try: more that turn out to are for the next one. */
  private readonly carrying: readonly RecordType[]

  constructor(
    private readonly app: App,
    private readonly unit: Unit,
  ) {
    this.carrying = [...app.carrying]
    this.takers = new Takers(this.around(unit))
  }

  write(): Pick<DuorynModule, 'code' | 'functions'> | undefined {
    const { exports, functions: all } = this.unit.source.scan
    const locals = new Set(exports.values())
    const paths = new Map(
      [...all.keys()]
        .filter((name) => locals.has(name) && !this.unit.stays.has(name))
        // Only a call says what its types are.
        .filter((name) => !this.unit.known.get(name)?.generic)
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
    for (const [key, called] of this.functions) {
      const path = pathIn(key)
      const to = this.app.at(path)
      const known = this.app.knownOf(path)
      if (!to || !known) continue
      // One that it calls turned out to throw since its first caller was written: all of it is written once more.
      if (known.throws && !called.throws) {
        whole = false
        continue
      }
      const around = this.around(to.unit, path, undefined, this.instances.at(key))
      const ok = to.unit.attempt(to.name, () =>
        this.code.push(functionCode(around, known.fn, called, !open.has(path))),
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
    const open = new Set<string>()
    // The hooks first: what they give is known when the code that reads it is written.
    const before: string[] = []
    const after: AfterHook[] = []
    let [handle, handled]: [ServerHooks['handle'], ServerHooks['handled']] = [undefined, undefined]
    for (const one of hooks) {
      const { hook } = one
      const called = this.hook(one, open)
      if (!called) continue
      if (hook === 'after') after.push(hookNamed(called))
      else if (hook === 'handled') handled = hookNamed(called)
      else if (hook === 'handle') handle = called.name
      else before.push(called.name)
    }
    const asks = this.asks(wanted, open)
    const made: [Wanted, Endpoint][] = []
    let whole = true
    for (const route of wanted) {
      const { unit, name } = route
      if (!unit.known.has(name) || unit.stays.has(name)) continue
      const ok = unit.attempt(name, () => made.push([route, this.endpoint(route, open)]))
      whole = ok && whole
    }
    const { learned } = this.app
    whole = this.bodies(open) && whole
    for (const [route] of made)
      whole = route.unit.attempt(route.name, () => this.apart(route, hooks)) && whole
    if (!whole || this.app.learned > learned) return undefined
    const own = this.around(this.unit)
    const modules = modulesOf(this.helpers)
    const locals = this.app.locals ? localsCode(own) : []
    const parts = [
      ...locals,
      ...recordCode(own),
      ...helperCode(this.helpers),
      ...this.takers.code,
      ...this.givens.code,
      ...this.code,
    ]
    return {
      code: `${parts.join('\n\n')}\n`,
      modules,
      given: this.givens.all,
      losses: [...this.losses.values()],
      // What hooks read as given is known now that they are written.
      endpoints: made.map(([route, endpoint]) => {
        const around = asks.get(route)
        if (!around) return endpoint
        const [inner, outer] = [true, false].map((is) =>
          this.needed(route.asked?.filter((hook) => !!hook.inner === is)),
        )
        const { own, ...rest } = around
        return {
          ...endpoint,
          ...(rest.before.length + rest.after.length && {
            hooks: { ...rest, needed: outer ?? [] },
          }),
          ...(own && { own: { ...own, needed: inner ?? [] } }),
        }
      }),
      hooks: {
        locals: this.app.locals !== undefined,
        handle,
        handled,
        before,
        after,
        needed: this.needed(hooks),
      },
    }
  }

  /** The function of a hook, which the main calls. */
  private hook({ unit, name }: Wanted, open: Set<string>): Called | undefined {
    const known = unit.known.get(name)
    if (!known || unit.stays.has(name)) return undefined
    open.add(unit.path(name))
    return this.around(unit).called(unit.path(name), known.fn.at)
  }

  /** What `hooks` read of `ctx.locals` as given. */
  private needed(hooks: readonly Wanted[] = []): string[] {
    const read = this.app.locals?.needed
    const names = hooks.flatMap(({ unit, name }) => [...(read?.get(unit.path(name)) ?? [])])
    return [...new Set(names)].map(fieldName)
  }

  /** What is asked on the way to the routes, those before a route before the code of any: what they give, it may read. */
  private asks(
    routes: readonly Wanted[],
    open: Set<string>,
  ): Map<Wanted, Omit<RouteHooks, 'needed'> & { own: Omit<MethodHooks, 'needed'> | undefined }> {
    const some = routes.filter(({ asked }) => asked?.length)
    const called = (route: Wanted, last: boolean): { to: Called; of: Wanted }[] =>
      (route.asked ?? [])
        .filter(({ hook }) => isLast(hook) === last)
        .flatMap((of) => {
          const to = this.hook(of, open)
          return to ? [{ to, of }] : []
        })
    const first = some.map((route) => called(route, false))
    return new Map(
      some.map((route, i) => {
        const last = called(route, true)
        const [before, after] = [first[i] ?? [], last].map((all) => ({
          outer: all.filter(({ of }) => !of.inner),
          inner: all.filter(({ of }) => of.inner),
        }))
        const own = {
          before: (before?.inner ?? []).map(({ to, of }) => ({
            name: to.name,
            inputs: this.inputs(of, of.unit.source === route.unit.source),
          })),
          after: (after?.inner ?? []).map(({ to }) => hookNamed(to)),
        }
        const around = {
          before: (before?.outer ?? []).map(({ to, of }) => ({
            name: to.name,
            guard: of.hook === 'guard',
          })),
          after: (after?.outer ?? []).map(({ to }) => hookNamed(to)),
        }
        return [
          route,
          { ...around, own: own.before.length + own.after.length ? own : undefined },
        ] as const
      }),
    )
  }

  /** Refuses hooks of a method that give what one further out reads after them: that gets what there was before the method. */
  private apart({ asked = [], unit, name }: Wanted, hooks: readonly Wanted[]): void {
    const { given, read } = this.app.locals ?? {}
    const named = (all: readonly Wanted[], of: typeof given): string[] =>
      all.flatMap((hook) => [...(of?.get(hook.unit.path(hook.name)) ?? [])])
    const gives = named(
      asked.filter(({ inner }) => inner),
      given,
    )
    const outer = [...hooks, ...asked.filter(({ inner }) => !inner)]
    const reads = named(
      outer.filter(({ hook }) => isLast(hook)),
      read,
    )
    const both = gives.find((one) => reads.includes(one))
    if (both) unit.refuse(DUORYN.localLate(both), unit.known.get(name)?.fn.at ?? 0)
  }

  /** What takes the checked input that `of` has. `ordered`: the order of its fields is that of the schema. */
  private inputs({ unit, name }: Wanted, ordered = true): EndpointInput[] {
    const { takers } = this
    const known = unit.known.get(name)
    return (known?.inputs ?? []).map(({ part, at }, i) => {
      const type = known?.params[i] ?? NEVER
      const named = (of: Type): string => typeCode(this.around(unit), of)
      if (part === SENT) return { part, taker: '', type, named }
      // It comes as the JSON of what the action gave, which no schema has checked.
      if (part === FORM) {
        if (missing(type) !== 'undefined') unit.refuse(DUORYN.type('this `form`'), at)
        return { part, taker: takers.picker(present(type), at), type, named }
      }
      const taker = takers.taker(type, at)
      const shown = this.app.exact.has(unit.path(name))
      if (shown && !ordered) unit.refuse(DUORYN.builtin('all of an input, in another file'), at)
      const exact = shown ? takers.exact(type) : undefined
      return { part, taker, exact, type, named }
    })
  }

  /** An endpoint or a page with what takes its checked input. */
  private endpoint(route: Wanted, open: Set<string>): Endpoint {
    const { unit, method, name, layouts, after } = route
    const known = unit.known.get(name)
    const inputs = this.inputs(route)
    const files = filesOf(route)
    const [own = '', ...around] = files.map((of) => {
      const path = of.unit.path(of.name)
      open.add(path)
      return this.around(of.unit).called(path, known?.fn.at ?? 0).name
    })
    const acts = this.app.acts(unit.path(name))
    const forms = this.app.does(unit.path(name), (deed) => deed === 'forms')
    const made = { file: unit.source.file, method, name: own, inputs, acts, forms }
    if (!layouts) return route.action ? { ...made, action: true } : made
    const drawn = files.flatMap((of) => this.app.islands(of.unit.path(of.name)))
    const islands = drawn.length ? (drawn.includes('load') ? 'load' : 'later') : undefined
    return { ...made, layouts: around, islands, ...(after && { after }) }
  }

  /**
   * What a function or a constant of `unit` has around it in this module. `self`: the path of the function. `isLive`: it
   * is for islands. `instance`: that of a function with type parameters. `constant`: the path of the constant.
   */
  private around(
    unit: Unit,
    self?: string,
    isLive = self !== undefined && (self.endsWith(LIVE) || this.app.knownOf(self)?.live === true),
    instance?: Instance,
    constant?: string,
  ): Around {
    const { taken, helpers, records, functions } = this
    const types = typesFor(unit.types, instance)
    return {
      types,
      taken,
      helpers,
      records,
      refuse: (refusal, at) => unit.refuse(refusal, at),
      table: (type, code) => {
        const name = this.tables.get(code) ?? named('t_', 'form', taken)
        if (!this.tables.has(code)) this.code.push(`private const ${name}: ${type} = ${code}`)
        this.tables.set(code, name)
        return name
      },
      says: (path) => this.app.says(path),
      leads: (path) => this.app.leads(path),
      recurses: (path) =>
        this.app.recurses(path) || (self !== undefined && this.app.recurses(self)),
      loses: (error) => {
        this.losses.set(`${error.file}:${error.start}`, error)
        if (self !== undefined) this.app.losses.set(self, error)
      },
      cuts: () => {
        if (self !== undefined) this.app.cut(self)
      },
      tooLate: () => {
        if (self !== undefined) this.app.tooLate.add(self)
      },
      exact: () => {
        const inputs = self === undefined ? undefined : this.app.knownOf(self)?.inputs
        // It is written once more when one is found to need it.
        if (self === undefined || !inputs?.length || functions.get(self)?.exact) return false
        this.app.exact.add(self)
        return true
      },
      loosens: () => {
        // JavaScript would get what the function gives as it is.
        const path = self ?? constant
        if (path === undefined || this.app.callers !== 'duoryn') return false
        this.app.loose.add(path)
        return true
      },
      blanks: this.app.blanks,
      blank: (blank) => {
        if (self !== undefined) this.app.blanks.notes(self, blank)
      },
      carried: (type) => this.carrying.some((one) => same(one, type)),
      carries: (all) => {
        if (this.app.callers !== 'duoryn') return false
        const { carrying } = this.app
        for (const type of all) if (!carrying.some((one) => same(one, type))) carrying.push(type)
        return true
      },
      live: isLive,
      islands: this.app.hasIslands,
      images: this.app.hasImages,
      page: self !== undefined && isPagePart(self),
      handle: self?.endsWith(HOOK.handle) === true,
      guard: self?.endsWith(HOOK.guard) === true,
      ofMethod: self?.endsWith(OF_METHOD) === true,
      local: (does, name) => {
        if (self !== undefined) this.app.locals?.notes(does, self, name)
      },
      compared: this.app.serving?.asks.compared,
      audits: this.app.serving?.asks.audits === true,
      locals: this.app.locals,
      session: this.app.serving?.session,
      speech: this.app.serving?.asks.speech,
      draws: (value) => draws(value, (path) => this.app.knownOf(path)?.fn),
      urlOf: (file) => this.app.serving?.urls(file),
      halves: self !== undefined && (this.app.cuts.has(self) || this.app.asks(self)),
      outside: this.app.serving && {
        actsIn: (form) => this.app.actsIn(form),
        changesIn: (form) => this.app.changesIn(form),
        waitsIn: (form) => this.app.waitsIn(form),
        late: (at) => this.app.late.get(unit)?.has(at) ?? false,
        bound: (to) => this.app.serving?.natives?.calls.get(to),
        reader: (type, at) => this.takers.reader(type, at),
        picker: (type, at) => this.takers.picker(type, at),
      },
      shares: () => {
        const at = self === undefined ? undefined : this.app.knownOf(self)?.fn.at
        if (self !== undefined && at !== undefined) this.app.shared.set(self, at)
      },
      called: (path, at) => this.calledAt(unit, path, at, types.given(at) ?? [], instance),
      given: (path, fields, at) => {
        const to = this.app.given(path, fields, fields.length ? types.at(at) : undefined)
        if (!to) return undefined
        const { type } = to
        const code = {
          type: (of: Type) => typeCode(this.around(to.unit), of),
          picker: (of: Type) => this.takers.picker(of, at),
        }
        const name = this.givens.name(
          to.unit,
          { name: to.name, fields },
          type,
          code,
          ENDPOINT_NEEDS,
        )
        return { code: name, type, made: !this.isCarrying(type) }
      },
      constant: (path, at) => this.constantOf(unit, path, at, isLive),
    }
  }

  /** The function at `path` as a call in `unit` has it. `given`: the types that the call gives a generic one. */
  private calledAt(
    unit: Unit,
    path: string,
    at: number,
    given: readonly Type[],
    instance: Instance | undefined,
  ): Called {
    const duo = this.app.duo.get(path)
    if (duo) {
      const around = this.around(unit)
      const records = {
        named: (type: Type) => typeCode(around, type),
        more: (type: RecordType) => (around.carried(type) ? [NO_MORE] : []),
      }
      for (const code of duo.code?.(records) ?? [])
        if (!this.written.has(code)) {
          this.written.add(code)
          this.code.push(code)
        }
      const { name, params, gives } = duo
      return { name, params, gives, throws: true, own: true, once: duo.effects === true }
    }
    const [to, known] = [this.app.at(path), this.app.knownOf(path)]
    if (!to || !known) return unit.refuse(this.app.stays(unit, path), at)
    const { generic, throws } = known
    const key = generic ? this.instances.key(path, generic, given, instance) : path
    if (key === undefined) return unit.refuse(DUORYN.generic(), at)
    let called = this.functions.get(key)
    if (!called) {
      const one = this.instances.at(key)
      const { params, gives } = one ? instanceOf(known, one) : known
      const own = !this.app.shared.has(path)
      const endpoint = known.inputs !== undefined
      const { context } = known
      const acts = endpoint || context || this.app.acts(path) || this.app.does(path)
      const tells = context && saysSome(this.app.says(path)) ? this.told(to.unit, gives) : undefined
      const name = named('f_', to.name, this.taken)
      const exact = this.app.exact.has(path)
      const loose = this.app.loosens(path) || this.app.asks(path)
      const speaks = !endpoint && this.app.speaks(path)
      const blank = this.app.blanks.of(path)
      const is = { name, params, gives, throws, own, endpoint, acts, exact, loose, speaks, blank }
      const [once, halves] = [this.app.acts(path), this.app.cuts.has(path)]
      called = { ...is, context, tells, once, halves }
      this.functions.set(key, called)
    }
    return called
  }

  /** Whether a value of this type may have more in the JSON that it carries than in its fields. */
  private isCarrying(type: Type): boolean {
    return recordsIn(type).some((of) => this.carrying.some((one) => same(one, of)))
  }

  /** The record of a value that a function gives with what it says of the answer. */
  private told(unit: Unit, gives: Type): string {
    const type = typeCode(this.around(unit), gives)
    const name = this.tells.get(type) ?? `Told${this.tells.size}`
    if (!this.tells.has(type)) this.code.push(`record ${name} { value: ${type}, given: Given }`)
    this.tells.set(type, name)
    return name
  }

  /** The constant at `path` as code of `unit` reads it. `isLive`: that code is for islands. */
  private constantOf(unit: Unit, path: string, at: number, isLive: boolean): Code {
    const to = this.app.at(path)
    const drawn = isLive ? to?.unit.drawing.get(to.name) : undefined
    const known = drawn ?? to?.unit.values.get(to.name)
    if (!to || !known || to.unit.stays.has(to.name))
      return unit.refuse(this.app.stays(unit, path), at)
    const own = drawn ? path + LIVE : path
    const name = this.held.get(own) ?? named('c_', to.name, this.taken)
    this.held.set(own, name)
    const { value } = known
    const plain = value.op === 'text' && isPlain(value.value)
    const code = this.app.speaks(path) ? `${name}[${LANGUAGE}]` : name
    const made = !this.app.loosens(path) && !this.isCarrying(known.type)
    return { code, type: known.type, made, plain, blank: this.app.blanks.of(own) }
  }

  /** Writes the constants that were read since the last time. */
  private constants(): boolean {
    let whole = true
    for (const [own, name] of this.held) {
      const path = own.replace(LIVE, '')
      const to = this.app.at(path)
      const known = to?.unit[own === path ? 'values' : 'drawing'].get(to.name)
      const at = to?.unit.source.scan.constants.get(to.name)?.at
      if (!to || !known || at === undefined || this.written.has(name)) continue
      this.written.add(name)
      const ok = to.unit.attempt(to.name, () => {
        // It is worked out when something reads it first, and in JavaScript when the server starts.
        if (this.app.does(path, (deed) => deed !== 'env' && deed !== 'speaks'))
          to.unit.refuse(DUORYN.constantLooks(to.name), at)
        const needs = this.app.does(path)
        const { value, type } = known
        const speaks = this.app.speaks(path)
        if (speaks && this.app.settles(value)) to.unit.refuse(DUORYN.constantSpeaks(to.name), at)
        this.code.push(
          constantCode(this.around(to.unit, undefined, own !== path, undefined, path), name, {
            value,
            type,
            at,
            needs,
            path: own,
            speaks: speaks ? (this.app.serving?.asks.speech?.languages.length ?? 0) : 0,
          }),
        )
      })
      whole &&= ok
    }
    return whole
  }
}

/** What the main knows of a hook. */
const hookNamed = ({ name, throws }: AfterHook): AfterHook => ({ name, throws })
