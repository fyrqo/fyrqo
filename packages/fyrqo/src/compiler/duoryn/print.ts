/** Writes the form between TypeScript and a target (`targets/form.ts`) as Duoryn, which has a type for every value. */

import type { Types } from '../targets/checker.ts'
import type { Fn, Step, Value } from '../targets/form.ts'
import type { Refusal } from '../targets/rule.ts'
import {
  JSON_TEXT,
  join,
  maybe,
  missing,
  NEVER,
  nothing,
  present,
  type RecordType,
  same,
  type Type,
  typeText,
  unknownIn,
} from '../targets/types.ts'
import { leaving } from './after.ts'
import type { HelperName } from './helpers.ts'
import { goesOn, type Locals } from './hooks.ts'
import { asMarkup } from './markup.ts'
import { named } from './names.ts'
import { made, own } from './origin.ts'
import { countedOnce } from './positions.ts'
import { changesAnswers } from './request.ts'
import { DUORYN } from './rules.ts'
import { ends, indent, nameIn, statements } from './steps.ts'
import { condition, item, type Of, written } from './values.ts'
import { notCounting, wholeNumber } from './whole.ts'

/** An expression in Duoryn and what it always is. */
export interface Code {
  readonly code: string
  readonly type: Type
  /** The same as an `Int`, for a number that is always whole (`whole.ts`). */
  readonly whole?: string | undefined
  /**
   * Every object in it was made by the compiled code, and so has the fields of its type and no others, in their order.
   * One from outside may have more, which JSON would show.
   */
  readonly made?: boolean
  /** Nobody else has the value or anything in it: no parameter and no constant holds it. */
  readonly own?: boolean
  /** The variable with the JSON that the value was made of, with all that its type says nothing of. */
  readonly from?: string
  /** What `catch` gave: the text of the error. */
  readonly error?: true
  /** A text that has only ASCII. */
  readonly plain?: boolean
  /** The variable with the units of a text that a loop asks for positions. */
  readonly units?: string
  /** The unit of a letter that is only compared, so that it needs no text of its own. */
  readonly unit?: () => string
}

/** A function of the module, for those that call it. */
export interface Called {
  readonly name: string
  readonly params: readonly Type[]
  readonly gives: Type
  /** It gives a `Result`, whose error is what it throws. */
  readonly throws: boolean
  /** What it gives is always made for the caller, and nothing that it was given or that it keeps. */
  readonly own: boolean
  /** An endpoint, which has the request as its first parameter. */
  readonly endpoint?: boolean
  /** It does more than give a result, or asks another server, which its first line has to say. */
  readonly acts?: boolean
  /** Of an endpoint: its input has the fields of its types and no others, which the program sees to. */
  readonly exact?: boolean | undefined
}

/** A record of the module, by the type that it stands for. */
export interface RecordName {
  readonly type: RecordType
  readonly name: string
}

/** What a function has around it. */
export interface Around {
  readonly types: Types
  /** Names that are taken outside of functions. */
  readonly taken: Set<string>
  readonly helpers: Set<HelperName>
  readonly records: RecordName[]
  refuse(refusal: Refusal, at: number): never
  called(to: string, at: number): Called
  /** Whether a call of `to` from here may be part of a recursion. */
  recurses(to: string): boolean
  /** The function gives something that it does not have for itself. */
  shares(): void
  /** The function may cut through a character, which only JavaScript can do. */
  cuts(): void
  /** Notes that the input of the endpoint has to be exact. False where there is none, or that was not enough. */
  exact?(): boolean
  /** The function draws a part of an island (`LIVE`). */
  readonly live: boolean
  /** Whether `value` always shows something. */
  draws(value: Value): boolean
  /** Pages of the app may have islands. */
  readonly islands: boolean
  /** The function is a page or a layout. */
  readonly page: boolean
  /** The headers of a page that `security.report` compares, as it does its scripts (`Asks`). */
  readonly compared: ReadonlySet<string> | undefined
  /** Where the browser finds the code of the islands of a file. */
  urlOf(file: string): string | undefined
  /** It is known to do that, so an error in it can be `HALF`. */
  readonly halves: boolean
  constant(path: string, at: number): Code
  /** The code is that of `handle`: what it returns itself has no header that was set on the context. */
  readonly handle?: boolean
  /** The code is that of a guard. */
  readonly guard?: boolean
  /** What the hooks of the app add to `ctx.locals`, in an app that has some. */
  readonly locals?: Locals | undefined
  /** Notes that the code reads this field of them as given. */
  needs?(name: string): void
  /** The values of `ctx.session`, in an app with sessions (`SessionData`). */
  readonly session?: Type | undefined
  /** What a function of a server has besides, which may call others. */
  readonly outside?: Outside | undefined
}

