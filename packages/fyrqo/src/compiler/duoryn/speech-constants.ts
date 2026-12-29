/**
 * Constants of a file that say something in the language of the request. JavaScript has a getter in the place of a text in
 * an object, and has worked out everything else when the server starts, in the language of the code.
 */

import { namesIn } from '../rust/nodes.ts'
import type { RecordPart, Value } from '../targets/form.ts'
import { isFound, linkOf, type Source } from './links.ts'

/** Where the functions for texts come from: an app takes them of the first, and the compiler writes the second. */
export const SPEECH_FROM: ReadonlySet<string> = new Set(['fyrqo/i18n', 'fyrqo:speech'])

/** Whether something of `value` is worked out in the language of the code. `speaks`: whether a part of it says anything. */
export function isFixed(value: Value, speaks: (part: unknown) => boolean): boolean {
  if (!speaks(value)) return false
  const inPart = (part: RecordPart): boolean =>
    'fields' in part ? part.fields.some((one) => isFixed(one.value, speaks)) : speaks(part)
  switch (value.op) {
    case 'spoken':
      return value.way !== 'text'
    case 'name':
    case 'function':
      return false
    case 'claimed':
    case 'sure':
      return isFixed(value.value, speaks)
    case 'list':
      return value.items.some((item) => isFixed(item.value, speaks))
    case 'record':
      return value.parts.some(inPart)
    default:
      return true
  }
}

/** Whether the code of the constant `name` in `source`, or something that it names, says anything. */
export function saysIn(source: Source, name: string, seen = new Set<string>()): boolean {
  const key = `${source.file} ${name}`
  if (seen.has(key)) return false
  seen.add(key)
  const { constants, functions, imports } = source.scan
  const node = constants.get(name)?.node ?? functions.get(name)?.node
  if (!node) return false
  return [...namesIn(node)].some((used) => {
    const taken = imports.get(used)
    if (!taken) return saysIn(source, used, seen)
    if (SPEECH_FROM.has(taken.source)) return taken.imported !== 'message'
    const link = linkOf(source, used)
    return link !== undefined && isFound(link) && saysIn(link.in, link.name, seen)
  })
}
