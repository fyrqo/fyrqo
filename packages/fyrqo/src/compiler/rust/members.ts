/**
 * What the values Fyrqo hands to portable code hold on the Rust runtime: `ctx.url`, a page's `url`, the arguments of
 * the hooks. A member that only the TypeScript runtime has would be read as `undefined`, and a check on it would pass
 * without a word. So reading one stops the build, with what to read instead.
 */
import { unwrapTs } from '../ast.ts'
import type { Refusal } from '../targets/rule.ts'
import { VALUES } from '../targets/rules/values.ts'
import type { EmitContext, Node, Scope } from './emit.ts'
import type { ModuleKind } from './kind.ts'
import { behindContext } from './request.ts'
import { CONTEXT as CONTEXT_RULES } from './rules/context.ts'

/**
 * `true`: a plain value. `false`: optional in the type, and never there on the Rust runtime. A shape: a value with
 * members of its own. `{ ctx }`: another name for this field of the context (`''`: for the context itself).
 */
type Member = boolean | Shape | { readonly ctx: string }
type Members = Readonly<Record<string, Member>>

export interface Shape {
  readonly members: Members
  /** Why another member can't be read. Without a reason it is read as it is: the app's own, or a plugin's. */
  readonly refuse?: (member: string, ctx: EmitContext) => Refusal | undefined
  /** The value is always there, where a value of another shape may be missing (`ctx.tls`, an R2 object). */
  readonly there?: true
  /** What each of its plain members always is. */
  readonly holds?: 'text'
}

/** What of `ctx` is no data: used on `ctx` itself, never destructured or passed on. */
export const CTX_OPAQUE = new Set([
  'session',
  'cookies',
  'request',
  'kv',
  'db',
  'kvs',
  'dbs',
  'files',
  'jobs',
  'channels',
  'platform',
])
const CTX_CALLS = new Set(['audit', 'defer', 'setHeader'])

/** Whether a name for this member of `ctx` can only stand for it: it is no value that a variable could hold. */
export const isHeld = (member: string): boolean => CTX_OPAQUE.has(member) || CTX_CALLS.has(member)

const plain = (...names: string[]): Members => Object.fromEntries(names.map((n) => [n, true]))

/** `a`, `b` and `c`, as code. */
function listed(names: string[]): string {
  const code = names.map((n) => `\`${n}\``)
  const last = code.pop() ?? ''
  return code.length ? `${code.join(', ')} and ${last}` : last
}

/** A value with these members and no others; `what` names it in the message. */
function closed(what: string, members: Members, ...also: string[]): Shape {
  const has = listed([...Object.keys(members).filter((n) => members[n] !== false), ...also])
  return {
    members,
    refuse: (member) => VALUES.member(member, what, has),
  }
}

/** A URL: `ctx.url`, `conn.url`, and the `url` of pages, layouts, error pages and `head`. */
export const ADDRESS: Shape = {
  ...closed(
    'a URL',
    plain('href', 'origin', 'protocol', 'host', 'hostname', 'port', 'pathname', 'search'),
    'searchParams',
  ),
  there: true,
  holds: 'text',
}
/** An error: what the Rust runtime knows of it. */
const thrown = (what: string, ...also: string[]): Shape => ({
  ...closed(what, { ...plain('name', 'message', ...also), stack: false, cause: false }),
  there: true,
})
/** What `catch` gets, and an `<ErrorBoundary>`: `status` is that of `error(404)`. */
const ANY = thrown('a caught error', 'status')
/** The errors of a function in the program beside the server have `failed` too, which others leave `undefined`. */
export const CAUGHT: Shape = { ...ANY, members: { ...ANY.members, ...plain('failed') } }
/** What is known of the name that a `catch` gives it. */
export const THROWN = { shape: CAUGHT, known: 'some' } as const
/** The same where the app has classes of errors with these fields. */
export const thrownWith = (
  fields: ReadonlySet<string> | undefined,
): typeof THROWN | { shape: Shape } =>
  fields?.size
    ? { ...THROWN, shape: { ...CAUGHT, members: { ...CAUGHT.members, ...plain(...fields) } } }
    : THROWN
