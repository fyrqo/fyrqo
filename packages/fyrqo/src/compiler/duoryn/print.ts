/** Writes the form between TypeScript and a target (`targets/form.ts`) as Duoryn, which has a type for every value. */

import { PortableError } from '../targets/errors.ts'
import type { Fn, Step, Value } from '../targets/form.ts'
import type { Refusal } from '../targets/rule.ts'
import {
  FLAG,
  type FunctionType,
  holdsFunction,
  maybe,
  missing,
  mix,
  NEVER,
  nothing,
  present,
  type RecordType,
  same,
  type Type,
  typeText,
  unknownIn,
} from '../targets/types.ts'
import { addressValue } from './addresses.ts'
import { leaving } from './after.ts'
import { blankAs, hasBlanks } from './blank.ts'
import { handedOver, recordsIn } from './carried.ts'
import { type Around, type Called, type Code, type Loop, NOTHING, unread } from './code.ts'
import { HALF } from './errors.ts'
import {
  functionOnce,
  givesNothing,
  type Mixed,
  nothingMixed,
  OWN_TAKES,
  paramTypes,
} from './function-code.ts'
import type { HelperName } from './helpers.ts'
import { goesOn } from './hooks.ts'
import { item } from './items.ts'
import { asMarkup } from './markup.ts'
import { asMixed, onlyKind } from './mixed.ts'
import { named, text } from './names.ts'
import { made, own } from './origin.ts'
import { countedOnce } from './positions.ts'
import { pairsOf } from './queries.ts'
import {
  fieldName,
  fieldsOf,
  hasNames,
  hasNeeded,
  sameNames,
  typeCode,
  widens,
} from './record-types.ts'
import { acted } from './request.ts'
import { DUORYN } from './rules.ts'
import { LANGUAGE } from './speech.ts'
import { asTable } from './tables.ts'
import { condition, type Of, written } from './values.ts'
import { changedInside, notCounting, wholeNumber } from './whole.ts'

/** The types of the variables with the request. What a hook does with an answer has none here, as it may change it. */
const REQUEST_TYPES: Readonly<Record<string, string>> = {
  _ctx: 'Asked',
  _locals: 'Locals',
  [LANGUAGE]: 'Int',
}

/** Writes one function, or the value of one constant. */
export class Printer {
  /** The variables in scope, by their name in the form, and the helper variables. */
  private names = new Map<string, Code>()
  private readonly taken: Set<string>
  /** The functions that were made of those in it, as code of the module. */
  readonly lifted: string[]
  /** What a function that is a value reads of the one around it: the name there, and its own for it. */
  readonly takes = new Map<
    string,
    { readonly from: string; readonly own: string; readonly type: Type }
  >()
  private readonly unused = new Map<string, { readonly type: Type; readonly at: number }>()
  /** The local functions without a form that only code for the browser may use, and why they have none. */
  private readonly asides = new Map<string, PortableError>()
  /** Why this function has no form: one that it uses has none. */
  needsAside: PortableError | undefined
  /** The function's own name in the form and in the program, when it is one in another function. */
  self: { readonly name: string; readonly of: string } | undefined
  /** The helper variables of the form that something has read. */
  readonly read = new Set<string>()
  /** The optional chains around what is written, each with the values that its `?.` tested. */
  readonly chains: { label: string; found: { from: Code; name: string }[] }[] = []
  /** The variables that a callback changes, by their name in the form. */
  private readonly changed: ReadonlySet<string>
  /** The same by their name in Duoryn: TypeScript goes on believing what the code tested before the callback ran. */
  private readonly unsure = new Set<string>()
  /** The variables that hold more than whole numbers which count. */
  private readonly uneven: ReadonlySet<string>
  /** The variables whose units are counted where they get their value. */
  private readonly counted: ReadonlySet<string>
  /** It does something that must be done once, somewhere. */
  private readonly changes: boolean
  /** What is written so far may have done that. */
  done: boolean
  /** The choices with nothing behind them, as each side leaves the function or the request (`ends`). */
  readonly over = new Set<Step>()
  /** How many errors in what is written so far leave it with a `return` or a `break`. */
  leaves = 0
  /** How many of its parts can throw, however they do it. */
  risks = 0
  /** The variable that says whether a cookie was found, in an endpoint that asks for one. */
  sent: string | undefined
  /** The record that the function gives, with that for its caller (`Told`). */
  tells: string | undefined
  /** The JSON that is written now is read by our own server, which gets each number as it is. */
  keeps = false
  /** Whether what may change in the HTML has marks for the browser. */
  marks: boolean
  /** What the `<select>` around what is written has selected: a list of texts, or an `Option` of one. */
  selection: { readonly code: string; readonly sure: boolean } | undefined
  /** The variables with the request, which a function in this one has to be given. */
  request: readonly string[] = []
  /** Only the JSON of what is written counts. */
  private showing = false
  /** How often an object got fewer fields, or another order of them. */
  private loose = 0
  /** The loops around what is written, innermost last. */
  readonly loops: Loop[] = []
  /** Where the code that is being written is, for what has no place of its own. */
  here: number

