/**
 * Bytes, for a target with types: `new TextEncoder().encode(text)`, `crypto.subtle.digest('SHA-256', bytes)`, and the
 * same from Node's own module, `createHash('sha256').update(text).digest('hex')`.
 */
import { type AnyNode, asNode, asNodes, unwrapTs } from '../ast.ts'
import { nameOf } from '../routes.ts'
import type { Value } from '../targets/form.ts'
import type { Hash } from '../targets/web.ts'
import type { Emitter, Node, Scope } from './emit.ts'
import { literal } from './nodes.ts'

type Bytes = Extract<Value, { op: 'bytes' }>
type BytesEmitter = Pick<Emitter, 'args' | 'arity' | 'value'>

/** Node's own module, which Bun and Deno have too. */
export const CRYPTO = /^(node:)?crypto$/

const HASHES: ReadonlyMap<string, Hash> = new Map([
  ['sha1', 1],
  ['sha256', 256],
  ['sha512', 512],
])

const textIn = (node: unknown): string | undefined => {
  const at = asNode(node)
  const value = at && literal(unwrapTs(at))?.value
  return typeof value === 'string' ? value : undefined
}

/** The value of `name` in the object literal `node`. */
function fieldIn(node: unknown, name: string): AnyNode | undefined {
  const at = asNode(node)
  const object = at && unwrapTs(at)
  if (object?.type !== 'ObjectExpression') return undefined
  return asNode(asNodes(object.properties).find(({ key }) => nameOf(key) === name)?.value)
}

/** `'SHA-256'` and `{ name: 'SHA-256' }` */
const webHash = (node: unknown): Hash | undefined => {
  const name = textIn(node) ?? textIn(fieldIn(node, 'name'))
  return name && /^sha-/i.test(name)
    ? HASHES.get(name.toLowerCase().split('-').join(''))
    : undefined
}

const isHmac = (node: unknown): boolean =>
  (textIn(node) ?? textIn(fieldIn(node, 'name')))?.toUpperCase() === 'HMAC'

/** `a.b(…)`: its name, what it is called on, and its arguments. */
function methodOf(node: unknown): { name: string; on: AnyNode; args: AnyNode[] } | undefined {
  const at = asNode(node)
  const call = at && unwrapTs(at)
  const callee = call?.type === 'CallExpression' ? unwrapTs(asNode(call.callee) ?? call) : undefined
  const on = asNode(callee?.object)
  const name = callee?.computed === true ? undefined : nameOf(callee?.property)
  if (!call || callee?.type !== 'MemberExpression' || !on || !name) return undefined
  const args = asNodes(call.arguments)
  if (args.some(({ type }) => type === 'SpreadElement')) return undefined
  return { name, on: unwrapTs(on), args }
}

/** The name in Node's module for `crypto` that the call `node` calls: `createHash(…)`. */
function nodeCall(node: AnyNode, scope: Scope): { name: string; args: AnyNode[] } | undefined {
  const callee = node.type === 'CallExpression' ? unwrapTs(asNode(node.callee) ?? node) : undefined
  // `import crypto from 'node:crypto'`
  const isMember = callee?.type === 'MemberExpression' && callee.computed !== true
  const root = nameOf(isMember ? callee.object : callee)
  const b = root === undefined ? undefined : scope.get(root)
  if (b?.kind !== 'npm' || !CRYPTO.test(b.source)) return undefined
  const own = b.whole ? undefined : b.name
  const name = isMember ? (b.whole ? nameOf(callee.property) : undefined) : own
  return name === undefined ? undefined : { name, args: asNodes(node.arguments) }
}

/** `createHash('sha256').update(a).update(b).digest('hex')` */
function digested(em: BytesEmitter, e: Node, scope: Scope): Value | undefined {
  const last = methodOf(e)
  const as = last?.args[0] ? textIn(last.args[0]) : ''
  if (last?.name !== 'digest' || as === undefined || last.args.length > 1) return undefined
  const parts: AnyNode[] = []
  let on = last.on
  for (let call = methodOf(on); call?.name === 'update'; call = methodOf(on)) {
    const [part, more] = call.args
    if (!part || (more && !UTF8.test(textIn(more) ?? ''))) return undefined
    parts.unshift(part)
    on = call.on
  }
  const made = nodeCall(on, scope)
  const hash = HASHES.get(textIn(made?.args[0])?.toLowerCase() ?? '')
  const secret = made?.name === 'createHmac' ? made.args[1] : undefined
  if (!made || !hash || (made.name !== 'createHash' && !secret)) return undefined
  if (made.args.length !== (secret ? 2 : 1) || !/^(|hex|base64|base64url)$/.test(as))
    return undefined
  const at = e.start
  const args = [...(secret ? [secret] : []), ...parts].map((part) => em.value(part, scope))
  const value: Bytes = { op: 'bytes', way: secret ? 'sealed' : 'digest', hash, args, at }
  if (as !== 'hex' && as !== 'base64' && as !== 'base64url') return value
  return { op: 'bytes', way: as, args: [value], at }
}

/** The same as a text, for a target that has no bytes. SHA-1 is not among the hashes of the Rust runtime. */
export function digestedText(em: BytesEmitter, e: Node, scope: Scope): Value | undefined {
  const as = methodOf(e)?.args[0]
  if (!as) return undefined
  const value = digested(em, e, scope)
  const [of] = value?.op === 'bytes' ? value.args : []
  return of?.op === 'bytes' && of.hash !== 1 ? value : undefined
}