export interface Outside {
  /** Whether the place `at` comes after something that must not be done twice, so that JavaScript can't take over. */
  late(at: number): boolean
  /** The function that makes a `type` of the text of JSON, or an error where it is another one. */
  reader(type: Type, at: number): string
  /** The same of JSON that was read. */
  picker(type: Type, at: number): string
}

/** A value that is always missing is no value in Duoryn: this stands in where one is needed. */
export const NOTHING = 'true'

/** What an endpoint may do, in place of what the functions that it calls need. The generated main writes it. */
export const ENDPOINT_NEEDS = '@needs@'

/** A statement that runs code without its value. None for a name, a word such as `true` and an empty list. */
export const unread = (code: string): string[] =>
  /^(\w+|emptyList<\w+>\(\))$/.test(code) ? [] : [`let _ = ${code}`]

/** A `break` or a `continue` of the form. */
export type Out = Extract<Step, { op: 'stop' | 'next' }>

/** A `try`, whose statements run in a loop that they leave with an error. */
export interface Tried {
  /** The variable for the text of the error. */
  readonly error: string
  /** The variable for the number of the way out in `outs`. */
  readonly exit: string
  /** Where the statements go when they leave a loop around the `try`. */
  readonly outs: Out[]
  thrown: boolean
}

/** A loop of the Duoryn that is being written. */
export interface Loop {
  /** Its label in the form, when it is one of the code. */
  readonly label?: string | undefined
  /** It is a `forEach`, a turn of which a `return` ends. */
  readonly callback?: boolean
  readonly tried?: Tried
  /** What runs before its next turn. */
  readonly update?: () => string[]
  /** An error in it goes to a `try` around it, which a check after the loop goes on with. */
  passes?: Tried
}

/** Whether a loop counts its items: `forEach` does, whose callback is its body. */
const hasIndex = (helpers: unknown): boolean =>
  typeof helpers === 'object' && helpers !== null && Reflect.get(helpers, 'index') !== undefined

/** The variables that the form gives another value inside of a callback. */
function changedInside(form: unknown, inside = false, out = new Set<string>()): Set<string> {
  if (typeof form !== 'object' || form === null) return out
  const op: unknown = Reflect.get(form, 'op')
  const place: unknown = op === 'set' && inside ? Reflect.get(form, 'place') : undefined
  if (typeof place === 'object' && place !== null) out.add(String(Reflect.get(place, 'name')))
  const calls = op === 'each' || (op === 'loop' && hasIndex(Reflect.get(form, 'helpers')))
  for (const part of Object.values(form)) changedInside(part, inside || calls, out)
  return out
}

/** Variables that hold something that was not `made` here, or that is not `own`. */
interface Mixed {
  readonly made: Set<string>
  readonly own: Set<string>
}

