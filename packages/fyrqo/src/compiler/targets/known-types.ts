/** The types of the web platform and of Fyrqo that the checker knows by what they have. */
import type { TsSymbol, TsType } from './checker.ts'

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
