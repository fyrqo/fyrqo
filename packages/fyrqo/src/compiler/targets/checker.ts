/**
 * Types from TypeScript's own checker, for a target that has to know them (RFC 0046). A build for Rust or JavaScript
 * never comes here. The app's `typescript` is used, so that what the build knows is what the editor shows; it is no
 * dependency of Fyrqo. The questions of a build go to it at once, before the code is walked.
 */

import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join as pathOf } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Expression, Node, TypeNode } from 'typescript/ast'
import type {
  Checker,
  Program,
  Signature as TsSignature,
  TupleTypeReference,
} from 'typescript/async'
import { TSCONFIG } from '#config/defaults'
import { nameByNumber } from './enums.ts'
import {
  ANSWER_MEMBERS,
  areFields,
  CONTEXT_MEMBERS,
  isAnswer,
  isFile,
  isOfApp,
  membersAt,
  partOfContext,
  STORE_MEMBERS,
  writtenIn,
} from './known-types.ts'
import {
  ADDRESS,
  ANSWER,
  BIG,
  BYTES,
  DATE,
  ERROR,
  FLAG,
  FORM,
  fixed,
  HEADERS,
  join,
  KEY,
  keyedOf,
  listOf,
  MARKUP,
  mix,
  NEVER,
  NUMBER,
  nothing,
  openOrClosed,
  type RecordType,
  SEARCH,
  TEXT,
  type Type,
  tableOf,
  tupleOf,
  unclear,
  unread,
} from './types.ts'

export type TsSymbol = NonNullable<Awaited<ReturnType<Checker['resolveName']>>>
export type TsType = Awaited<ReturnType<Checker['getStringType']>>

/** What the build has to know of a file: the types of the names at `names`, and of the functions named at `functions`. */
export interface Questions {
  readonly source: string
  readonly names: readonly number[]
  readonly functions: readonly number[]
  /** Where the file's default export begins when that is a function without a name. */
  readonly unnamed?: number | undefined
  /** The functions among them that give an answer in the place of their data: `return redirect('/')`. */
  readonly answering?: readonly number[]
  /** The calls of functions of the app that may have type parameters: where each begins, and its name. */
  readonly calls?: readonly { readonly at: number; readonly name: number }[]
  /**
   * Where each `await` begins, each call that a `Promise.all()` waits for, and each `{ … }` in a pattern. What it gives
   * or takes apart is the type at that place.
   */
  readonly waits?: readonly number[]
  /** Where the types of `value as Type` begin. */
  readonly claims?: readonly number[]
  /** The names behind a point, `total` of `cart.total()`, which may be those of methods. */
  readonly members?: readonly number[]
}

/** What `value as Type` says that the value is, where a program can look whether that is so. */
export interface Claimed {
  readonly type: Type
  /** The only texts or numbers that it may be, or its items. `undefined`: TypeScript itself is sure. */
  readonly only: readonly (string | number)[] | undefined
  /** It says how long lists are: `as [string, string][]`. */
  readonly long?: true
  /** It says which one of several objects it is, by the fields that it has: `as { index: number } | null`. */
  readonly fields?: true
}

/** A method or getter of a class. */
export interface Method {
  /** The file with the class, and its name there. */
  readonly file: string
  readonly of: string
  readonly name: string
  readonly is: 'method' | 'static' | 'getter'
}

/** Parameters by their number, each with the part of the context that it is: '' for all, `request`, `cookies`, `session`. */
export type Contexts = ReadonlyMap<number, string>

/** What a function takes and gives. */
export interface Signature {
  readonly params: readonly Type[]
  readonly gives: Type
  /** Its type parameters. */
  readonly generic: readonly Type[]
  /** Which of its parameters are the context of a request, or a part of it. */
  readonly contexts: Contexts
}

