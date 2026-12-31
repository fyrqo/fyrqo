/** Which constants of an app are objects that a package has in Duoryn as well: `export const DB = database<Schema>()`. */

import { isAbsolute } from 'node:path'
import { unwrapTs } from '../ast.ts'
import type { Node } from '../rust/emit.ts'
import { type BoundObject, type EnvBound, type Part, partNamed } from '../rust/typed-bound.ts'
import { PortableError } from '../targets/errors.ts'
import type { Value } from '../targets/form.ts'
import { exportedAs, type Files, type Found, isFound, linkOf, type Source } from './links.ts'
import type { NativeSource, Natives } from './server-text.ts'

/** A text, number or flag that is written where it is used. */
function writtenValue(node: Node): Value | undefined {
  const { value } = unwrapTs(node)
  if (typeof value === 'string') return { op: 'text', value }
  if (typeof value === 'number') return { op: 'number', value }
  return typeof value === 'boolean' ? { op: 'boolean', value } : undefined
}

/** What the name `found` stands for, when that is such an object or a part of one. */
export function partIn(
  natives: Natives,
  { in: source, name }: Found,
  seen: ReadonlySet<string> = new Set(),
): Part | undefined {
  const key = `${source.file}\n${name}`
  if (seen.has(key)) return undefined
  const next = new Set([...seen, key])
  const named = (local: string): Part | undefined => {
    const taken = source.scan.imports.get(local)
    if (!taken) return partIn(natives, { in: source, name: local }, next)
    const of = taken.imported && natives.taken(taken.source, taken.imported)
    if (of) return { of, path: '', args: [] }
    const link = linkOf(source, local)
    return link && isFound(link) ? partIn(natives, link, next) : undefined
  }
  const partOf = (node: Node): Part | undefined => {
    const e = unwrapTs(node)
    if (e.type === 'Identifier') return named(e.name)
    if (e.type === 'MemberExpression' && !e.computed && !e.optional)
      return partNamed(partOf(e.object), String(e.property.name))
    if (e.type !== 'CallExpression' || e.optional) return undefined
    const callee = unwrapTs(e.callee)
    if (callee.type === 'Identifier') return e.arguments.length ? undefined : named(callee.name)
    if (callee.type !== 'MemberExpression' || callee.computed || callee.optional) return undefined
    const on = partOf(callee.object)
    if (!on || (on.path && !on.of.parts.has(on.path))) return undefined
    const path = on.path ? `${on.path}.${callee.property.name}` : String(callee.property.name)
    const given: Node[] = e.arguments
    const args = given.flatMap((arg) => writtenValue(arg) ?? [])
    if (!on.of.parts.has(path) || args.length < given.length) return undefined
    return { of: on.of, path, args: [...on.args, args] }
  }
  const node = source.scan.constants.get(name)?.node
  return node && partOf(node)
}

/** Reads the files of the app that `bindings` names, and compiles what the packages have that any file imports. */
export async function openNatives(
  all: Files,
  { env, text, open }: NativeSource,
): Promise<{ natives: Natives; inEnv: EnvBound }> {
  const files = new Map<string, Source>()
  for (const [name, module] of env) {
    if (!isAbsolute(module) || !/\.tsx?$/.test(module)) continue
    try {
      files.set(name, all.read(module, text(module)))
    } catch (error) {
      if (!(error instanceof PortableError)) throw error
    }
  }
  const imports = all
    .sources()
    .flatMap(({ scan }) => [
      ...[...scan.imports.values()].map(({ source }) => source),
      ...[...scan.passed.values()].map(({ source }) => source),
    ])
  const packages = [...env.values(), ...imports].filter((spec) => /^[@\w]/.test(spec))
  const natives = await open([...new Set(packages)])
  const known = new Map<string, BoundObject | 'stays'>()
  for (const [name, module] of env) {
    const file = files.get(name)
    const link = file && exportedAs(file, name)
    const part = link && isFound(link) ? partIn(natives, link) : undefined
    const passed = file?.scan.passed.get(name)
    const from = file ? passed?.source : module
    const taken = from && natives.taken(from, passed?.imported ?? name)
    known.set(name, taken || (part?.path === '' ? part.of : 'stays'))
  }
  return { natives, inEnv: (name) => known.get(name) }
}