/** What `handleError` gets, and an `<Await>`. */
export const FAILED = thrown('an error')
const PEER = closed('`ctx.tls.peer`', plain('subject', 'sans', 'fingerprint256', 'notAfter'))
const JOB = closed('a job', plain('id', 'name', 'attempt', 'attempts'))

/** `ctx` of loaders, actions, endpoints, hooks and jobs. */
const CONTEXT: Shape = {
  members: {
    url: ADDRESS,
    route: closed('`ctx.route`', plain('id')),
    tls: closed('`ctx.tls`', { peer: PEER }),
    job: JOB,
  },
  refuse: (member) => {
    if (CTX_CALLS.has(member)) return CONTEXT_RULES.functionField(member)
    return member === 'signal' ? CONTEXT_RULES.signal() : undefined
  },
}
const CONNECTION: Shape = { members: { url: ADDRESS } }
/** The props of a page, a layout or an error page. */
const PROPS: Shape = { members: { url: ADDRESS } }

/** The argument of `head`: the data of the context, and `data` (an error page's props, or the loader's own). */
const head = (data: Member): Shape => ({
  members: { ...CONTEXT.members, data },
  refuse: (member) =>
    CTX_OPAQUE.has(member) || CTX_CALLS.has(member) || member === 'requestId' || member === 'nonce'
      ? CONTEXT_RULES.headMember(member)
      : undefined,
})

/** The host's environment as the hooks get it: vars and secrets, no binding of a Worker. */
const ENV: Shape = {
  members: {},
  there: true,
  refuse: (name, ctx) => {
    const kind = ctx.bindings?.[name]
    return !kind || kind === 'var' || kind === 'secret'
      ? undefined
      : CONTEXT_RULES.hookBinding(name, kind)
  },
}
const stores = (...names: string[]): Members =>
  Object.fromEntries(names.map((ctx) => [ctx, { ctx }]))

/** What the runtime gives a function that a module exports, other than a request's `ctx`. */
export interface Given {
  /** The members of its argument; without a shape they are read as they are. */
  readonly shape?: Shape
  /** It gets a context too, for the members that stand for its fields: the app's (stores only), or a request's. */
  readonly ctx?: 'app' | 'request'
}

const RUNNING: Given = {
  shape: closed('the app in `ready`, `onStart` and `onStop`', {
    env: ENV,
    ...stores('kv', 'db', 'files', 'kvs', 'dbs'),
  }),
  ctx: 'app',
}
const HOOKS: Readonly<Record<string, Given>> = {
  init: { shape: closed("`init`'s argument", { env: ENV }) },
  ready: RUNNING,
  onStart: RUNNING,
  onStop: RUNNING,
  handleError: {
    shape: closed("`handleError`'s argument", {
      error: FAILED,
      ctx: { ctx: '' },
      ...plain('status', 'where'),
      job: JOB,
    }),
    ctx: 'request',
  },
  audit: {},
  securityReport: {},
}

const BOUNDARIES: ReadonlySet<ModuleKind> = new Set(['error', 'notFound'])
const RENDERED: ReadonlySet<ModuleKind> = new Set(['page', 'layout', ...BOUNDARIES])

export function given(kind: ModuleKind, name: string | undefined): Given | undefined {
  if (kind === 'hooks' && name !== undefined && Object.hasOwn(HOOKS, name)) return HOOKS[name]
  if (name !== 'head' || !RENDERED.has(kind)) return undefined
  return { shape: head(BOUNDARIES.has(kind) ? PROPS : true) }
}

/** The props the runtime gives a module's default component. */
export const propsOf = (kind: ModuleKind): Shape | undefined =>
  RENDERED.has(kind) ? PROPS : undefined