/** `crypto.subtle.digest()`, `importKey()`, `sign()` and `verify()` */
function subtle(em: BytesEmitter, e: Node, scope: Scope): Value | undefined {
  const call = methodOf(e)
  const of = call?.on
  if (!call || of?.type !== 'MemberExpression' || nameOf(of.property) !== 'subtle') return undefined
  const root = nameOf(asNode(of.object))
  if (root !== 'crypto' || scope.get(root)) return undefined
  const at = e.start
  const [how, second, third, fourth] = call.args
  const values = (...nodes: AnyNode[]): Value[] => nodes.map((node) => em.value(node, scope))
  const hash = webHash(how)
  if (call.name === 'digest' && hash && second)
    return { op: 'bytes', way: 'digest', hash, args: values(second), at }
  if (call.name === 'importKey' && textIn(how) === 'raw' && second && isHmac(third)) {
    const by = webHash(fieldIn(third, 'hash'))
    return by && { op: 'bytes', way: 'key', hash: by, args: values(second), at }
  }
  if (call.name === 'sign' && isHmac(how) && second && third)
    return { op: 'bytes', way: 'sealed', args: values(second, third), at }
  if (call.name === 'verify' && isHmac(how) && second && third && fourth)
    return { op: 'bytes', way: 'verified', args: values(second, third, fourth), at }
  return undefined
}

/** `new Uint8Array(from)` */
export function newBytes(em: BytesEmitter, e: Node, scope: Scope): Value | undefined {
  if (nameOf(e.callee) !== 'Uint8Array' || scope.get('Uint8Array')) return undefined
  em.arity(e, 1, 'new Uint8Array()')
  return { op: 'bytes', way: 'made', args: em.args(e, scope), at: e.start }
}

const UTF8 = /^utf-?8$/i

/** `Buffer.from(text)` and `Buffer.from(text, 'base64')` */
function buffer(em: BytesEmitter, e: Node, scope: Scope): Value | undefined {
  const [from, by, more] = asNodes(e.arguments)
  const as = by ? textIn(by) : 'utf8'
  if (!from || more || as === undefined || !(as === 'base64' || UTF8.test(as))) return undefined
  const way = as === 'base64' ? 'read64' : 'made'
  return { op: 'bytes', way, args: [em.value(from, scope)], at: e.start }
}

/** The bytes that the call `e` gives, or what it makes of some. */
export function bytesCall(em: BytesEmitter, e: Node, scope: Scope): Value | undefined {
  const known = digested(em, e, scope) ?? subtle(em, e, scope)
  if (known) return known
  const at = e.start
  const node = nodeCall(e, scope)
  if (node?.name === 'randomUUID' && node.args.length === 0) return { op: 'randomId', at }
  if (node?.name === 'randomBytes' && node.args.length === 1)
    return { op: 'bytes', way: 'random', args: em.args(e, scope), at }
  if (node?.name === 'timingSafeEqual' && node.args.length === 2)
    return { op: 'bytes', way: 'same', args: em.args(e, scope), at }
  const call = methodOf(e)
  if (!call) return undefined
  const { name, on, args } = call
  const coder =
    on.type === 'NewExpression' && asNodes(on.arguments).length === 0 && nameOf(on.callee)
  if (coder === 'TextEncoder' && name === 'encode' && !scope.get(coder) && args.length < 2)
    return { op: 'bytes', way: 'encoded', args: em.args(e, scope), at }
  if (coder === 'TextDecoder' && name === 'decode' && !scope.get(coder) && args.length === 1)
    return { op: 'bytes', way: 'decoded', args: em.args(e, scope), at }
  if (name === 'getRandomValues' && nameOf(on) === 'crypto' && !scope.get('crypto')) {
    const [places] = args
    const size = places && unwrapTs(places)
    const count = size?.type === 'NewExpression' && nameOf(size.callee) === 'Uint8Array'
    const [of, more] = count ? asNodes(size.arguments) : []
    if (!of || more) return undefined
    return { op: 'bytes', way: 'random', args: [em.value(of, scope)], at }
  }
  if ((name === 'toHex' || name === 'toBase64') && args.length === 0) {
    const way = name === 'toHex' ? 'hex' : 'base64'
    return { op: 'bytes', way, args: [em.value(on, scope)], at }
  }
  if (name === 'from' && nameOf(on) === 'Buffer' && !scope.get('Buffer'))
    return buffer(em, e, scope)
  // `randomBytes(16).toString('hex')`: only a `Buffer` takes such a name.
  const as = name === 'toString' && args.length === 1 ? textIn(args[0]) : undefined
  if (as === 'hex' || as === 'base64' || as === 'base64url')
    return { op: 'bytes', way: as, args: [em.value(on, scope)], at }
  const isText = name === 'toString' && (args.length === 0 || (as && UTF8.test(as)))
  const from = isText ? methodOf(on) : undefined
  if (from?.name === 'from' && nameOf(from.on) === 'Buffer' && !scope.get('Buffer'))
    return { op: 'bytes', way: 'text', args: [em.value(on, scope)], at }
  return undefined
}