/** What the checker says of a file. */
export interface Types {
  /** The type of what the name at an offset holds there, or of the field with that name: narrowed by the code before. */
  at(offset: number): Type | undefined
  /** Whether the name at an offset is a signal, whose type is that of its value. */
  holds(offset: number): boolean
  /** Whether all that is in what the name holds are signals: `{ from: signal(''), to: signal('') }`. */
  holdsEach(offset: number): boolean
  /** The function whose name is at an offset, or that begins there when it has none. */
  signature(offset: number): Signature | undefined
  /** What the type parameters of the function are in the call that begins at an offset. */
  given(offset: number): readonly Type[] | undefined
  /** What the assertion says whose type begins at an offset. `undefined`: nothing that a program could look at. */
  claimed(offset: number): Claimed | undefined
  /** The method or getter of a class that the name at an offset is one of. */
  method(offset: number): Method | undefined
  /** Whether the name at an offset is a member of an object of the app, whatever else has methods with that name. */
  field(offset: number): boolean
  /** What it finds wrong. Where it does, its types say nothing. */
  readonly errors: readonly { readonly start: number; readonly text: string }[]
}

/** The first version of TypeScript that answers questions the way `ask` puts them. */
const SINCE = '7.1'

interface Compiler {
  readonly api: typeof import('typescript/async')
  readonly fs: typeof import('typescript/fs')
  readonly is: typeof import('typescript/ast/is')
  readonly tokenAt: typeof import('typescript/ast').getTokenAtPosition
}

/** The compiler of the app at `root`. */
async function compilerOf(root: string): Promise<Compiler> {
  const from = createRequire(pathOf(root, 'package.json'))
  const install = `Install it: bun add -d typescript@^${SINCE}`
  try {
    from.resolve('typescript/package.json')
  } catch {
    throw new Error(
      `This build has to know the types of your code, and there is no TypeScript in ${root}. ${install}`,
    )
  }
  const load = (name: string) => import(pathToFileURL(from.resolve(name)).href)
  try {
    return {
      api: await load('typescript/async'),
      fs: await load('typescript/fs'),
      is: await load('typescript/ast/is'),
      tokenAt: (await load('typescript/ast')).getTokenAtPosition,
    }
  } catch {
    throw new Error(
      `This build has to know the types of your code, which takes TypeScript ${SINCE} or later. ${install}`,
    )
  }
}

/** Whether `type`, or one of those that it may be, is one of `ids`. */
async function anyOf(type: TsType, ids: ReadonlySet<number>): Promise<boolean> {
  if (!type.isUnionType()) return ids.has(type.id)
  return (await type.getTypes()).some(({ id }) => ids.has(id))
}

const isPromise = async (type: TsType): Promise<boolean> =>
  type.isTypeReference() && (await type.getSymbol())?.name === 'Promise'

/** Turns the checker's types into those of a target. */
class Reader {
  /** By the checker's number of a type. A record is there before its fields are, which may lead back to it. */
  private readonly known = new Map<number, Type>()
  /** The checker's numbers of the types that are signals. */
  private readonly signals = new Set<number>()
  /** Those of the objects, lists and tables that have nothing but signals in them. */
  private readonly ofSignals = new Set<number>()
  /** Those of the contexts of a request and of their parts, with the name of the part. */
  private readonly contexts = new Map<number, string>()
  private node: Promise<number | undefined> | undefined

  constructor(
    private readonly checker: Checker,
    private readonly flags: Compiler['api']['TypeFlags'],
    private readonly symbols: Compiler['api']['SymbolFlags'],
    private readonly elements: Compiler['api']['ElementFlags'],
    private readonly is: Compiler['is'],
    /** Whether the target has functions that are values. */
    private readonly functions: boolean,
  ) {}

  /** `way`: the unions, lists and tables that led here. An object and a function are known before what is in them. */
  async read(type: TsType, way: readonly number[] = []): Promise<Type> {
    const known = this.known.get(type.id)
    if (known) return known
    // `type Tree = string | Tree[]`: no target has a list that is of itself.
    if (way.includes(type.id)) return unclear('a type that holds itself without an object between')
    const made = await this.make(type, [...way, type.id])
    this.known.set(type.id, made)
    return made
  }

  /** Whether a type that was read is a signal, or may be none. */
  holds(type: TsType): Promise<boolean> {
    return anyOf(type, this.signals)
  }

  /** Whether all that is in a value of a type that was read are signals. */
  holdsEach(type: TsType): Promise<boolean> {
    return anyOf(type, this.ofSignals)
  }

