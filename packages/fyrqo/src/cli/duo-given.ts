/** What the app's JavaScript tells a server in Duoryn about constants that only JavaScript can work out (`given.ts`). */
import type { GivenConstant } from '#compiler/duoryn'
import { scriptJson } from '#config/text'

/** Adds to the code of a module of the app what says each of its constants in `given`, by the place in the list. */
export function sayingGiven(
  given: readonly GivenConstant[],
): (file: string, code: string) => string {
  const lines = new Map<string, string>()
  for (const [at, { file, name, fields }] of given.entries()) {
    const value = [name, ...fields.map((field) => `[${scriptJson(field)}]`)].join('')
    const line = `(globalThis[Symbol.for('fyrqo.given')] ??= new Map()).set('${at}', () => ${value});\n`
    lines.set(file, (lines.get(file) ?? '') + line)
  }
  return (file, code) => {
    const more = lines.get(file)
    return more ? `${code}\n;${more}` : code
  }
}
