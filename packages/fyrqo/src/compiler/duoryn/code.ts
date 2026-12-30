/** What the parts of the printer tell each other: the code of a value, and what is around a function. */
import type { Types } from '../targets/checker.ts'
import type { PortableError } from '../targets/errors.ts'
import type { Step, Value } from '../targets/form.ts'
import type { Refusal } from '../targets/rule.ts'
import type { RecordType, Type } from '../targets/types.ts'
import type { Blank, Blanks } from './blank.ts'
import type { Said } from './contexts.ts'
import type { HelperName } from './helpers.ts'
import type { Locals } from './hooks.ts'
import type { Speech } from './speech.ts'

/** A field that is on the way to a part of an object, and the record that has it. */
export interface Level {
  readonly on: string
  readonly type: RecordType
  readonly name: string
}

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
  /** The items of a list that is taken apart at once, each with a name of its own. */
  readonly each?: readonly Code[]
  /** Of an element, or those in a list or a table: what an empty text says. `undefined`: nothing (`blank.ts`). */
  readonly blank?: Blank | undefined
  /** What `catch` gave: the text of the error. */
  readonly error?: true
  /** The address or the query of the request itself, which is read there. */
  readonly live?: true
  /** The same as the visitor wrote it: `new URL(request.url)`. */
  readonly raw?: true
  /** Of another name for a part of an object: the variable with the object, and the records on the way (`parts.ts`). */
  readonly root?: string | undefined
  readonly levels?: readonly Level[] | undefined
  /** A text that has only ASCII. */
  readonly plain?: boolean
  /** What TypeScript knows of an object here: that it is one of several, and so has fields that others are without. */
  readonly known?: RecordType | undefined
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
  /** It does something that must be done once. */
  readonly once?: boolean
  /** It may leave the request to the JavaScript. */
  readonly halves?: boolean
  /** It does more than give a result, or asks another server, which its first line has to say. */
  readonly acts?: boolean
  /** Of an endpoint: its input has the fields of its types and no others, which the program sees to. */
  readonly exact?: boolean | undefined
  /** An object that it gives may not have all fields that it has in JavaScript, or in another order, or is from outside. */
  readonly loose?: boolean
  /** It is told the language of the request, before all else. */
  readonly speaks?: boolean
  /** Of an element that it gives: what it says when it is an empty text. */
  readonly blank?: Blank | undefined
  /** It gets the request, and what the hooks have added. */
  readonly context?: boolean | undefined
  /** The record of what it gives and of what it says of the answer, for one that says something. */
  readonly tells?: string | undefined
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
  /** What has the value of a constant, or of `fields` in it, that only the JavaScript can work out: a `Result`. */
  given(path: string, fields: readonly string[], at: number): Code | undefined
  /** The name of a constant of the program with this `code`, which the build has worked out. */
  table(type: string, code: string): string
  /** What the function at `path`, which gets the request, reads and says of an answer, also through others. */
  says(path: string): Said
  /** Whether the function at `path` may throw a redirect, also through others. */
  leads(path: string): boolean
  /** Whether a call of `to` from here may be part of a recursion. */
  recurses(to: string): boolean
  /** The function gives something that it does not have for itself. */
  shares(): void
  /** The function may cut through a character, which only JavaScript can do. */
  cuts(): void
  /** Notes that this comes after something that must be done once, so that JavaScript can't take over any more. */
  tooLate(): void
  /** Notes what the program leaves to the JavaScript, when a request gets there. */
  loses(error: PortableError): void
  /** Notes that the input of the endpoint has to be exact. False where there is none, or that was not enough. */
  exact?(): boolean
  /** Notes that an object here has fewer fields than in JavaScript, or in another order. False where none may. */
  loosens(): boolean
  /** What the elements in fields say that are empty texts, and those that functions give. */
  readonly blanks: Blanks
  /** Notes that the function gives an element that says `blank`. */
  blank(blank: Blank | undefined): void
  /** Whether records of this type carry the JSON that they were made of (`carried.ts`). */
  carried(type: RecordType): boolean
  /** Notes that they have to. False where nothing in Duoryn makes them. */
  carries(types: Iterable<RecordType>): boolean
  /** The function draws a part of an island (`LIVE`). */
  readonly live: boolean
  /** Whether `value` always shows something. */
  draws(value: Value): boolean
  /** Pages of the app may have islands. */
  readonly islands: boolean
  /** The app has an `<Image>`. */
  readonly images: boolean
  /** The function is a page or a layout. */
  readonly page: boolean
  /** The headers of a page that `security.report` compares, as it does its scripts (`Asks`). */
  readonly compared: ReadonlySet<string> | undefined
  /** An event of `ctx.audit()` is a line in the log. */
  readonly audits: boolean
  /** Where the browser finds the code of the islands of a file. */
  urlOf(file: string): string | undefined
  /** It is known to do that, so an error in it can be `HALF`. */
  readonly halves: boolean
  constant(path: string, at: number): Code
  /** The code is that of `handle`: what it returns itself has no header that was set on the context. */
  readonly handle?: boolean
  /** The code is that of a hook of one method. */
  readonly ofMethod?: boolean
  /** The code is that of a guard. */
  readonly guard?: boolean
  /** What the hooks of the app add to `ctx.locals`, in an app that has some. */
  readonly locals?: Locals | undefined
  /** Notes that the code reads or gives this field of them. `needed`: it reads it as given. */
  local?(does: 'needed' | 'read' | 'given', name: string): void
  /** The languages of the app, for code of a server. */
  readonly speech?: Speech | undefined
  /** The values of `ctx.session`, in an app with sessions (`SessionData`). */
  readonly session?: Type | undefined
  /** What a function of a server has besides, which may call others. */
  readonly outside?: Outside | undefined
}

export interface Outside {
  /** Whether `form` does something that other servers have to do with. */
  actsIn(form: unknown): boolean
  /** Whether it does something that must be done once. */
  changesIn(form: unknown): boolean
  /** Whether it waits for a call that others of a `Promise.all()` could be made beside. */
  waitsIn(form: unknown): boolean
  /** Whether the place `at` comes after something that must not be done twice, so that JavaScript can't take over. */
  late(at: number): boolean
  /** The function that calls the one of a package whose object `bindings` or an import names. */
  bound(to: string): string | undefined
  /** The function that makes a `type` of the text of JSON, or an error where it is another one. */
  reader(type: Type, at: number): string
  /** The same of JSON that was read. */
  picker(type: Type, at: number): string
}

/** A value that is always missing is no value in Duoryn: this stands in where one is needed. */
export const NOTHING = 'true'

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