  constructor(
    readonly around: Around,
    /** What the function gives, or `undefined` for a constant. */
    readonly gives: Type | undefined,
    readonly throws: boolean,
    at: number,
    form: unknown,
    /** The variables that get a value from outside somewhere, which may be behind the place that is written. */
    readonly mixed: Mixed = nothingMixed(),
    /** That of the function around one that is a value. */
    private readonly outer?: Printer,
  ) {
    this.taken = new Set(outer?.taken)
    this.lifted = outer?.lifted ?? []
    this.here = at
    this.marks = around.live
    this.changed = changedInside(form)
    this.uneven = notCounting(form)
    this.counted = countedOnce(form)
    this.changes = outer?.changes === true || around.outside?.changesIn(form) === true
    // Nobody knows when a function in another one is called.
    this.done = outer?.changes === true
  }

  /** What `code` of a function in this one reads of the request, by the names that it has here. */
  ofRequest(code: string): { from: string; own: string; type: string }[] {
    return this.request.flatMap((own) => {
      if (!new RegExp(`\\b${own}\\b`).test(code)) return []
      const type = REQUEST_TYPES[own] ?? this.refuse(DUORYN.functionActs())
      return [{ from: own, own, type }]
    })
  }

  /** The code changes the session, itself or by a function that it gives the context to. */
  session = false
  /** The variable with what the code adds to the answer. A function that is a value would change a copy of it. */
  answers(): string {
    return this.sent ?? this.refuse(DUORYN.functionActs())
  }

  refuse(refusal: Refusal, at = this.here): never {
    return this.around.refuse(refusal, at)
  }

  /**
   * What is written shows all fields of an object that came from outside. Of the checked input of an endpoint, the program
   * can make sure that it has those of its type and no others, before the endpoint begins.
   */
  needsExact(): void {
    if (!this.around.exact?.()) this.refuse(DUORYN.outsideFields())
  }

  /** What is written shows all of the JSON of a `type` that may have come from outside: its records carry that. */
  showsAll(type: Type): void {
    const open = [...recordsIn(type)].filter((one) => !this.around.carried(one))
    if (open.length && !this.around.carries(open)) this.refuse(DUORYN.outsideFields())
  }

  /** Whether an object may have fewer fields than in JavaScript, or in another order: what holds it is not `made`. */
  loosens(): boolean {
    const may = this.around.loosens()
    if (may) this.loose++
    return may
  }

  /** `from` as a value of the type `to`. */
  fitted(from: Code, to: Type): Code {
    const before = this.loose
    const code = this.fit(from, to)
    const blank = blankAs(to, from)
    return { ...from, code, type: to, made: made(from) && this.loose === before, blank }
  }

