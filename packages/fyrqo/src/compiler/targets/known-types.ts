/** The types of the web platform and of Fyrqo that the checker knows by what they have. */
import type { Checker } from 'typescript/async'
import type { Method, TsSymbol, TsType } from './checker.ts'
import { isMethod } from './methods.ts'

type Is = typeof import('typescript/ast/is')

/** Whether it is the type `name`, which has the member `has`. */
async function isNamed(type: TsType, name: string, has: string): Promise<boolean> {
  if (!type.isObjectType() || (await type.getSymbol())?.name !== name) return false
  return (await type.getProperties()).some((p) => p.name === has)
}

export const isFile = (type: TsType): Promise<boolean> => isNamed(type, 'File', 'lastModified')

/** Of `redirect()`, or of `error()` and `notFound()`. */
export const isAnswer = async (type: TsType): Promise<boolean> =>
  (await isNamed(type, 'Response', 'bodyUsed')) || (await isNamed(type, 'HttpError', 'status'))

/** Whether a class has its code in a file that is compiled. */
export const isOfApp = async (symbol: TsSymbol): Promise<boolean> => {
  const node = await symbol.valueDeclaration?.resolve()
  return node !== undefined && !node.getSourceFile().isDeclarationFile
}

/** What every `Response` has, also one whose type says what is in it. */
export const ANSWER_MEMBERS = ['status', 'ok', 'headers', 'arrayBuffer']

/** What every context of a request has. */
export const CONTEXT_MEMBERS = ['params', 'url', 'request', 'cookies', 'setHeader']

/** What every store has. */
export const STORE_MEMBERS = ['$id', '$snapshot', '$subscribe']

/** The parts of a context that are no values for a program: what a function does with one, it does with the context. */
const PARTS: Readonly<Record<string, readonly [part: string, ...members: string[]]>> = {
  Request: ['request', 'headers', 'method', 'formData'],
  Cookies: ['cookies', 'get', 'getAll', 'set', 'delete'],
  Session: ['session', 'isNew', 'regenerate', 'authAge'],
}

/** The part of a context that a type is, by its name and what it has. */
export function partOfContext(
  name = '',
  properties: readonly { readonly name: string }[],
): string | undefined {
  const [part, ...members] = (Object.hasOwn(PARTS, name) && PARTS[name]) || []
  return members.every((one) => properties.some((p) => p.name === one)) ? part : undefined
}

/** The texts or numbers that a type or the items of a list are one of. None: it says something else. */
export async function writtenIn(
  checker: Checker,
  type: TsType,
): Promise<readonly (string | number)[]> {
  const of = await checker.getNonNullableType(type)
  const isList = await checker.isArrayType(of)
  const [item] = isList && of.isTypeReference() ? await checker.getTypeArguments(of) : [of]
  const all = item?.isUnionType() ? await item.getTypes() : item ? [item] : []
  const written = all.flatMap((one) =>
    one.isStringLiteralType() || one.isNumberLiteralType() ? [one.value] : [],
  )
  return written.length === all.length ? written : []
}

/** The texts that the keys of `value[key]` are one of, by where each key begins. */
export async function keysAt(
  checker: Checker,
  file: string,
  keys: readonly { readonly at: number; readonly name: number }[],
): Promise<ReadonlyMap<number, readonly string[]>> {
  const types = await checker.getTypeAtPosition(
    file,
    keys.map(({ name }) => name),
  )
  const found = new Map<number, readonly string[]>()
  for (const [i, type] of types.entries()) {
    const at = keys[i]?.at
    const written = type ? await writtenIn(checker, type) : []
    if (at !== undefined && written.length) found.set(at, written.map(String))
  }
  return found
}

/** Names that a list, a text, a `Map` or a form have for methods. */
const isCallable = (name: string): boolean =>
  isMethod(name) || /^(get|getAll|has|set|add|delete|append|clear|text|json)$/.test(name)

/** Whether each is a member of an object or of its type in a file of the app, `{ find(id) { … } }`, and not of a class. */
export async function areFields(is: Is, members: readonly TsSymbol[]): Promise<boolean> {
  for (const one of members) {
    const node = await one.valueDeclaration?.resolve()
    if (!node || node.getSourceFile().isDeclarationFile) return false
    const { parent } = node
    const isObject = is.isObjectLiteralExpression(parent) || is.isTypeLiteralNode(parent)
    if (!isObject && !is.isInterfaceDeclaration(parent)) return false
  }
  return true
}

/** The methods of classes among the `symbols` at the offsets `members`, and the fields of objects of the app. */
export async function membersAt(
  reader: { method(symbol: TsSymbol): Promise<Method | undefined> },
  symbols: readonly (TsSymbol | undefined)[],
  members: readonly number[],
  is: Is,
): Promise<{ methods: Map<number, Method>; fields: Set<number> }> {
  const methods = new Map<number, Method>()
  const fields = new Set<number>()
  for (const [i, symbol] of symbols.entries()) {
    const at = members[i]
    if (at === undefined || !symbol) continue
    const method = await reader.method(symbol)
    if (method) methods.set(at, method)
    if (isCallable(symbol.name) && (await areFields(is, [symbol]))) fields.add(at)
  }
  return { methods, fields }
}