  private async make(type: TsType, way: readonly number[]): Promise<Type> {
    const { flags } = this
    const has = (flag: number): boolean => (type.flags & flag) !== 0
    if (type.isErrorType()) return unclear('a type that TypeScript does not find')
    if (has(flags.Any)) return unclear('`any`')
    if (has(flags.Unknown)) return unclear('`unknown`')
    if (has(flags.StringLike)) return { is: 'text' }
    if (has(flags.NumberLike)) return { is: 'number' }
    if (has(flags.BigIntLike)) return BIG
    if (has(flags.BooleanLike)) return { is: 'flag' }
    if (has(flags.VoidLike)) return nothing('undefined')
    if (has(flags.Null)) return nothing('null')
    if (has(flags.Never)) return NEVER
    if (type.isUnionType()) return this.union(await this.withoutFiles(await type.getTypes()), way)
    // `this` in a class.
    const own = type.isTypeParameter() ? await type.getSymbol() : undefined
    if (own && own.flags & this.symbols.Class)
      return this.read(await this.checker.getDeclaredTypeOfSymbol(own), way)
    if (type.isTypeParameter())
      return { is: 'param', name: (await type.getSymbol())?.name ?? 'T', id: type.id }
    if (type.isTupleType()) return this.tuple(type, way)
    if (await this.checker.isArrayType(type)) {
      const [item] = type.isTypeReference() ? await this.checker.getTypeArguments(type) : []
      if (!item) return unclear('a list of unknown items')
      const list = listOf(await this.read(item, way))
      if (await this.holds(item)) this.ofSignals.add(type.id)
      return (await type.getSymbol())?.name === 'ReadonlyArray' ? fixed(list) : list
    }
    if (type.isIntersectionType()) {
      const sure = await this.sureParam(await type.getTypes())
      if (sure) return sure
    }
    if (type.isObjectType() || type.isIntersectionType()) return this.record(type, way)
    return unclear('a type of TypeScript alone')
  }

  /** `string | File`, what a form has for a field: a program with types reads only forms without files. */
  private async withoutFiles(parts: readonly TsType[]): Promise<readonly TsType[]> {
    if (!parts.some((part) => part.flags & this.flags.StringLike)) return parts
    const left: TsType[] = []
    for (const part of parts) if (!(await isFile(part))) left.push(part)
    return left
  }

  /** Whether each value of the type `from` is one of `to`, files aside. */
  async fitsIn(from: TsType, to: TsType): Promise<boolean> {
    for (const part of from.isUnionType() ? await this.withoutFiles(await from.getTypes()) : [from])
      if (!(await this.checker.isTypeAssignableTo(part, to))) return false
    return true
  }

  /** Whether it is made of lists, texts and numbers alone, so that only the length of a list could be wrong. */
  async isPlain(type: TsType): Promise<boolean> {
    const { flags } = this
    if (type.flags & (flags.String | flags.Number | flags.BigInt | flags.Boolean)) return true
    if (!type.isTypeReference()) return false
    if (!type.isTupleType() && !(await this.checker.isArrayType(type))) return false
    const items = await this.checker.getTypeArguments(type)
    for (const item of items) if (!(await this.isPlain(item))) return false
    return true
  }

  /** Whether it is an object of texts and numbers, so that only a field that is not there could be wrong. */
  async isFlat(type: TsType): Promise<boolean> {
    if (!type.isObjectType() || (await type.getCallSignatures()).length) return false
    const { flags } = this
    const plain = flags.String | flags.Number | flags.BigInt | flags.Boolean
    const fields = await this.checker.getTypeOfSymbol(await type.getProperties())
    const there = await Promise.all(fields.map((of) => this.checker.getNonNullableType(of)))
    return there.length > 0 && there.every((of) => (of.flags & plain) !== 0)
  }

  /** `T & {}`: how TypeScript says that a `T` is not missing. */
  private async sureParam(parts: readonly TsType[]): Promise<Type | undefined> {
    const param = parts.find((part) => part.isTypeParameter())
    if (!param) return undefined
    const of = await this.read(param)
    for (const part of parts)
      if (part !== param && (!part.isObjectType() || (await part.getProperties()).length))
        return unclear('a type parameter with more')
    return of.is === 'param' ? { ...of, sure: true } : of
  }