  /** The call of a helper in Duoryn. */
  js(name: HelperName, ...args: string[]): string {
    this.around.helpers.add(name)
    return `${name}(${args.join(', ')})`
  }

  /** Runs `write`, whose variables end with it. */
  scoped<T>(write: () => T): T {
    const before = this.names
    this.names = new Map(before)
    try {
      return write()
    } finally {
      this.names = before
    }
  }

  /** Has `write` run later with the variables that there are now. No name in Duoryn is there twice in a function. */
  later<T>(write: () => T): () => T {
    const here = this.names
    return () => {
      const before = this.names
      this.names = new Map(here)
      try {
        return write()
      } finally {
        this.names = before
      }
    }
  }

  /** A name in Duoryn that nothing else in the function has. */
  fresh(name: string): string {
    // The names of the form begin with a mark of their own.
    return named('_', name.replace(/^v_/, ''), this.taken)
  }

  hold(name: string, code: Code): void {
    this.names.set(name, code)
  }

  /** `let menu: HTMLElement`: a variable that only code for the browser may use, as Duoryn has no type for it. */
  unusable(name: string, type: Type, at: number): void {
    this.unused.set(name, { type, at })
  }

  /**
   * `const save = () => location.reload()`: a function without a form, which is fine as long as only code for the
   * browser calls it.
   */
  aside(name: string, error: PortableError): void {
    this.asides.set(name, error)
  }

  held(name: string): Code {
    const why = this.asides.get(name)
    const code = this.there(name)
    if (why && !givesNothing(code.type)) throw why
    return code
  }

  /** Notes that the function `name` is called here, and not only given to code that may be the browser's. */
  calls(name: string): void {
    const why = this.asides.get(name)
    if (why) throw why
    this.needsAside ??= this.asideOf(name)
  }

  private there(name: string): Code {
    const apart = this.unused.get(name)
    if (apart) this.typed(apart.type, apart.at)
    this.read.add(name)
    return this.names.get(name) ?? this.taking(name) ?? this.refuse(DUORYN.unfinished())
  }

  /** A variable of the function around this one, as a parameter more of this one. */
  private taking(name: string): Code | undefined {
    if (!this.outer) return undefined
    const { code: from, type, made = false } = this.outer.there(name)
    // Whoever calls this function gets there, if anyone on the server does.
    if (!givesNothing(type)) this.needsAside ??= this.outer.asideOf(name)
    if (type.is === 'nothing' || (type.is === 'function' && type.closed))
      return { code: from, type }
    const own = this.fresh(name)
    this.takes.set(name, { from, own, type })
    const code: Code = { code: own, type, made }
    this.hold(name, code)
    return code
  }

  /** Why the function `name` of this one or one around it has no form. */
  private asideOf(name: string): PortableError | undefined {
    return this.asides.get(name) ?? (this.names.has(name) ? undefined : this.outer?.asideOf(name))
  }

  /** The function `fn` in this one as one of the module, and what stands for it here. `aside`: see there. */
  lift(
    fn: Fn,
    type: FunctionType,
    own?: string,
  ): { code: string; aside?: PortableError | undefined } {
    const { params, gives } = type
    const name = named('l_', 'made', this.around.taken)
    const names = params.map((_, i) => this.fresh(`a${i}`))
    const called: Called = {
      name,
      params: paramTypes(
        fn,
        fn.params.map((_, i) => params[i] ?? nothing('undefined')),
      ),
      gives,
      throws: true,
      own: false,
      acts: true,
    }
    const { code, takes, aside } = functionOnce(
      this.around,
      fn,
      called,
      true,
      this.mixed,
      this,
      own === undefined ? undefined : { name: own, type },
    )
    this.lifted.push(code)
    const given = this.handed(names, params, called.params)
    const list = names.length === 1 ? names.join('') : `(${names.join(', ')})`
    return { code: `${list} => ${name}(${[...takes, ...given].join(', ')})`, aside }
  }

