/**
 * Types from TypeScript's own checker, for a target that has to know them (RFC 0046). A build for Rust or JavaScript
 * never comes here. The app's `typescript` is used, so that what the build knows is what the editor shows; it is no
 * dependency of Fyrqo. The questions of a build go to it at once, before the code is walked.
 */

import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join as pathOf } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Checker, Program, Signature as TsSignature } from 'typescript/async'
import { TSCONFIG } from '#config/defaults'
import {
  join,
  listOf,
  MARKUP,
  NEVER,
  nothing,
  type RecordType,
  type Type,
  unclear,
} from './types.ts'

type TsType = Awaited<ReturnType<Checker['getStringType']>>

/** What the build has to know of a file: the types of the names at `names`, and of the functions named at `functions`. */
export interface Questions {
  readonly source: string
  readonly names: readonly number[]
  readonly functions: readonly number[]
  /** Where the file's default export begins when that is a function without a name. */
  readonly unnamed?: number | undefined
}

/** What a function takes and gives. */
export interface Signature {
  readonly params: readonly Type[]
  readonly gives: Type
  /** It has type parameters. */
  readonly generic: boolean
}

/** What the checker says of a file. */
export interface Types {
  /** The type of what the name at an offset holds there, or of the field with that name: narrowed by the code before. */
  at(offset: number): Type | undefined
  /** The function whose name is at an offset, or that begins there when it has none. */
  signature(offset: number): Signature | undefined
  /** What it finds wrong. Where it does, its types say nothing. */
  readonly errors: readonly { readonly start: number; readonly text: string }[]
}

/** The first version of TypeScript that answers questions the way `ask` puts them. */
const SINCE = '7.1'

interface Compiler {
  readonly api: typeof import('typescript/async')
  readonly fs: typeof import('typescript/fs')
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
    return { api: await load('typescript/async'), fs: await load('typescript/fs') }
  } catch {
    throw new Error(
      `This build has to know the types of your code, which takes TypeScript ${SINCE} or later. ${install}`,
    )
  }
}

/** Turns the checker's types into those of a target. */
class Reader {
  /** By the checker's number of a type. A record is there before its fields are, which may lead back to it. */
  private readonly known = new Map<number, Type>()
  private node: Promise<number | undefined> | undefined

  constructor(
    private readonly checker: Checker,
    private readonly flags: Compiler['api']['TypeFlags'],
    private readonly symbols: Compiler['api']['SymbolFlags'],
  ) {}

  async read(type: TsType): Promise<Type> {
    const known = this.known.get(type.id)
    if (known) return known
    const made = await this.make(type)
    this.known.set(type.id, made)
    return made
  }

  private async make(type: TsType): Promise<Type> {
    const { flags } = this
    const has = (flag: number): boolean => (type.flags & flag) !== 0
    if (type.isErrorType()) return unclear('a type that TypeScript does not find')
    if (has(flags.Any)) return unclear('`any`')
    if (has(flags.Unknown)) return unclear('`unknown`')
    if (has(flags.EnumLike)) return unclear('an enum')
    if (has(flags.StringLike)) return { is: 'text' }
    if (has(flags.NumberLike)) return { is: 'number' }
    if (has(flags.BooleanLike)) return { is: 'flag' }
    if (has(flags.VoidLike)) return nothing('undefined')
    if (has(flags.Null)) return nothing('null')
    if (has(flags.Never)) return NEVER
    if (type.isUnionType()) return this.union(await type.getTypes())
    if (type.isTypeParameter()) return unclear('a type parameter')
    if (type.isTupleType()) return unclear('a tuple')
    if (await this.checker.isArrayType(type)) {
      const [item] = type.isTypeReference() ? await this.checker.getTypeArguments(type) : []
      return item ? listOf(await this.read(item)) : unclear('a list of unknown items')
    }
    if (type.isObjectType() || type.isIntersectionType()) return this.record(type)
    return unclear('a type of TypeScript alone')
  }