  /** A tuple whose items are of one kind is a list. One of others needs a fixed length. */
  private async tuple(type: TsType & TupleTypeReference, way: readonly number[]): Promise<Type> {
    const { elementFlags, readonly } = await type.getTarget()
    const { Required, Rest } = this.elements
    const count = elementFlags.findIndex((flag) => flag !== Required)
    const places = count < 0 ? elementFlags.length : count
    // `[string, string?]`: whether the second is there, a list can't tell.
    if (elementFlags.slice(places).some((flag) => flag !== Rest)) return unclear('a tuple')
    const items: Type[] = []
    for (const item of await this.checker.getTypeArguments(type))
      items.push(await this.read(item, way))
    const all = tupleOf(items)
    if (all.is === 'record' && places === items.length) return all
    // Of any length: a list, where objects have the fields of all.
    const of =
      all.is === 'list' ? all.of : items.reduce((a: Type | undefined, b) => a && mix(a, b), NEVER)
    if (!of || of.is === 'unclear') return unclear('a tuple')
    return readonly ? fixed(listOf(of, places)) : listOf(of, places)
  }

  /** A union of texts is a text. One of different kinds is no type of a target. */
  private async union(types: readonly TsType[], way: readonly number[]): Promise<Type> {
    for (const type of types) if (await this.isNode(type)) return MARKUP
    let all: Type = NEVER
    for (const type of types) {
      const read = await this.read(type, way)
      if (read.is === 'unclear') return read
      const both = mix(all, read)
      if (!both) return unclear('a union of different kinds')
      all = both
    }
    return all
  }

  /** The browser's `Node`, which only what a page shows can be: `JSX.Element`, however the code has narrowed it. */
  private async isNode(type: TsType): Promise<boolean> {
    if (!type.isObjectType()) return false
    const symbol = await type.getSymbol()
    // An app may have a type of its own with this name.
    return symbol?.name === 'Node' && symbol.id === (await this.browserNode())
  }

  private browserNode(): Promise<number | undefined> {
    this.node ??= this.checker
      .resolveName('Node', this.symbols.Interface)
      .then((symbol) => symbol?.id)
    return this.node
  }

  private async functionType(type: TsType, [of, more]: readonly TsSignature[]): Promise<Type> {
    if (!this.functions || !of) return unclear('a function')
    const closed: Type = { is: 'function', params: [], gives: nothing('undefined'), closed: true }
    // What it is while its own types are read, which may lead back to it.
    this.known.set(type.id, closed)
    if (more || of.typeParameters?.length) return closed
    const params = await of.getParameters()
    const types = await this.checker.getTypeOfSymbol(params)
    const gives = await this.read(await of.getReturnType())
    const takes = await Promise.all(
      types.map(async (one, i) => {
        const read = await this.read(one)
        const mayLack = read.is !== 'unclear' && (await this.mayLack(params[i]))
        return mayLack ? (join(read, nothing('undefined')) ?? read) : read
      }),
    )
    const open = openOrClosed(takes, gives)
    return of.hasRestParameter ? { ...closed, rests: open } : open
  }

  /** Whether a call may leave the parameter out: the type of one with a default does not say so. */
  private async mayLack(param: TsSymbol | undefined): Promise<boolean> {
    const node = await param?.valueDeclaration?.resolve()
    return (
      node !== undefined &&
      this.is.isParameterDeclaration(node) &&
      this.checker.isOptionalParameter(node)
    )
  }

  /**
   * `type`, or that of what is declared where TypeScript gives another one for the name: that of its values for an enum,
   * and none for a `#rows`.
   */
  async declaredAs(type: TsType, file: string, at: number): Promise<TsType> {
    const isWrong = type.isErrorType()
    if (!isWrong && !(type.flags & this.flags.EnumLike)) return type
    const symbol = await this.checker.getSymbolAtPosition(file, at)
    if (!symbol || !(isWrong || symbol.flags & this.symbols.Enum)) return type
    return (await this.checker.getTypeOfSymbol([symbol]))[0] ?? type
  }

  /** The object of an enum. */
  private async enumObject(properties: readonly TsSymbol[]): Promise<Type> {
    const types = await this.checker.getTypeOfSymbol(properties)
    const known = properties.flatMap(({ name }, i) => {
      const of = types[i]
      return of?.isStringLiteralType() || of?.isNumberLiteralType()
        ? [[name, of.value] as const]
        : []
    })
    const names = known.length === properties.length ? nameByNumber(known) : undefined
    if (!names) return unclear('an enum with a value that has to be worked out')
    const typed = ([name, value]: readonly [string, string | number]) =>
      [name, typeof value === 'string' ? TEXT : NUMBER] as const
    return { is: 'record', name: undefined, fields: new Map([...names, ...known].map(typed)) }
  }