  /** What a function that takes `to` gets when it is given the variables `names`. */
  private handed(names: readonly string[], params: readonly Type[], to: readonly Type[]): string[] {
    return to.map((wanted, i) => {
      const [code, type] = [names[i], params[i]]
      return code && type ? this.fit({ code, type }, wanted) : NOTHING
    })
  }

  /** Lets the code of this function call it: with what it reads of the one around it, which is known at its end. */
  itself(name: string, type: FunctionType, called: Called): void {
    this.self = { name, of: called.name }
    const names = type.params.map((_, i) => this.fresh(`s${i}`))
    const list = names.length === 1 ? names.join('') : `(${names.join(', ')})`
    const given = [OWN_TAKES, ...this.handed(names, type.params, called.params)]
    this.hold(name, { code: `${list} => ${called.name}(${given.join(', ')})`, type })
  }

  /** The call of this function in itself. */
  again(given: readonly string[]): string {
    return `${this.self?.of}(${[OWN_TAKES, ...given].join(', ')})`
  }

  /** `let name = value`. Nothing else tells Duoryn the type of a function. */
  bound(name: string, { code, type }: Code): string {
    return `let ${name}${holdsFunction(type) ? `: ${this.typed(type)}` : ''} = ${code}`
  }

  /** The variable `name` of the form gets one in Duoryn. */
  declare(name: string, type: Type, value?: Code): string {
    const code = this.fresh(name)
    if (value) this.sets(name, value)
    this.hold(name, this.variable(name, code, type))
    if (this.changed.has(name)) this.unsure.add(code)
    return code
  }

  /** The variable `name` of the form gets an `Int` in Duoryn, or `undefined` when it needs a `Float`. */
  counter(name: string, type: Type, { whole }: Code): string | undefined {
    if (!whole || type.is !== 'number' || this.uneven.has(name) || this.changed.has(name))
      return undefined
    const code = this.fresh(name)
    this.hold(name, wholeNumber(code))
    return `${code} = ${whole}`
  }

  /** The units of the text in the variable `name` of the form, where a loop asks for them. */
  units(name: string): string[] {
    const held = this.names.get(name)
    if (!held || held.type.is !== 'text' || held.units || !this.counted.has(name)) return []
    const units = this.fresh(`${name}_units`)
    this.hold(name, { ...held, units })
    return [`let ${units} = ${this.js(held.plain ? 'js_plain' : 'js_units', held.code)}`]
  }

  /** What the variable `name` of the form holds, whichever of its values that is. */
  variable(name: string, code: string, type: Type): Code {
    const { made, own, blanks } = this.mixed
    return { code, type, made: !made.has(name), own: !own.has(name), blank: blanks.of(name) }
  }

  /** Notes that the variable `name` of the form holds `code` from here on. */
  sets(to: string, code: Code): void {
    // By another name for a part of it, too.
    const name = this.names.get(to)?.root ?? to
    if (!made(code)) this.mixed.made.add(name)
    if (!own(code)) this.mixed.own.add(name)
    if (hasBlanks(code.type)) this.mixed.blanks.notes(name, code.blank)
  }

  /** The Duoryn of a type, once it is sure that there is one. */
  typed(type: Type, at = this.here): string {
    const what = unknownIn(type)
    if (what) this.refuse(DUORYN.type(what), at)
    return typeCode(this.around, type)
  }

  none(type: Type): string {
    if (type.is === 'markup') return '""'
    if (type.is === 'nothing') return NOTHING
    const of = type.is === 'maybe' ? type.of : type
    const none = `None<${this.typed(of)}>()`
    // Duoryn 0.18 takes that of a function for the value of a block in brackets alone.
    return of.is === 'function' ? `(${none})` : none
  }

  empty(of: Type): string {
    return `emptyList<${this.typed(of)}>()`
  }

  /** Statements and a value, where Duoryn has an expression. */
  block(before: readonly string[], value: string): string {
    return before.length === 0
      ? value
      : `(match 0 { else { ${before.map((b) => `${b}; `).join('')}${value} } })`
  }

