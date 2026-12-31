/**
 * Which constants no other name ever stands for. Of a constant that code only reads, as `paths[name]` does, nobody else
 * gets the object itself: it can change only where its name stands, whatever other code does to objects of the same look.
 * What is in it may still be given away.
 */

import { realpathSync } from 'node:fs'
import { type AnyNode, asNode, asNodes, unwrapTs } from '../ast.ts'
import type { Source } from './links.ts'

/** The methods that give neither the list, `Map` or `Set` itself nor hand it to a function. */
const READS =
  /^(at|concat|entries|get|has|includes|indexOf|join|keys|lastIndexOf|slice|toReversed|toSpliced|values|with)$/
/** Those that hand it to their function too, as the last of so many values. */
const HANDS: ReadonlyMap<string, number> = new Map([
  ...[
    'every',
    'filter',
    'find',
    'findIndex',
    'findLast',
    'findLastIndex',
    'flatMap',
    'forEach',
    'map',
    'some',
  ].map((name) => [name, 3] as const),
  ['reduce', 4],
  ['reduceRight', 4],
])
/** The functions that only read the object that they are given. */
const LOOKS = /^(entries|keys|values|hasOwn)$/

const nameIn = (node: unknown): unknown => asNode(node)?.name

/** Whether a function that is written in the call can't get the last of so many values. */
function takesFewer(fn: AnyNode | undefined, last: number): boolean {
  if (fn?.type !== 'ArrowFunctionExpression') return false
  const params = asNodes(fn.params)
  return params.length < last && params.every(({ type }) => type !== 'RestElement')
}

/** The nodes in `node` that name an object and don't hand it on. */
export function readsIn(node: AnyNode, called: ReadonlySet<unknown>): unknown[] {
  switch (node.type) {
    case 'VariableDeclarator':
      return [node.id]
    case 'ImportSpecifier':
    case 'ImportDefaultSpecifier':
    case 'ExportSpecifier':
      return [node.local, node.imported, node.exported]
    // What an export is outside is looked for in the files that import it.
    case 'ExportDefaultDeclaration':
      return [node.declaration]
    case 'TSTypeQuery':
      return [node.exprName]
    case 'TSQualifiedName':
      return [node.left, node.right]
    case 'TSTypeReference':
      return [node.typeName]
    case 'Property':
      return node.computed === true || node.shorthand === true ? [] : [node.key]
    case 'SpreadElement':
      return [part(node.argument)]
    case 'ForOfStatement':
    case 'ForInStatement':
      return [part(node.right)]
    case 'BinaryExpression':
      return [part(node.left), part(node.right)]
    case 'MemberExpression': {
      const property = node.computed === true ? [] : [node.property]
      // A method has the object as its `this`.
      return called.has(node) ? property : [part(node.object), ...property]
    }
    case 'CallExpression':
      return ofCall(node)
    default:
      return []
  }
}

const part = (node: unknown): unknown => {
  const found = asNode(node)
  return found && unwrapTs(found)
}

function ofCall(call: AnyNode): unknown[] {
  const callee = asNode(call.callee)
  if (callee?.type !== 'MemberExpression' || callee.computed === true) return []
  const method = String(nameIn(callee.property))
  const args = asNodes(call.arguments)
  if (nameIn(callee.object) === 'Object' && LOOKS.test(method)) return [part(args[0])]
  const last = HANDS.get(method)
  const isRead = last === undefined ? READS.test(method) : takesFewer(args[0], last)
  return isRead ? [part(callee.object)] : []
}

const realOf = (file: string): string => {
  try {
    return realpathSync(file)
  } catch {
    return file
  }
}

/** A file that takes `imported` of another one, as `local` in itself or as `outside` for others. */
interface Taker {
  readonly in: Source
  /** `undefined`: all of it, as one object. */
  readonly imported: string | undefined
  readonly local?: string
  /** Its name for others. With `imported` left out, all names stay as they are. */
  readonly outside?: string
  readonly every?: true
}

/** The constants of an app that stand alone. */
export class Held {
  private readonly takers = new Map<string, Taker[]>()
  private readonly known = new Map<string, boolean>()

  constructor(sources: readonly Source[]) {
    for (const source of sources) {
      const { imports, passed, all } = source.scan
      for (const [local, taken] of imports)
        this.takes(taken.source, { in: source, imported: taken.imported, local })
      for (const [outside, taken] of passed)
        this.takes(taken.source, { in: source, imported: taken.imported, outside })
      for (const from of all) this.takes(from, { in: source, imported: undefined, every: true })
      for (const from of source.changes.loads) this.takes(from, { in: source, imported: undefined })
    }
  }

  private takes(from: string, taker: Taker): void {
    const to = taker.in.resolves(from)
    // Of what is not found nobody knows what it takes.
    const file = to === undefined ? (from.startsWith('.') ? '' : undefined) : realOf(to)
    if (file !== undefined) this.takers.set(file, [...(this.takers.get(file) ?? []), taker])
  }

  /** Whether the object that `name` at the top of `source` is has no other name anywhere. */
  has(source: Source, name: string): boolean {
    const key = `${source.file}\n${name}`
    const known = this.known.get(key)
    if (known !== undefined) return known
    // Two files that take all of each other.
    this.known.set(key, true)
    const is = !this.takers.has('') && this.isHeld(source, name, new Set())
    this.known.set(key, is)
    return is
  }

  private isHeld(source: Source, name: string, seen: Set<string>): boolean {
    if (source.changes.isHandedOn(name)) return false
    return [...source.scan.exports].every(
      ([outside, local]) => local !== name || this.isHeldAs(source, outside, seen),
    )
  }

  private isHeldAs(source: Source, outside: string, seen: Set<string>): boolean {
    const key = `${source.file}\n${outside}`
    if (seen.has(key)) return true
    seen.add(key)
    // Data and images are read as a file with their constant (`Files.data`).
    const files = [source.file, source.file.replace(/\.ts$/, '')].map(realOf)
    return files
      .flatMap((file) => this.takers.get(file) ?? [])
      .every((taker) => {
        if (taker.every) return this.isHeldAs(taker.in, outside, seen)
        if (taker.imported === undefined) return false
        if (taker.imported !== outside) return true
        if (taker.local !== undefined) return this.isHeld(taker.in, taker.local, seen)
        return this.isHeldAs(taker.in, taker.outside ?? outside, seen)
      })
  }
}
