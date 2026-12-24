/**
 * What portable code sends to a channel's connections: `conn.to(room).emit(…)`, `ctx.channels.orders.to(room).emit(…)`
 * and `broadcast(…)`, and what ends them, `close(error(…))`. The runtime side is `crates/fyrqo/src/realtime/senders.rs`.
 */
import { unwrapTs } from '../ast.ts'
import { type Node, rustStr, type Scope } from './emit.ts'

/** What this module needs of the emitter. */
export interface ChannelEmitter {
  expr(node: Node, scope: Scope): string
  /** The Rust error that `error(…)` or `notFound(…)` makes. */
  errorOf(node: Node, scope: Scope): string | undefined
  fail(node: Node, message: string): never
}

const FORMS =
  '`ctx.channels.<name>.to(room).emit(event, data)`, `.to(room).close(error(…))` and `.broadcast(event, data)`'

const property = (node: Node): string | undefined =>
  node.type === 'MemberExpression' && !node.computed ? node.property.name : undefined

/** `.orders`, or `['support-chat']` for a name that needs the quotes. */
const channelName = ({ computed, property: key }: Node): string | undefined => {
  if (!computed) return key.name
  return key.type === 'Literal' && typeof key.value === 'string' ? key.value : undefined
}

/** `ctx.channels.<name>`, as its Rust sender. */
function senderOf(em: ChannelEmitter, node: Node, scope: Scope): string | undefined {
  const e = unwrapTs(node)
  if (e.type !== 'MemberExpression') return undefined
  const all = unwrapTs(e.object)
  if (property(all) !== 'channels') return undefined
  const root = unwrapTs(all.object)
  const b = root.type === 'Identifier' ? scope.get(root.name) : undefined
  if (b?.kind !== 'ctx') return undefined
  const name = channelName(e)
  if (name === undefined) em.fail(e, `Name the channel in the code: ${FORMS}.`)
  return `${b.rust}.channel(${rustStr(name)})?`
}

const event = (em: ChannelEmitter, call: Node, scope: Scope): string => {
  const [name, data] = call.arguments
  return `&${name ? em.expr(name, scope) : 'fyrqo::Value::Undefined'}, &${data ? em.expr(data, scope) : 'fyrqo::Value::Null'}`
}

/** `close(error(401, 'Signed out'))`: only an HTTP error made there ends a connection. */
function reason(em: ChannelEmitter, call: Node, scope: Scope): string {
  const why = call.arguments[0] ? unwrapTs(call.arguments[0]) : undefined
  const made = why?.type === 'CallExpression' ? em.errorOf(why, scope) : undefined
  if (made === undefined || made.startsWith('fyrqo::redirect('))
    em.fail(why ?? call, "Write the reason in the call: `close(error(401, 'Signed out'))`.")
  return `&${made}`
}

/** A call that sends to connections of a channel, or closes them. `undefined`: it is none. */
export function channelCall(
  em: ChannelEmitter,
  call: Node,
  callee: Node,
  scope: Scope,
): string | undefined {
  const method = property(callee)
  const done = (rust: string): string => `{ ${rust}; fyrqo::Value::Undefined }`
  const of = unwrapTs(callee.object)
  if (of.type === 'Identifier') {
    const b = scope.get(of.name)
    if (b?.kind !== 'conn' || method !== 'close') return undefined
    return done(`${b.rust}.close(${reason(em, call, scope)})`)
  }
  const sender = senderOf(em, of, scope)
  if (sender !== undefined) {
    if (method !== 'broadcast')
      em.fail(callee, `\`${method}\` of a channel is only portable as ${FORMS}.`)
    return done(`${sender}.broadcast(${event(em, call, scope)})`)
  }
  // `<conn or channel>.to(room).emit(…)` and `.close(…)`.
  if (of.type !== 'CallExpression') return undefined
  const to = unwrapTs(of.callee)
  if (property(to) !== 'to') return undefined
  const root = unwrapTs(to.object)
  const b = root.type === 'Identifier' ? scope.get(root.name) : undefined
  const from = b?.kind === 'conn' ? b.rust : senderOf(em, root, scope)
  if (from === undefined) return undefined
  const at = of.arguments[0] ? em.expr(of.arguments[0], scope) : 'fyrqo::Value::Undefined'
  // `ctx.channels` may be told that a room can't be reached.
  const room = `${from}.to(&${at})${b?.kind === 'conn' ? '' : '?'}`
  if (method === 'emit') return done(`${room}.emit(${event(em, call, scope)})`)
  if (method === 'close') return done(`${room}.close(${reason(em, call, scope)})`)
  return em.fail(callee, `\`${method}\` of a room is not portable: it has \`emit\` and \`close\`.`)
}