  /** `value` after `code`, whose own value nobody takes: it may still throw. */
  after(code: string, value: string): string {
    return this.block(unread(code), value)
  }

  /** What `value` means. `want`: what it should be, for what does not say it itself, such as `[]`. */
  value(value: Value, want?: Type): Code {
    if ('at' in value) this.here = value.at
    const { showing } = this
    this.showing = showing && /^(record|list|choice|bound|together)$/.test(value.op)
    if (value.op === 'each') this.repeats(value)
    try {
      const before = this.loose
      const found = written(this, value, want)
      const code = this.loose === before ? found : { ...found, made: false }
      // A number or a text that was made of such an object is none.
      if (made(code)) this.loose = before
      // JSON without a type is no value that Duoryn could look at: not even whether it is `null`.
      return code.type.is === 'json' && !showing ? this.refuse(DUORYN.jsonType()) : code
    } finally {
      this.showing = showing
    }
  }

  /** Whether the object or list that is being written is only for its JSON. */
  get writesJson(): boolean {
    return this.showing
  }

  /** What `value` means where nothing but its JSON counts. */
  shown(value: Value): Code {
    return this.shows(true, () => this.value(value))
  }

  /** `write`, in which only the JSON of an object or a list counts, or all of it. */
  shows<T>(showing: boolean, write: () => T): T {
    const before = this.showing
    this.showing = showing
    try {
      return write()
    } finally {
      this.showing = before
    }
  }

  /** `text[index]` that is compared with what is no half of a character. */
  compared(value: Of<'item'>): Code {
    this.here = value.at
    return item(this, value, true)
  }

  /** The value as one of the type `want`. */
  as(value: Value, want: Type): string {
    const code = this.value(value, want)
    return this.fit(code, want)
  }

  /** Whether the value counts as true. */
  test(value: Value): string {
    return condition(this, value)
  }

  /**
   * `from` as one of the type `to`, where Duoryn has another value for it or another name of its type. `parts`: an object
   * may have more fields than `to`, which is for a parameter: nobody takes one for all that there is.
   */
  fit(from: Code, to: Type, parts = false): string {
    const { code, type } = from
    // Whoever gets it has only the value.
    if (from.live && to.is === 'search') return pairsOf(this, from)
    if (from.live && to.is === 'address') return addressValue(this, from)
    if (same(type, to)) return code
    if (type.is === 'never') return this.after(code, this.never(to))
    if (to.is === 'markup') return asMarkup(this, from)
    if (to.is === 'maybe') return this.fitMaybe(from, to, to.of, parts)
    if (type.is === 'nothing' && to.is === 'nothing' && to.empty === 'either') return code
    if (to.is === 'mixed' && !missing(type)) return asMixed(this, from, to)
    if (missing(type)) this.refuse(DUORYN.mayBeMissing(typeText(type)))
    if (type.is === 'list' && to.is === 'list') {
      if (type.of.is === 'never') return this.after(code, this.empty(to.of))
      const item = this.fresh('item')
      return `${code}.map(${item} => ${this.fit({ ...from, code: item, type: type.of }, to.of, parts)})`
    }
    if (type.is === 'record' && to.is === 'record') {
      if (widens(type, to)) return this.reordered(from, type, to, parts)
      // Nobody sees the order of one from outside: it has no JSON.
      if (parts && hasNames(type, to)) return this.reordered(from, type, to, parts)
      const carries = this.around.carried(to)
      if (!made(from) && sameNames(type, to)) {
        // Whoever gets it from this function would take it for one that was made there.
        if (!carries) this.loosens()
        return this.reordered(from, type, to, parts)
      }
      if (hasNeeded(type, to) && (carries || this.loosens()))
        return this.reordered(from, type, to, true)
      this.refuse(
        sameNames(type, to)
          ? DUORYN.fieldOrder(fieldsOf(to))
          : DUORYN.otherType(fieldsOf(type), fieldsOf(to)),
      )
    }
    if (to.is === 'table' && (type.is === 'table' || type.is === 'record'))
      return asTable(this, from, to)
    if (type.is === 'instance') this.refuse(DUORYN.instance())
    if (type.is === 'unclear') this.refuse(DUORYN.type(type.what))
    // Of what is no object, only a signal is one with a `value` to TypeScript.
    const [held, more] = to.is === 'record' ? [...to.fields] : []
    if (held?.[0] === 'value' && !more && !/^(record|keyed|function)$/.test(type.is)) {
      this.around.blanks.put(to, 'value', held[1], from)
      return `${this.typed(to)} { ${fieldName('value')}: ${this.fit(from, held[1])} }`
    }
    return this.refuse(DUORYN.mixedValue(typeText(type), typeText(to)))
  }

