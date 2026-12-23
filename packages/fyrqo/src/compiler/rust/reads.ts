/**
 * Whether code only reads: it makes a value from others, and nothing else notices that it ran. `console.log(…)` writes
 * nothing on the Rust runtime, so an argument of this kind may be left out there, also one Rust can't run
 * (`new Date()`). One that calls a function of the app, awaits or assigns may not.
 */
import { type AnyNode, asNode, unwrapTs } from '../ast.ts'
import { COPYING, READING, WRITING } from '../effects.ts'
import { callOf, isActing, walkCode } from '../module-parts.ts'
import { nameOf } from '../routes.ts'

/** What a name stands for: code of the app, a package, or neither: a global. */
export type Origin = 'app' | 'package' | undefined

const words = (text: string): ReadonlySet<string> => new Set(text.split(' '))
const FUNCTIONS = words(
  'Array BigInt Boolean Date Error Map Number Object RangeError RegExp Set String Symbol TypeError URL URLSearchParams WeakMap atob btoa decodeURI decodeURIComponent encodeURI encodeURIComponent isFinite isNaN parseFloat parseInt structuredClone',
)
const NAMESPACES = words('Array BigInt Date Intl JSON Math Number Object String Symbol performance')
const METHODS = words(
  'charAt charCodeAt codePointAt endsWith exec format formatRange formatToParts lastIndexOf localeCompare match matchAll normalize padEnd padStart repeat replace replaceAll resolvedOptions search select split startsWith substr substring test trim trimEnd trimStart valueOf',
)
/** Methods that call what they are given: `xs.map(count)` runs a function of the app. */
const CALLING = words(
  'catch every filter finally find findIndex findLast findLastIndex flatMap forEach map reduce reduceRight some then toSorted',
)
/** `toFixed`, `toISOString`; `getTime`, `getUTCDay` of a date. */
const FORMATTING =
  /^(to[A-Z]\w*|get(UTC)?(Date|Day|FullYear|Hours|Milliseconds|Minutes|Month|Seconds|Time|TimezoneOffset|Year))$/

/** Whether calling the method `name` only reads. */
const reads = (name: string): boolean =>
  READING.has(name) || COPYING.has(name) || METHODS.has(name) || FORMATTING.test(name)

/** Whether a call only reads. `origin`: where a name comes from; `bound`: the names of the code around the call. */
function readingCall(
  { callee, args }: { callee: AnyNode; args: readonly AnyNode[] },
  origin: (name: string) => Origin,
  bound: ReadonlySet<string>,
): boolean {
  const ofApp = (n: string): boolean => bound.has(n) || origin(n) === 'app'
  const name = nameOf(callee)
  if (name !== undefined) {
    if (bound.has(name)) return false
    const from = origin(name)
    return from === 'package' || (from === undefined && FUNCTIONS.has(name))
  }
  if (callee.type !== 'MemberExpression') return false
  const method = callee.computed ? undefined : nameOf(callee.property)
  const object = asNode(callee.object)
  const root = object && nameOf(unwrapTs(object))
  if (!method || !object) return false
  if (CALLING.has(method) && args.map(nameOf).some((n) => n !== undefined && ofApp(n))) return false
  if (root === undefined || ofApp(root)) return reads(method)
  if (origin(root) === 'package') return true
  if (root === 'console') return false
  if (root === 'Object') return !WRITING.has(method)
  if (root === 'crypto') return method === 'randomUUID'
  if (root === 'process') return /^(cpuUsage|cwd|hrtime|memoryUsage|uptime)$/.test(method)
  return NAMESPACES.has(root) ? true : reads(method)
}

/** Whether running `node` only reads. `origin`: where a name that is not bound inside `node` comes from. */
export function onlyReads(node: AnyNode, origin: (name: string) => Origin): boolean {
  let only = true
  walkCode(node, (n, bound) => {
    if (!only) return false
    if (isActing(n) || /^(Await|Yield)Expression$/.test(n.type)) {
      only = false
      return false
    }
    const call = callOf(n)
    if (call && !readingCall(call, origin, bound)) only = false
    return only ? undefined : false
  })
  return only
}

/** Whether `node` is a call of `console` that prints what only reads: nothing is left to run. */
export function printsOnly(node: AnyNode, origin: (name: string) => Origin): boolean {
  const call = node.type === 'CallExpression' ? callOf(node) : undefined
  const { callee, args } = call ?? { callee: undefined, args: [] }
  if (callee?.type !== 'MemberExpression') return false
  const object = asNode(callee.object)
  if (!object || nameOf(unwrapTs(object)) !== 'console' || origin('console') !== undefined)
    return false
  return args.every((a) => onlyReads(a, origin))
}