/** Writes one function, or the value of one constant. */
export class Printer {
  /** The variables in scope, by their name in the form, and the helper variables. */
  private names = new Map<string, Code>()
  private readonly taken = new Set<string>()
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
  /** How many errors in what is written so far leave it with a `return` or a `break`. */
  leaves = 0
  /** How many of its parts can throw, however they do it. */
  risks = 0
  /** The variable that says whether a cookie was found, in an endpoint that asks for one. */
  sent: string | undefined
  /** Only the JSON of what is written counts. */
  private showing = false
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
    readonly mixed: Mixed = { made: new Set(), own: new Set() },
  ) {
    this.here = at
    this.changed = changedInside(form)
    this.uneven = notCounting(form)
    this.counted = countedOnce(form)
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

  /** A name in Duoryn that nothing else in the function has. */
  fresh(name: string): string {
    // The names of the form begin with a mark of their own.
    return named('_', name.replace(/^v_/, ''), this.taken)
  }

  hold(name: string, code: Code): void {
    this.names.set(name, code)
  }

  held(name: string): Code {
    this.read.add(name)
    return this.names.get(name) ?? this.refuse(DUORYN.unfinished())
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
    return { code, type, made: !this.mixed.made.has(name), own: !this.mixed.own.has(name) }
  }

  /** Notes that the variable `name` of the form holds `code` from here on. */
  sets(name: string, code: Code): void {
    if (!made(code)) this.mixed.made.add(name)
    if (!own(code)) this.mixed.own.add(name)
  }

  /** The Duoryn of a type, once it is sure that there is one. */
  typed(type: Type, at = this.here): string {
    const what = unknownIn(type)
    if (what) this.refuse(DUORYN.type(what), at)
    return typeCode(this.around, type)
  }

  none(type: Type): string {
    return `None<${this.typed(present(type))}>()`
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
    this.showing = showing && (value.op === 'record' || value.op === 'list')
    try {
      const code = written(this, value, want)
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
    const { showing } = this
    this.showing = true
    try {
      return this.value(value)
    } finally {
      this.showing = showing
    }
  }

  /** A part of an object or a list that is written out: its JSON, when only that counts and the program has it. */
  inside(value: Value, want?: Type): Code {
    const { showing } = this
    const code = this.value(value, want)
    return showing && code.from ? { code: code.from, type: JSON_TEXT, made: true, own: true } : code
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
    if (same(type, to)) return code
    if (type.is === 'never' && to.is !== 'list') return this.after(code, this.never(to))
    if (to.is === 'markup') return asMarkup(this, from)
    if (to.is === 'maybe') return this.fitMaybe(from, to, to.of, parts)
    if (missing(type)) this.refuse(DUORYN.mayBeMissing(typeText(type)))
    if (type.is === 'list' && to.is === 'list') {
      if (type.of.is === 'never') return this.after(code, this.empty(to.of))
      const item = this.fresh('item')
      return `${code}.map(${item} => ${this.fit({ ...from, code: item, type: type.of }, to.of, parts)})`
    }
    if (type.is === 'record' && to.is === 'record') {
      // Nobody sees the order of one from outside: it has no JSON.
      if (parts ? hasNames(type, to) : !made(from) && sameNames(type, to))
        return this.reordered(from, type, to, parts)
      this.refuse(
        sameNames(type, to)
          ? DUORYN.fieldOrder(fieldsOf(to))
          : DUORYN.otherType(fieldsOf(type), fieldsOf(to)),
      )
    }
    if (type.is === 'unclear') this.refuse(DUORYN.type(type.what))
    return this.refuse(DUORYN.mixedValue(typeText(type), typeText(to)))
  }

  /** A record with the fields of `to` in their order. */
  private reordered(from: Code, type: RecordType, to: RecordType, parts: boolean): string {
    const all = this.fresh('all')
    const fields = [...to.fields].map(([name, wants]) => {
      const code = `${all}.${fieldName(name)}`
      return `${fieldName(name)}: ${this.fit({ ...from, code, type: type.fields.get(name) ?? NEVER }, wants, parts)}`
    })
    return this.block([`let ${all} = ${from.code}`], `${this.typed(to)} { ${fields.join(', ')} }`)
  }

  private fitMaybe(from: Code, to: Type, of: Type, parts: boolean): string {
    const { code, type } = from
    const [has, wants] = [missing(type), missing(to)]
    if (has && has !== wants && wants !== 'either') this.refuse(DUORYN.whichMissing())
    if (type.is === 'nothing') return this.after(code, this.none(to))
    if (type.is !== 'maybe') return `Some(${this.fit(from, of, parts)})`
    if (same(type.of, of)) return code
    return this.match(from, (value) => `Some(${this.fit(value, of, parts)})`, this.none(to))
  }

  /** `some` of the value in a `maybe`, or `none`. */
  match(from: Code, some: (value: Code) => string, none: string): string {
    const name = this.fresh('some')
    const value = { ...from, code: name, type: present(from.type) }
    return `(match ${from.code} { Some(${name}) { ${some(value)} } None { ${none} } })`
  }

  /** The type that has both, for a value that is one or the other. */
  both(a: Type, b: Type): Type {
    return join(a, b) ?? this.refuse(DUORYN.mixedValue(typeText(a), typeText(b)))
  }

  never(type: Type): string {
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
    if (type.is !== 'maybe' || !here || /^(never|unclear)$/.test(here.is)) return from
    const empty = missing(here)
    if (!empty) return { ...from, code: this.js('js_sure', code), type: type.of }
    return changes ? from : { ...from, type: { ...type, empty } }
  }

  /** A `return` of the function. `isThrown`: an answer that it throws, such as a redirect. */
  returned(value: Value | undefined, isThrown = false): string {
    const gives = this.gives ?? this.refuse(DUORYN.unfinished())
    if (gives.is === 'passed') return goesOn(this, value, isThrown).join('\n')
    if (gives.is === 'leaving') return leaving(this, value).join('\n')
    const isNothing = gives.is === 'nothing' || gives.is === 'never'
    const code = value ? this.value(value, gives) : { code: NOTHING, type: nothing('undefined') }
    if (!own(code)) this.around.shares()
    const fits = isNothing ? this.nothing(code) : this.fit(code, gives)
    const given = this.sent && gives.is === 'answer' ? `madeFor(${fits}, ${this.sent})` : fits
    return `return ${this.throws ? `Ok(${given})` : given}`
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

  /** What `code` gives, which is the error of a cut through a character in its place (`HALF`). */
  cut(code: string): string {
    // The JavaScript would do the work of the route once more.
    if (this.gives?.is === 'leaving') this.refuse(DUORYN.cutAgain())
    this.around.cuts()
    if (this.throws || !this.gives) return this.risky(code)
    // It is written once more, as one that throws.
    this.risks++
    this.leaves++
    return code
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

/** The fields of a record, for a message. */
export const fieldsOf = (type: RecordType): string =>
  `\`{ ${[...type.fields.keys()].join(', ')} }\``

/** Whether both have the same fields, in any order. */
export const sameNames = (a: RecordType, b: RecordType): boolean =>
  a.fields.size === b.fields.size && hasNames(a, b)

/** Whether `a` has all fields of `b`. */
export const hasNames = (a: RecordType, b: RecordType): boolean =>
  [...b.fields.keys()].every((name) => a.fields.has(name))

/** The Duoryn of a type that has one. */
export function typeCode(around: Around, type: Type): string {
  switch (type.is) {
    case 'text':
    case 'markup':
    case 'json':
      return 'Text'
    case 'number':
      return 'Float'
    case 'list':
      return `List<${typeCode(around, type.of)}>`
    case 'maybe':
      return `Option<${typeCode(around, type.of)}>`
    case 'answer':
    case 'leaving':
      return 'Answer'
    case 'received':
      return 'Received'
    case 'part':
      return 'Shown'
    case 'passed':
      return 'Passed'
    case 'record': {
      const known = around.records.find((r) => same(r.type, type))
      if (known) return known.name
      const name = named('R_', type.name ?? 'fields', around.taken)
      around.records.push({ type, name })
      return name
    }
    default:
      // What is always missing has the type of `NOTHING`.
      return 'Bool'
  }
}

export const fieldName = (name: string): string => named('f_', name, new Set())

/** The declarations of the records, each with the fields that JSON shows. */
export function recordCode(around: Around): string[] {
  const out: string[] = []
  // The type of a field may be one more record.
  for (let i = 0; i < around.records.length; i++) {
    const record = around.records[i]
    if (!record) continue
    const fields = [...record.type.fields].map(
      ([name, type]) => `${fieldName(name)}: ${typeCode(around, type)} as ${JSON.stringify(name)}`,
    )
    out.push(`record ${record.name} { ${fields.join(', ')} }`)
  }
  return out
}

/** The parameter `name` of the form when `takes` gives it a default. */
const hasDefault = (takes: readonly Step[], name: string): boolean =>
  takes.some(
    (s) =>
      s.op === 'keep' &&
      s.value.op === 'default' &&
      s.value.value.op === 'helper' &&
      s.value.value.name === name,
  )

/** What a function takes when TypeScript says `params`: one with a default may be left out. */
export const paramTypes = (fn: Fn, params: readonly Type[]): Type[] =>
  fn.params.map((name, i) => {
    const type = params[i] ?? NEVER
    return hasDefault(fn.body.takes, name) ? maybe(type, 'undefined') : type
  })

/** A function of the app. */
export function functionCode(around: Around, fn: Fn, called: Called, isPrivate: boolean): string {
  const mixed: Mixed = { made: new Set(), own: new Set() }
  for (;;) {
    const before = mixed.made.size + mixed.own.size
    const code = functionOnce(around, fn, called, isPrivate, mixed)
    // A loop may read a variable before the place that sets it, so what was learned there counts from the start.
    if (mixed.made.size + mixed.own.size === before) return code
  }
}

/** Whether `form` has a step or an operation of this kind in it. */
const has = (form: unknown, op: Step['op']): boolean =>
  typeof form === 'object' &&
  form !== null &&
  (Reflect.get(form, 'op') === op || Object.values(form).some((part) => has(part, op)))

function functionOnce(
  around: Around,
  fn: Fn,
  called: Called,
  isPrivate: boolean,
  mixed: Mixed,
): string {
  const { gives, throws } = called
  const p = new Printer(around, gives, throws, fn.at, fn, mixed)
  if (missing(gives) === 'either') p.refuse(DUORYN.whichMissing())
  // Before the variables of the code, which may have these names.
  const adds = has(fn.body, 'give')
  const first = called.endpoint
    ? [
        `${p.fresh('ctx')}: Asked`,
        ...(around.locals ? [`${p.fresh(adds ? 'given' : 'locals')}: Locals`] : []),
      ]
    : []
  const leaves = gives.is === 'leaving'
  if (leaves) first.push(`${p.fresh('response')}: Answer`)
  const params = fn.params.map((name, i) => {
    const type = called.params[i] ?? NEVER
    const code = p.fresh(nameIn(fn.body.takes, name, name))
    p.hold(name, { code, type, made: called.exact === true })
    return `${code}: ${p.typed(type)}`
  })
  params.unshift(...first)
  const result = throws ? `Result<${p.typed(gives)}>` : p.typed(gives)
  const { takes, does } = fn.body
  if (called.endpoint && changesAnswers(p, fn.body)) p.sent = p.fresh('sent')
  const lines = [
    ...(leaves ? [`var ${p.fresh('answer')} = _response`] : []),
    ...(adds ? [`var ${p.fresh('locals')} = _given`] : []),
    ...(p.sent ? [`var ${p.sent} = nothingGiven()`] : []),
    ...statements(p, takes),
  ]
  if ('gives' in does) lines.push(p.returned(does.gives))
  else {
    lines.push(...statements(p, does.steps))
    const mayEnd = missing(gives) === 'undefined' || /^(never|passed|leaving)$/.test(gives.is)
    if (!ends(does.steps))
      lines.push(
        mayEnd
          ? p.returned(undefined)
          : `return ${throws ? `Ok(${p.never(gives)})` : p.never(gives)}`,
      )
  }
  const uses = called.acts ? ` uses ${ENDPOINT_NEEDS}` : ''
  const head = `${isPrivate ? 'private ' : ''}fn ${called.name}(${params.join(', ')}) -> ${result}${uses}`
  return `${head} {\n${lines.map((line) => `${indent(line)}\n`).join('')}}`
}

/** A constant of a module, whose value nothing can catch an error of. */
export function constantCode(
  around: Around,
  name: string,
  { value, type, at, needs }: { value: Value; type: Type; at: number; needs: boolean },
): string {
  const p = new Printer(around, undefined, false, at, value)
  const uses = needs ? ` uses ${ENDPOINT_NEEDS}` : ''
  return `private const ${name}: ${p.typed(type)}${uses} = ${p.as(value, type)}`
}