  private async record(type: TsType, way: readonly number[]): Promise<Type> {
    const signatures = await type.getCallSignatures()
    if (signatures.length > 0) return this.functionType(type, signatures)
    const properties = await type.getProperties()
    const { Method, Class, Enum, GetAccessor } = this.symbols
    const symbol = await type.getSymbol()
    if (symbol && symbol.flags & Enum) return this.enumObject(properties)
    // Where the server draws an island, a signal is the value that it begins with.
    const holds = /^(Readonly)?Signal$/.test(symbol?.name ?? '') && properties.some(isPeek)
    const value = holds ? properties.find((p) => p.name === 'value') : undefined
    const [held] = value ? await this.checker.getTypeOfSymbol([value]) : []
    if (held) {
      this.signals.add(type.id)
      return this.read(held, way)
    }
    const isStore = STORE_MEMBERS.every((name) => properties.some((p) => p.name === name))
    if (isStore && this.functions) return KEPT
    const kept = symbol && /^(?:Readonly)?(Map|Set)$/.exec(symbol.name)?.[1]
    if (
      kept &&
      this.functions &&
      type.isTypeReference() &&
      properties.some((p) => p.name === 'has')
    )
      return this.keyed(type, kept === 'Map', way)
    const has = (name: string): boolean => properties.some((p) => p.name === name)
    if (symbol?.name === 'Date' && properties.some((p) => p.name === 'getUTCDay')) return DATE
    if (symbol?.name === 'URL' && properties.some((p) => p.name === 'searchParams')) return ADDRESS
    if (symbol?.name === 'URLSearchParams' && properties.some((p) => p.name === 'getAll'))
      return SEARCH
    if (/^(Uint8Array|ArrayBuffer|Buffer)$/.test(symbol?.name ?? '') && has('byteLength'))
      return BYTES
    if (symbol?.name === 'CryptoKey' && has('extractable')) return KEY
    if (symbol?.name === 'Headers' && has('getSetCookie')) return HEADERS
    if (symbol?.name === 'FormData' && properties.some((p) => p.name === 'getAll')) return FORM
    if (this.functions && ANSWER_MEMBERS.every((name) => properties.some((p) => p.name === name)))
      return ANSWER
    if (
      this.functions &&
      CONTEXT_MEMBERS.every((name) => properties.some((p) => p.name === name))
    ) {
      this.contexts.set(type.id, '')
      return unclear('the context of a request')
    }
    const part = this.functions && partOfContext(symbol?.name, properties)
    if (part) {
      this.contexts.set(type.id, part)
      return unclear(`the \`${part}\` of a context`)
    }
    if (['name', 'message', 'stack'].every(has)) return ERROR
    // A list of what was found and of its groups.
    if (symbol && /^RegExp(Match|Exec)Array$/.test(symbol.name)) return listOf({ is: 'text' }, 1)
    // Before the fields are read: those of an element of a page lead to all of the browser.
    const isInstance = symbol !== undefined && (symbol.flags & Class) !== 0
    const methods = isInstance ? [] : properties.filter((p) => p.flags & Method)
    if (isInstance ? !(await isOfApp(symbol)) : !(await areFields(this.is, methods)))
      return unclear('an object with methods')
    const [index, more] = await type.getIndexInfos()
    if (index) {
      if (more || properties.length || !(index.keyType.flags & this.flags.String))
        return unclear('an object used as a table')
      const of = await this.read(index.valueType, way)
      if (await this.holds(index.valueType)) this.ofSignals.add(type.id)
      return tableOf(of)
    }
    const alias = (await type.getAliasSymbol()) ?? symbol
    const name = alias && /^[A-Za-z]\w*$/.test(alias.name) ? alias.name : undefined
    const record: RecordType = { is: 'record', name, fields: new Map() }
    // Whoever leads back to it finds it before its fields are read.
    const is: Type = isInstance ? { is: 'instance', of: record } : record
    this.known.set(type.id, is)
    unread.add(record)
    const fields = properties.filter((p) => !isInstance || !(p.flags & (Method | GetAccessor)))
    const types = await this.checker.getTypeOfSymbol(fields)
    for (const [i, p] of fields.entries()) {
      const of = types[i]
      // TypeScript has a mark of its own before the name of a `#rows`.
      if (of) record.fields.set(p.name.replace(/^.*#/, '#'), await this.read(of))
    }
    unread.delete(record)
    const each = await Promise.all(types.map((of) => of !== undefined && this.holds(of)))
    if (each.length && each.every(Boolean)) this.ofSignals.add(type.id)
    return is
  }

  /** A `Map` or a `Set`. One of objects would have to know them by themselves. */
  private async keyed(type: TsType, map: boolean, way: readonly number[]): Promise<Type> {
    const [by, to] = type.isTypeReference() ? await this.checker.getTypeArguments(type) : []
    const key = by && (await this.read(by, way))
    const of = to ? await this.read(to, way) : FLAG
    if (!key || !/^(text|number|flag)$/.test(key.is))
      return unclear(`a \`${map ? 'Map' : 'Set'}\` by other keys than texts and numbers`)
    return of.is === 'unclear' ? of : keyedOf(map, key, of)
  }

  /** What a promise is of. An async function gives its value to who waits for it. */
  private async awaited(type: TsType): Promise<TsType> {
    // `id ? DB.get(id) : null` gives a promise or `null`.
    if (type.isUnionType()) {
      const parts = await Promise.all((await type.getTypes()).map(isPromise))
      return (parts.includes(true) && (await this.checker.getAwaitedType(type))) || type
    }
    if (!type.isTypeReference() || !(await isPromise(type))) return type
    const [of] = await this.checker.getTypeArguments(type)
    return of ?? type
  }

  /** What whoever waits for a value of `type` gets. */
  async given(type: TsType): Promise<Type> {
    return this.read(await this.awaited(type))
  }

  /** The method or getter of a class of the app that `symbol` is. */
  async method(symbol: TsSymbol): Promise<Method | undefined> {
    const { Method, GetAccessor } = this.symbols
    if (!(symbol.flags & (Method | GetAccessor))) return undefined
    const node = await symbol.valueDeclaration?.resolve()
    const { parent } = node ?? {}
    if (!node || !parent || !this.is.isClassDeclaration(parent) || !parent.name) return undefined
    const file = node.getSourceFile()
    if (file.isDeclarationFile) return undefined
    const isStatic =
      this.is.isMethodDeclaration(node) &&
      node.modifiers?.some((one) => this.is.isStaticKeyword(one)) === true
    const is = symbol.flags & GetAccessor ? 'getter' : isStatic ? 'static' : 'method'
    return { file: file.fileName, of: parent.name.text, name: symbol.name.replace(/^.*#/, '#'), is }
  }

  /** What the function that `targets/classes.ts` makes of a method, a getter or the constructor at `at` takes and gives. */
  async ofClass(file: string, at: number): Promise<Signature | undefined> {
    const symbol = await this.checker.getSymbolAtPosition(file, at)
    if (
      !symbol ||
      !(symbol.flags & (this.symbols.Class | this.symbols.Method | this.symbols.GetAccessor))
    )
      return undefined
    const [type] = await this.checker.getTypeOfSymbol([symbol])
    if (!type) return undefined
    if (symbol.flags & this.symbols.Class) {
      const [make, other] = await type.getConstructSignatures()
      return make && !other ? this.signature(make) : undefined
    }
    const method = await this.method(symbol)
    const parent = (await symbol.valueDeclaration?.resolve())?.parent
    const name = parent && this.is.isClassDeclaration(parent) ? parent.name : undefined
    const of = name && (await this.checker.getSymbolAtLocation(name))
    if (!method || !of) return undefined
    const self = await this.read(await this.checker.getDeclaredTypeOfSymbol(of))
    if (method.is === 'getter')
      return { params: [self], contexts: new Map(), gives: await this.read(type), generic: [] }
    const [call, other] = await type.getCallSignatures()
    if (!call || other) return undefined
    const own = await this.signature(call)
    if (method.is === 'static') return own
    const contexts = new Map([...own.contexts].map(([i, part]) => [i + 1, part]))
    return { ...own, params: [self, ...own.params], contexts }
  }

  /** What a function gives. `answers`: its answers are no part of that. */
  private async dataOf(type: TsType, answers: boolean): Promise<Type> {
    if (!answers) return this.read(type)
    const left: TsType[] = []
    for (const part of type.isUnionType() ? await type.getTypes() : [type])
      if (!(await isAnswer(part))) left.push(part)
    const [one, other] = left
    if (!one) return nothing('undefined')
    return other ? this.union(left, []) : this.read(one)
  }

  async signature(of: TsSignature, answers = false): Promise<Signature> {
    const params = await this.checker.getTypeOfSymbol(await of.getParameters())
    const read = await Promise.all(params.map((type) => this.read(type)))
    return {
      params: read,
      contexts: new Map(
        params.flatMap(({ id }, i) => {
          const part = this.contexts.get(id)
          return part === undefined ? [] : [[i, part] as const]
        }),
      ),
      gives: await this.dataOf(await this.awaited(await of.getReturnType()), answers),
      generic: await Promise.all((await of.getTypeParameters()).map((type) => this.read(type))),
    }
  }
}

/** The type of what an object may hold and nothing reads there: a store is read by its name. */
const KEPT: Type = { is: 'function', params: [], gives: nothing('undefined'), closed: true }

const isPeek = ({ name }: { readonly name: string }): boolean => name === 'peek'

/** The type of what a file exports as its default. */
async function defaultOf(checker: Checker, file: string): Promise<TsType | undefined> {
  const module = await checker.getSymbolOfSourceFile(file)
  const symbol = [...((await module?.getExports()) ?? [])].find(([name]) => name === 'default')?.[1]
  const [type] = symbol ? await checker.getTypeOfSymbol([symbol]) : []
  return type
}

/** Whether `node` is a call of which nothing more is read: `DB.get(id)`, and not `DB.collection('users')` in front of it. */
const isWholeCall = (is: Compiler['is'], node: Node): boolean =>
  is.isCallExpression(node) &&
  !is.isPropertyAccessExpression(node.parent) &&
  !(is.isCallExpression(node.parent) && node.parent.expression === node)

/** What the checker says of one file. */
async function answers(
  program: Program,
  reader: Reader,
  file: string,
  {
    names,
    functions,
    unnamed,
    calls = [],
    claims = [],
    waits = [],
    members = [],
    answering = [],
  }: Questions,
  is: Compiler['is'],
  tokenAt: Compiler['tokenAt'],
): Promise<Types> {
  const { checker } = program.getProject()
  const isGeneric = async (type: TsType | undefined): Promise<boolean> =>
    ((await type?.getCallSignatures())?.[0]?.typeParameters?.length ?? 0) > 0
  const [ofNames, ofFunctions, wrong, ofDefault, generic] = await Promise.all([
    checker.getTypeAtPosition(file, names),
    checker.getTypeAtPosition(file, functions),
    program.getSemanticDiagnostics(file),
    unnamed === undefined ? undefined : defaultOf(checker, file),
    checker
      .getTypeAtPosition(
        file,
        calls.map(({ name }) => name),
      )
      .then((all) => Promise.all(all.map(isGeneric))),
  ])
  const types = new Map<number, Type>()
  const signals = new Set<number>()
  const ofSignals = new Set<number>()
  for (const [i, type] of ofNames.entries()) {
    const at = names[i]
    if (!type || at === undefined) continue
    types.set(at, await reader.read(await reader.declaredAs(type, file, at)))
    if (await reader.holds(type)) signals.add(at)
    if (await reader.holdsEach(type)) ofSignals.add(at)
  }
  const { methods, fields } = await membersAt(
    reader,
    await checker.getSymbolAtPosition(file, members),
    members,
    is,
  )
  const signatures = new Map<number, Signature>()
  const all = [
    ...ofFunctions.map((type, i) => [functions[i], type] as const),
    [unnamed, ofDefault] as const,
  ]
  for (const [at, type] of all) {
    if (at === undefined) continue
    const own = await reader.ofClass(file, at)
    if (own) signatures.set(at, own)
    const [signature, other] = type && !own ? await type.getCallSignatures() : []
    if (signature && !other)
      signatures.set(at, await reader.signature(signature, answering.includes(at)))
  }
  const given = new Map<number, readonly Type[]>()
  const asked = calls.filter((_, i) => generic[i])
  const tree =
    asked.length || claims.length || waits.length ? await program.getSourceFile(file) : undefined
  for (const { at, name } of tree ? asked : []) {
    let node = tree && tokenAt(tree, name)
    while (node && !is.isCallExpression(node) && !is.isJsxOpeningLikeElement(node))
      node = node.parent
    const signature = node && (await checker.getResolvedSignature(node))
    if (!signature) continue
    const found = await checker.getTypeArgumentsForResolvedSignature(signature)
    given.set(at, await Promise.all(found.map((type) => reader.read(type))))
  }
  for (const at of tree ? waits : []) {
    let node = tree && tokenAt(tree, at)
    while (
      node &&
      !is.isAwaitExpression(node) &&
      !is.isObjectBindingPattern(node) &&
      !is.isArrayBindingPattern(node) &&
      !isWholeCall(is, node)
    )
      node = node.parent
    if (node) types.set(at, await reader.given(await checker.getTypeAtLocation(node)))
  }
  const claimed = new Map<number, Claimed>()
  for (const at of tree ? claims : []) {
    let node = tree && tokenAt(tree, at)
    let said: { type: TypeNode; from: Expression } | undefined
    for (; node && !said; node = node.parent) {
      const { parent } = node
      if (is.isAsExpression(parent) && parent.type === node)
        said = { type: parent.type, from: parent.expression }
      else if (is.isVariableDeclaration(parent) && parent.type === node && parent.initializer)
        said = { type: parent.type, from: parent.initializer }
    }
    if (!said) continue
    const { type, from: expression } = said
    const says = await checker.getTypeFromTypeNode(type)
    const has = await checker.getNonNullableType(await checker.getTypeAtLocation(expression))
    const only = (await reader.fitsIn(has, says)) ? undefined : await writtenIn(checker, says)
    if (only?.length !== 0) claimed.set(at, { type: await reader.read(says), only })
    else if (await reader.isPlain(says))
      claimed.set(at, { type: await reader.read(says), only: undefined, long: true })
    else if (await reader.isFlat(await checker.getNonNullableType(says)))
      claimed.set(at, { type: await reader.read(says), only: undefined, fields: true })
  }
  return {
    at: (offset) => types.get(offset),
    claimed: (offset) => claimed.get(offset),
    given: (offset) => given.get(offset),
    method: (offset) => methods.get(offset),
    field: (offset) => fields.has(offset),
    holds: (offset) => signals.has(offset),
    holdsEach: (offset) => ofSignals.has(offset),
    signature: (offset) => signatures.get(offset),
    errors: wrong.map(({ pos, text }) => ({ start: pos, text })),
  }
}

/** Compiler options as TypeScript has them after it read a tsconfig, with what a type here has to be able to say. */
const STRICT = { strict: true, noUncheckedIndexedAccess: true, noEmit: true }

/** Asks the TypeScript of the app at `root` about its `files`, by their absolute path and with the text that is compiled. */
export async function askTypes(
  root: string,
  files: ReadonlyMap<string, Questions>,
  { functions = false }: { readonly functions?: boolean } = {},
): Promise<ReadonlyMap<string, Types>> {
  const { api, fs, is, tokenAt } = await compilerOf(root)
  const { serverFS } = fs
  const checker = new api.API({
    cwd: root,
    fs: {
      directoryExists: serverFS.useOS,
      fileExists: (name) => files.has(name) || serverFS.useOS,
      getAccessibleEntries: serverFS.useOS,
      readFile: (name) => files.get(name)?.source ?? serverFS.useOS,
      realpath: serverFS.useOS,
      stat: serverFS.useOS,
      writeFile: serverFS.error,
      removeFile: serverFS.error,
    },
  })
  try {
    const config = pathOf(root, TSCONFIG)
    const app = existsSync(config) ? await checker.parseConfigFile(config) : undefined
    const own = { target: api.ScriptTarget.ESNext, module: api.ModuleKind.Preserve }
    const program = await checker.createProgram(
      [...new Set([...(app?.fileNames ?? []), ...files.keys()])],
      // The compiler reads the JSX of every app, also of one whose tsconfig does not name it.
      { jsx: api.JsxEmit.Preserve, jsxImportSource: 'fyrqo', ...(app?.options ?? own), ...STRICT },
    )
    const reader = new Reader(
      program.getProject().checker,
      api.TypeFlags,
      api.SymbolFlags,
      api.ElementFlags,
      is,
      functions,
    )
    const out = new Map<string, Types>()
    for (const [file, questions] of files)
      out.set(file, await answers(program, reader, file, questions, is, tokenAt))
    return out
  } finally {
    await checker.close()
  }
}
