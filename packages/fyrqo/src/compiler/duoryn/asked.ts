/** The files of an app that have hooks, read for the compiler: `src/hooks.ts`, and those on the way to a route. */

import { PortableError } from '../targets/errors.ts'
import type { Refusal } from '../targets/rule.ts'
import { type HookOf, hooksIn, isLast, methodHooks } from './hooks.ts'
import type { Files, Source } from './links.ts'
import type { Asks, HookFile } from './server-text.ts'

/** The hooks of a file, or why one of them is no function of the app. */
export function hooksOf(
  files: Files,
  { file, text, lists, method }: HookFile,
): HookOf[] | PortableError {
  const source = files.read(file, text)
  try {
    const refuse = (refusal: Refusal, at: number, of: Source): never => {
      throw new PortableError(refusal, of.file, of.text, at)
    }
    const hooks = lists.flatMap((list) =>
      method ? methodHooks(source, list, method, refuse) : hooksIn(source, list, refuse),
    )
    // Those before the route first: what they give is known when the code that reads it is written.
    return [false, true].flatMap((last) => hooks.filter(({ list }) => isLast(list) === last))
  } catch (error) {
    if (error instanceof PortableError) return error
    throw error
  }
}

/** The hooks on the way to each route, or why it has none that are known, by the route's file. */
export function askedOf(
  files: Files,
  routes: Asks['asked'] = new Map(),
): { asked: Map<string, HookOf[]>; closed: Map<string, PortableError> } {
  const asked = new Map<string, HookOf[]>()
  const closed = new Map<string, PortableError>()
  const read = new Map<string, HookOf[] | PortableError>()
  for (const [route, all] of routes)
    for (const one of all) {
      const key = `${one.method ?? ''} ${one.file}`
      const hooks = read.get(key) ?? hooksOf(files, one)
      read.set(key, hooks)
      if (hooks instanceof PortableError) closed.set(route, closed.get(route) ?? hooks)
      else asked.set(route, [...(asked.get(route) ?? []), ...hooks])
    }
  return { asked, closed }
}