  /** A record with the fields of `to` in their order. */
  private reordered(from: Code, type: RecordType, to: RecordType, parts: boolean): string {
    const all = this.fresh('all')
    const fields = [...to.fields].map(([name, wants]) => {
      const has = type.fields.get(name)
      const known = from.known?.fields.get(name)
      // Of several objects, this is one without the field.
      const isAway = known?.is === 'nothing' && wants.is === 'nothing'
      if (!has || isAway) return `${fieldName(name)}: ${this.none(wants)}`
      const blank = this.around.blanks.in(type, name)
      const code = { ...from, code: `${all}.${fieldName(name)}`, type: has, blank }
      this.around.blanks.put(to, name, wants, code)
      const isThere = known && !missing(known) && !missing(wants) && has.is === 'maybe'
      const one = isThere ? { ...code, code: this.sure(code), type: present(has) } : code
      return `${fieldName(name)}: ${this.fit({ ...one, known: known?.is === 'record' ? known : undefined }, wants, parts)}`
    })
    // What it carries is lost, as fields are that `to` does not have.
    if (this.around.carried(type) && !this.around.carried(to)) this.loosens()
    fields.push(...handedOver(this, { ...from, code: all }, type, to))
    return this.block([`let ${all} = ${from.code}`], `${this.typed(to)} { ${fields.join(', ')} }`)
  }

  private fitMaybe(from: Code, to: Type, of: Type, parts: boolean): string {
    const { code, type } = from
    const [has, wants] = [missing(type), missing(to)]
    const isLost = has && has !== wants && wants !== 'either'
    if (isLost || (type.is === 'nothing' && has === 'either')) this.refuse(DUORYN.whichMissing())
    // The `null` of what may be both.
    if (has === 'null' && wants === 'either') return `Some(${this.fit(from, of, parts)})`
    if (type.is === 'nothing') return this.after(code, this.none(to))
    if (type.is !== 'maybe') return `Some(${this.fit(from, of, parts)})`
    if (same(type.of, of)) return code
    return this.which(from, (value) => `Some(${this.fit(value, of, parts)})`, this.none(to))
  }

  /** `some` of the value in a `maybe`, or `none`, whichever of the two is missing. */
  match(from: Code, some: (value: Code) => string, none: string): string {
    return this.which(this.maybe(from), some, none)
  }

  /** `none` where the value is what `type.empty` says. One that may be the other of the two as well is still a value. */
  which(from: Code, some: (value: Code) => string, none: string): string {
    const name = this.fresh('some')
    const type = from.type.is === 'maybe' ? from.type.of : NEVER
    return `(match ${from.code} { Some(${name}) { ${some({ ...from, code: name, type })} } None { ${none} } })`
  }

  /** `from` as an `Option` of the value, for code that treats `null` and `undefined` alike. */
  maybe(from: Code): Code {
    if (from.type.is !== 'maybe' || from.type.of.is !== 'maybe') return from
    const type = maybe(present(from.type), 'undefined')
    return { ...from, code: this.js('js_either', from.code), type }
  }

  /** The value of one that is there. */
  sure(from: Code): string {
    return from.type.is === 'maybe' ? this.js('js_sure', this.maybe(from).code) : from.code
  }

