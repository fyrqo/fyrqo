/** The `.duo` functions of an app, as the compiled server calls them. */
import {
  type DuoCallable,
  FLAG,
  listOf,
  NUMBER,
  PLAIN,
  TEXT,
  type Type,
  text,
} from '#compiler/duoryn'
import type { DuoOutput } from './duo-compiler.ts'

export type Json = Record<string, unknown>

/** What `.duo` types are to JavaScript, in the trial: whole numbers, numbers, texts, flags and lists of them. */
function typeOf(duo: string): Type | undefined {
  const item = /^List<(.+)>$/.exec(duo)?.[1]
  if (item) {
    const of = typeOf(item)
    return of && listOf(of)
  }
  if (duo === 'Int' || duo === 'Float') return NUMBER
  return duo === 'Text' ? TEXT : duo === 'Bool' ? FLAG : undefined
}

/** `value` of JavaScript's type as the `.duo` type, which may fail. */
function into(value: string, duo: string, name: string): string {
  if (duo === 'Int') return `wholeNumber(${value}, ${text(name)})?`
  const item = /^List<(.+)>$/.exec(duo)?.[1]
  return item && /\bInt\b/.test(item) ? `${value}.map(i => ${into('i', item, name)})` : value
}

/** The other way. */
function out(value: string, duo: string): string {
  if (duo === 'Int') return `toFloat(${value})`
  const item = /^List<(.+)>$/.exec(duo)?.[1]
  return item && /\bInt\b/.test(item) ? `${value}.map(i => ${out('i', item)})` : value
}

/** The functions of `.duo` files that endpoints can call, and the code of what calls them. */
export function callables(files: readonly DuoOutput[]): { all: DuoCallable[]; code: string[] } {
  const all: DuoCallable[] = []
  const code: string[] = []
  for (const [m, file] of files.entries())
    for (const fn of file.functions) {
      const result = /^Result<(.+)>$/.exec(fn.result)?.[1] ?? fn.result
      const [params, gives] = [fn.takes.map(typeOf), typeOf(result)]
      const known = params.flatMap((type) => type ?? [])
      if (!gives || known.length < params.length) continue
      const name = `d${m}_${fn.name}`
      const given = fn.takes.map((duo, i) => into(`a${i}`, duo, fn.parameters[i] ?? '')).join(', ')
      const types = known.map((type, i) => `a${i}: ${jsType(type)}`).join(', ')
      const effects = fn.needs.length > 0
      const uses = effects ? ` uses ${[...new Set([...fn.needs, 'workspace'])].join(', ')}` : ''
      const call = `m${m}.${fn.name}(${given})`
      const body =
        fn.gives === 'result'
          ? `match ${call} { Ok(value) { return Ok(${out('value', result)}) } Err(reason) { return Err(${text(PLAIN)} + reason) } }`
          : `return Ok(${out(call, result)})`
      code.push(
        `private fn ${name}(${types}) -> Result<${jsType(gives)}>${uses} { ${effects ? 'doesOnce() ' : ''}${body} }`,
      )
      all.push({ name, params: known, gives, effects, from: `duo:${file.name}`, exported: fn.name })
    }
  return { all, code }
}

const jsType = (type: Type): string =>
  type.is === 'list'
    ? `List<${jsType(type.of)}>`
    : type.is === 'number'
      ? 'Float'
      : type.is === 'flag'
        ? 'Bool'
        : 'Text'