  /** A union of texts is a text. One of different kinds is no type of a target. */
  private async union(types: readonly TsType[]): Promise<Type> {
    for (const type of types) if (await this.isNode(type)) return MARKUP
    let all: Type = NEVER
    for (const type of types) {
      const read = await this.read(type)
      if (read.is === 'unclear') return read
      const both = join(all, read)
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

  private async record(type: TsType): Promise<Type> {
    if ((await type.getCallSignatures()).length > 0) return unclear('a function')
    if ((await type.getIndexInfos()).length > 0) return unclear('an object used as a table')
    const properties = await type.getProperties()
    const { Method, Class } = this.symbols
    const symbol = await type.getSymbol()
    // Where the server draws an island, a signal is the value that it begins with.
    const holds = /^(Readonly)?Signal$/.test(symbol?.name ?? '') && properties.some(isPeek)
    const value = holds ? properties.find((p) => p.name === 'value') : undefined
    const [held] = value ? await this.checker.getTypeOfSymbol([value]) : []
    if (held) return this.read(held)
    // Before the fields are read: those of an element of a page lead to all of the browser.
    if ((symbol && symbol.flags & Class) || properties.some((p) => p.flags & Method))
      return unclear('an object with methods')
    if (symbol?.name === 'Error') return unclear('an error')
    const alias = (await type.getAliasSymbol()) ?? symbol
    const name = alias && /^[A-Za-z]\w*$/.test(alias.name) ? alias.name : undefined
    const record: RecordType = { is: 'record', name, fields: new Map() }
    this.known.set(type.id, record)
    const types = await this.checker.getTypeOfSymbol(properties)
    for (const [i, p] of properties.entries()) {
      const of = types[i]
      if (of) record.fields.set(p.name, await this.read(of))
    }
    return record
  }

  /** What a promise is of. An async function gives its value to who waits for it. */
  private async awaited(type: TsType): Promise<TsType> {
    if (!type.isTypeReference() || (await type.getSymbol())?.name !== 'Promise') return type
    const [of] = await this.checker.getTypeArguments(type)
    return of ?? type
  }

  async signature(of: TsSignature): Promise<Signature> {
    const params = await this.checker.getTypeOfSymbol(await of.getParameters())
    return {
      params: await Promise.all(params.map((type) => this.read(type))),
      gives: await this.read(await this.awaited(await of.getReturnType())),
      generic: (of.typeParameters?.length ?? 0) > 0,
    }
  }
}

const isPeek = ({ name }: { readonly name: string }): boolean => name === 'peek'

/** The type of what a file exports as its default. */
async function defaultOf(checker: Checker, file: string): Promise<TsType | undefined> {
  const module = await checker.getSymbolOfSourceFile(file)
  const symbol = [...((await module?.getExports()) ?? [])].find(([name]) => name === 'default')?.[1]
  const [type] = symbol ? await checker.getTypeOfSymbol([symbol]) : []
  return type
}

/** What the checker says of one file. */
async function answers(
  program: Program,
  reader: Reader,
  file: string,
  { names, functions, unnamed }: Questions,
): Promise<Types> {
  const { checker } = program.getProject()
  const [ofNames, ofFunctions, wrong, ofDefault] = await Promise.all([
    checker.getTypeAtPosition(file, names),
    checker.getTypeAtPosition(file, functions),
    program.getSemanticDiagnostics(file),
    unnamed === undefined ? undefined : defaultOf(checker, file),
  ])
  const types = new Map<number, Type>()
  for (const [i, type] of ofNames.entries()) {
    const at = names[i]
    if (type && at !== undefined) types.set(at, await reader.read(type))
  }
  const signatures = new Map<number, Signature>()
  const all = [
    ...ofFunctions.map((type, i) => [functions[i], type] as const),
    [unnamed, ofDefault] as const,
  ]
  for (const [at, type] of all) {
    const [signature, other] = type ? await type.getCallSignatures() : []
    if (signature && !other && at !== undefined)
      signatures.set(at, await reader.signature(signature))
  }
  return {
    at: (offset) => types.get(offset),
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
): Promise<ReadonlyMap<string, Types>> {
  const { api, fs } = await compilerOf(root)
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
    const reader = new Reader(program.getProject().checker, api.TypeFlags, api.SymbolFlags)
    const out = new Map<string, Types>()
    for (const [file, questions] of files)
      out.set(file, await answers(program, reader, file, questions))
    return out
  } finally {
    await checker.close()
  }
}