  /** `found`, an `Option` of a value of the type `of`: what is not found is `undefined`. */
  found(found: string, of: Type): Code {
    // Nothing is drawn for a missing element, and none says that it is one (`whether`).
    if (of.is === 'markup') return { code: `${found}.getOr("")`, type: of }
    const type = maybe(of, 'undefined')
    this.typed(type)
    // `undefined` for one that is there, and for one that is not.
    const isTwice = of.is === 'maybe' && of.empty === 'undefined'
    return { code: isTwice ? this.js('js_either', found) : found, type }
  }

  /** The type that has both, for a value that is one or the other. */
  both(a: Type, b: Type): Type {
    return mix(a, b) ?? this.refuse(DUORYN.mixedValue(typeText(a), typeText(b)))
  }

  never(type: Type): string {
    // As in `js_sure`.
    if (type.is === 'function')
      return this.block([`let _none = emptyList<${this.typed(type)}>()`], '_none[0]')
    this.around.helpers.add('js_never')
    return `js_never<${this.typed(type)}>()`
  }

  /**
   * What a name or a field holds here, as TypeScript knows what the code has tested before. `changes`: what holds it may
   * get another value in a callback, which TypeScript does not see.
   */
  narrowed(from: Code, at: number, changes: boolean): Code {
    const { code, type } = from
    if (changes && this.unsure.has(code)) return from
    const here = this.around.types.at(at)
    if (!here || /^(never|unclear)$/.test(here.is)) return from
    if (type.is === 'record' && here.is === 'record') return { ...from, known: here }
    if (type.is !== 'maybe') return onlyKind(this, from, here)
    const empty = missing(here)
    if (!empty) return onlyKind(this, { ...from, code: this.sure(from), type: present(type) }, here)
    if (changes || empty === 'either') return from
    if (type.of.is !== 'maybe') return { ...from, type: { ...type, empty } }
    return empty === 'null'
      ? { ...from, code: this.js('js_sure', code), type: type.of }
      : this.maybe(from)
  }

  /** A `return` of the function. `isThrown`: an answer that it throws, such as a redirect. */
  returned(value: Value | undefined, isThrown = false): string {
    const gives = this.gives ?? this.refuse(DUORYN.unfinished())
    if (gives.is === 'passed') return goesOn(this, value, isThrown).join('\n')
    if (gives.is === 'leaving') return leaving(this, value).join('\n')
    if (gives.is === 'acted') return acted(this, value).join('\n')
    const isNothing = gives.is === 'nothing' || gives.is === 'never'
    const code = value ? this.value(value, gives) : { code: NOTHING, type: nothing('undefined') }
    if (!own(code)) this.around.shares()
    if (hasBlanks(gives)) this.around.blank(blankAs(gives, code))
    const fits = isNothing ? this.nothing(code) : this.fit(code, gives)
    const given =
      this.sent && gives.is === 'answer' && !this.tells
        ? `madeFor(${fits}, ${this.sent})`
        : this.told(fits)
    return `return ${this.throws ? `Ok(${given})` : given}`
  }

  /** What the function gives, with what it says of the answer when it tells its caller. */
  told(value: string): string {
    return this.tells ? `${this.tells} { value: ${value}, given: ${this.answers()} }` : value
  }

  private nothing({ code, type }: Code): string {
    if (type.is !== 'nothing' && type.is !== 'never')
      this.refuse(DUORYN.mixedValue(typeText(type), 'nothing'))
    return code
  }

  /** The error `text` leaves the function, or the `try` around it. */
  thrown(text: string): string[] {
    this.risks++
    this.leaves++
    const at = this.loops.map(({ tried }) => tried !== undefined).lastIndexOf(true)
    const tried = this.loops[at]?.tried
    if (tried) {
      tried.thrown = true
      for (const loop of this.loops.slice(at + 1)) loop.passes = tried
      return [`${tried.error} = Some(${text})`, 'break']
    }
    if (!this.throws) this.refuse(DUORYN.thrownConstant())
    return [`return Err(${this.sent ? `thrownFor(${text}, ${this.sent})` : text})`]
  }