/** What awaited calls of Cloudflare's bindings give, by method: a D1 result, and what R2 knows of an object. */
const D1 = closed('a D1 result', {
  ...plain('results', 'success'),
  meta: closed(
    'the `meta` of a D1 result',
    plain(
      'duration',
      'changes',
      'last_row_id',
      'changed_db',
      'size_after',
      'rows_read',
      'rows_written',
    ),
  ),
})
const R2 = closed('an R2 object', {
  ...plain('key', 'version', 'size', 'etag', 'httpEtag', 'customMetadata'),
  httpMetadata: closed(
    '`httpMetadata`',
    plain(
      'contentType',
      'contentLanguage',
      'contentDisposition',
      'contentEncoding',
      'cacheControl',
    ),
  ),
})
export const BINDING_RESULTS: Readonly<Record<string, Shape>> = {
  all: D1,
  run: D1,
  head: R2,
  put: R2,
}

/** Optional chains and parentheses, unwrapped. */
export function unwrapChain(node: Node): Node {
  let e = unwrapTs(node)
  while (e.type === 'ChainExpression') e = unwrapTs(e.expression)
  return e
}

const memberOf = (shape: Shape | undefined, name: string): Member | undefined =>
  shape && Object.hasOwn(shape.members, name) ? shape.members[name] : undefined

/** The shape of the member `name` of a value of this shape. */
export function shapeIn(shape: Shape | undefined, name: string): Shape | undefined {
  const member = memberOf(shape, name)
  return typeof member === 'object' && 'members' in member ? member : undefined
}

/** The field of the context the member `name` stands for. */
export function fieldIn(shape: Shape | undefined, name: string): string | undefined {
  const member = memberOf(shape, name)
  return typeof member === 'object' && 'ctx' in member ? member.ctx : undefined
}

/** Whether the context holds some of its members: the value alone lacks them, so it is not passed on. */
export const isPartial = (shape: Shape | undefined): boolean =>
  Object.values(shape?.members ?? {}).some((m) => typeof m === 'object' && 'ctx' in m)

/** Why the member `name` can't be read from a value of this shape, or `undefined` when it can. */
export function refusal(
  shape: Shape | undefined,
  name: string,
  ctx: EmitContext,
): Refusal | undefined {
  return memberOf(shape, name) === undefined ? shape?.refuse?.(name, ctx) : undefined
}

/** The shape of what a name refers to. */
export function shapeOfName(name: string, scope: Scope): Shape | undefined {
  const b = scope.get(name)
  if (b?.kind === 'ctx') return CONTEXT
  if (b?.kind === 'conn') return CONNECTION
  if (b?.kind === 'field') return shapeIn(CONTEXT, b.name)
  return b?.kind === 'value' ? b.shape : undefined
}

/**
 * The shape of what `node` gives, when Fyrqo gives it: a name, or a member of one. `other` answers for the rest
 * (an awaited call).
 */
export function shapeAt(
  node: Node,
  scope: Scope,
  other?: (e: Node) => Shape | undefined,
): Shape | undefined {
  const e = unwrapChain(node)
  if (e.type === 'Identifier') return shapeOfName(e.name, scope)
  if (e.type !== 'MemberExpression') return other?.(e)
  const name = memberName(e)
  return name === undefined ? undefined : shapeIn(shapeAt(e.object, scope, other), name)
}

/**
 * What `new URL(…)` is a copy of, when that is the address of the request: `new URL(ctx.request.url)` is `ctx.url` here,
 * which nothing changes.
 */
export function sameAddress(node: Node, scope: Scope): Node | undefined {
  const e = unwrapTs(node)
  const [from, base]: Node[] = e.type === 'NewExpression' ? e.arguments : []
  if (!from || base || e.callee.name !== 'URL' || scope.get('URL')) return undefined
  if (isAddress(from, scope)) return from
  if (behindContext(from, scope) !== 'request.url') return undefined
  const request = unwrapTs(unwrapTs(from).object)
  if (request.type === 'Identifier') return contextMember('\0ctx', 'url', e)
  return { ...contextMember('', 'url', e), object: request.object }
}

