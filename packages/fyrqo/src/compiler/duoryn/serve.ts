/** Compiles the endpoints, pages and hooks of an app for a server in Duoryn. */

import { join } from 'node:path'
import { askTypes } from '../targets/checker.ts'
import { methodName } from '../targets/classes.ts'
import { PortableError } from '../targets/errors.ts'
import { askedOf, hooksOf } from './asked.ts'
import { Files } from './links.ts'
import { App, type Typed, UNKNOWN } from './module.ts'
import { openNatives } from './natives.ts'
import { markPromises } from './promises.ts'
import { questionsOf } from './scan.ts'
import {
  type Asks,
  type DuoCallable,
  NO_SERVER,
  type Pages,
  type ServerText,
} from './server-text.ts'
import { SESSION_PROBE, SESSION_QUESTION } from './session.ts'
import { SPEECH_DECLARED, SPEECH_TYPES } from './speech.ts'

const DUO = 'duo:'

/**
 * The endpoints of the route `files` of the app at `root`, given with their text, and its `pages`, that have a Duoryn
 * form. `callables`: the functions of the `.duo` files with these names, which these or what they import from the app
 * call.
 */
export async function duorynServer(
  root: string,
  files: ReadonlyMap<string, string>,
  callables: (names: readonly string[]) => Promise<readonly DuoCallable[]>,
  pages: Pages = { files: new Map(), routes: [] },
  asks: Asks = {},
): Promise<ServerText> {
  const texts = [...pages.files].map(([file, { text }]) => [file, text] as const)
  const all = new Files(root, new Map([...files, ...texts]), asks.speech?.localized, asks.images)
  const wanted = [...files].map(([file, text]) => all.read(file, text))
  const hooks = asks.hooks ? hooksOf(all, asks.hooks) : []
  if (hooks instanceof PortableError) return { ...NO_SERVER, around: [hooks] }
  const { asked, closed } = askedOf(all, asks.asked)
  const shown = new Map(texts.map(([file, text]) => [file, all.read(file, text)]))
  const bound = asks.natives && (await openNatives(all, asks.natives))
  const sources = all.sources()
  markPromises(sources, bound?.natives, bound?.inEnv)
  const probe = join(root, SESSION_PROBE)
  const types = await askTypes(
    root,
    new Map([
      ...sources.map((of) => [of.file, questionsOf(of.text, of.scan, of.changes.offsets)] as const),
      ...(asks.session ? [[probe, SESSION_QUESTION] as const] : []),
      ...(asks.speech?.localized ? [[join(root, SPEECH_TYPES), SPEECH_DECLARED] as const] : []),
    ]),
    { functions: true },
  )
  markPromises(sources, bound?.natives, bound?.inEnv, (source, at) => {
    const method = types.get(source.file)?.method(at)
    const of = method && sources.find(({ file }) => file === method.file)
    return of && { in: of, name: methodName(method.of, method.name) }
  })
  const pathOf = (from: string, name: string): string => `duo ${from} ${name}`
  const named = sources.flatMap(({ scan }) => [...scan.imports.values()].map((i) => i.source))
  const names = new Set(
    named.flatMap((name) => (name.startsWith(DUO) ? name.slice(DUO.length) : [])),
  )
  const callable = names.size ? await callables([...names].sort()) : []
  const duo = new Map(callable.map((fn) => [pathOf(fn.from, fn.exported), fn] as const))
  const typed = sources.map((source): Typed => [source, types.get(source.file) ?? UNKNOWN])
  const open = wanted.filter(({ file }) => !closed.has(file))
  const app = new App(root, typed, [], 'duoryn', duo, {
    files: new Set(open),
    asked,
    pages: pages.files,
    hooks,
    urls: pages.urls ?? (() => undefined),
    asks,
    ...bound,
    session: types.get(probe)?.at(0),
    duo: (from, name) => {
      const path = pathOf(from, name)
      const fn = duo.get(path)
      return fn && { path, params: fn.params.length }
    },
  })
  const routes = pages.routes.flatMap(({ page, layouts }) => {
    if (closed.has(page)) return []
    const [own, ...around] = [page, ...layouts].flatMap((file) => shown.get(file) ?? [])
    return own ? [{ page: own, layouts: around }] : []
  })
  const made = app.server(open, routes)
  return { ...made, closed: new Map([...closed, ...(made.closed ?? [])]) }
}