  /** Whether an error here goes to a `catch`. */
  get tries(): boolean {
    return this.loops.some(({ tried }) => tried)
  }

  /** What `code` gives, a call that may give an error in its place. */
  risky(code: string): string {
    if (!this.tries && !this.sent) {
      if (!this.throws) this.refuse(DUORYN.thrownConstant())
      this.risks++
      return `(${code}?)`
    }
    const [value, reason] = [this.fresh('value'), this.fresh('reason')]
    const other = this.thrown(reason).join('; ')
    return `(match ${code} { Ok(${value}) { ${value} } Err(${reason}) { ${other} } })`
  }

  /** Notes that the request may be left to the JavaScript here. */
  cuts(): void {
    this.around.cuts()
    if (this.done) this.around.tooLate()
  }

  /** Notes that `form` is about to be written, which may run more than once: what it does at its end is done before it. */
  repeats(form: unknown): void {
    this.done ||= this.around.outside?.changesIn(form) === true
  }

  /** What `code` gives, which is the error of a cut through a character in its place (`HALF`). */
  cut(code: string): string {
    // The JavaScript would do the work of the route once more.
    if (this.gives?.is === 'leaving') this.refuse(DUORYN.cutAgain())
    this.cuts()
    if (this.throws || !this.gives) return this.risky(code)
    // It is written once more, as one that throws.
    this.risks++
    this.leaves++
    return code
  }

  /**
   * What stands on one side of a test, or `lost` in its place when that has no form: JavaScript answers the request that
   * gets there. Not in a function that has done something by then, which would do it twice.
   */
  side<T>(write: () => T, lost: (lines: string[]) => T): T {
    try {
      return write()
    } catch (error) {
      if (!(error instanceof PortableError)) throw error
      return lost(this.lost(error))
    }
  }

  /**
   * All sides of a test, as `side` writes one. When none has a form, the test has none itself: code behind it would never
   * run, and the JavaScript gets the request where the choice around it is made, or at once.
   */
  sides<T>(writes: readonly (() => T)[], lost: (lines: string[]) => T): T[] {
    const { done } = this
    const written = writes.map((write) => {
      this.done = done
      try {
        return { side: write() }
      } catch (error) {
        if (!(error instanceof PortableError)) throw error
        this.done = done
        return { error }
      }
    })
    if (written.every((one) => 'error' in one)) throw written[0]?.error
    this.done = done
    return written.map((one) => ('error' in one ? lost(this.lost(one.error)) : one.side))
  }

  /** The statements that leave the request to the JavaScript. */
  lost(error: PortableError): string[] {
    if (!this.gives || this.gives.is === 'leaving' || !this.around.outside || this.done) throw error
    this.around.loses(error)
    this.cuts()
    if (this.throws) return this.thrown(text(HALF))
    // It is written once more, as one that throws.
    this.risks++
    this.leaves++
    return ['return']
  }

  /** The same as a value. */
  lostValue = (lines: readonly string[]): Code => ({
    code: this.block([`if true { ${lines.join('; ')} }`], this.never(FLAG)),
    type: NEVER,
  })

  /** A function of this type with which the program can't go on (`HALF`). */
  half({ params }: FunctionType): string {
    if (this.gives?.is === 'leaving') this.refuse(DUORYN.cutAgain())
    this.cuts()
    const names = params.map((_, i) => this.fresh(`a${i}`))
    return `${names.length === 1 ? names.join('') : `(${names.join(', ')})`} => Err(${text(HALF)})`
  }

  /** Runs `write` for what stands in `loop`. */
  within<T>(loop: Loop, write: () => T): T {
    this.loops.push(loop)
    try {
      return write()
    } finally {
      this.loops.pop()
    }
  }
}