/** The shape of an address where `e` is a copy of that of the request. */
export const sameShape = (e: Node, scope: Scope): Shape | undefined =>
  sameAddress(e, scope) && ADDRESS

/** Whether `node` is an address: `ctx.url`, `props.url` or a name for one. */
export function isAddress(node: Node, scope: Scope): boolean {
  const e = unwrapChain(node)
  const b = e.type === 'Identifier' ? scope.get(e.name) : undefined
  if (b?.kind === 'value' && b.address) return true
  return shapeAt(e, scope, (other) => sameShape(other, scope)) === ADDRESS
}

/** What the member `e` is known to be, when Fyrqo gives the value it is read from. */
export function knownMember(e: Node, scope: Scope): 'text' | 'some' | undefined {
  const [shape, name] = [shapeAt(e.object, scope), memberName(e)]
  if (!shape || name === undefined) return undefined
  if (shapeIn(shape, name)?.there) return 'some'
  return memberOf(shape, name) === true ? shape.holds : undefined
}

/** The name in `x.name` and `x['name']`. */
export function memberName(e: Node): string | undefined {
  const key = e.computed ? unwrapTs(e.property) : undefined
  const name: unknown = key ? key.type === 'Literal' && key.value : e.property.name
  return typeof name === 'string' ? name : undefined
}

/** Where a chain goes on: `a` in `a.b`, `a()` and `await a`. */
const NEXT: Readonly<Record<string, string>> = {
  MemberExpression: 'object',
  CallExpression: 'callee',
  ChainExpression: 'expression',
  AwaitExpression: 'argument',
}

/** `ctx.name`, or `ctx` itself without a name; `at`: where the source says it. */
export function contextMember(ctx: string, name: string, at: Node): Node {
  const here = { start: at.start, end: at.end }
  const object: Node = { type: 'Identifier', name: ctx, ...here }
  if (name === '') return object
  const property: Node = { type: 'Identifier', name, ...here }
  return { type: 'MemberExpression', object, property, computed: false, ...here }
}

/** The name of the context when `node` is one: `ctx`, or `input.ctx` of `handleError(input)`. */
export function contextName(node: Node, scope: Scope): string | undefined {
  const e = contextField(node, scope) ?? node
  return e.type === 'Identifier' && scope.get(e.name)?.kind === 'ctx' ? e.name : undefined
}

/** `ctx.kv` for a node that stands for it: `kv` of `onStart({ kv })`, or `app.kv`. */
function contextField(e: Node, scope: Scope): Node | undefined {
  const b = e.type === 'Identifier' ? scope.get(e.name) : undefined
  let field = b?.kind === 'field' ? b.name : undefined
  if (e.type === 'MemberExpression') {
    const of = unwrapTs(e.object)
    const name = memberName(e)
    if (of.type === 'Identifier' && name !== undefined)
      field = fieldIn(shapeOfName(of.name, scope), name)
  }
  return field === undefined ? undefined : contextMember('\0ctx', field, e)
}

/**
 * `node` with the names that stand for fields of the context written as such: `kv.get(k)` of `onStart({ kv })` and
 * `app.kv.get(k)` are `ctx.kv.get(k)`. A name on its own stays as it is: a store is not a value.
 */
export function withContextFields(node: Node, scope: Scope): Node {
  const e = unwrapTs(node)
  if (e !== node) {
    // What `as` and `!` around it say has to stay.
    const next = withContextFields(node.expression, scope)
    return next === node.expression ? node : { ...node, expression: next }
  }
  const key = NEXT[e.type]
  if (key === undefined) return node
  const inner = unwrapTs(e[key])
  const next = contextField(inner, scope) ?? withContextFields(inner, scope)
  return next === inner ? node : { ...e, [key]: next }
}
