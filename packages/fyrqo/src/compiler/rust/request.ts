/** What an endpoint reads of its request and answers, as operations of the form, for a target that has types. */

import { serializeCookie, statusTitle } from '#config/http'
import type { CookieOptions } from '#router'
import { unwrapTs } from '../ast.ts'
import type { Answer, Field, RecordPart, RequestPart, Step, Value } from '../targets/form.ts'
import { inEndpoint, type Refusal, refused } from '../targets/rule.ts'
import type { Node, Scope } from './emit.ts'
import { literalOf } from './options.ts'
import { CONTEXT } from './rules/context.ts'
import type { EnvBound } from './typed-bound.ts'
import { spoken } from './typed-speech.ts'

/** The names behind the context: `params.id` of `ctx.params.id`. `undefined` for what does not start at it. */
export function behindContext(node: Node, scope: Scope): string | undefined {
  const path: string[] = []
  let e = unwrapTs(node)
  while (e.type === 'MemberExpression' && !e.computed) {
    path.unshift(e.property.name)
    e = unwrapTs(e.object)
  }
  const b = e.type === 'Identifier' ? scope.get(e.name) : undefined
  if (b?.kind === 'field') path.unshift(b.name)
  return b?.kind === 'ctx' || b?.kind === 'field' ? path.join('.') : undefined
}

/** The parts of the context that are no values for a target with types: a name for one stands for its path. */
const HOLDERS: ReadonlySet<string> = new Set([
  'cookies',
  'locals',
  'params',
  'platform',
  'platform.env',
  'request',
  'request.headers',
  // The answer, which only an `after` hook has.
  'response',
  'response.headers',
  'route',
  'session',
  'url',
  'url.searchParams',
])

/**
 * Binds the names of `pat` to what stands at `path` behind the context: `{ id }` of `ctx.params`, `{ url: { pathname } }`
 * of the context itself, or one name for all of it. `undefined` for a `path` that is a value like any other.
 */
export function bindBehind(
  em: AnswerEmitter & {
    readonly ctx: { readonly bound?: EnvBound | undefined }
    bind(pat: Node, value: Value, scope: Scope): Step[]
  },
  pat: Node,
  path: string,
  scope: Scope,
): Step[] | undefined {
  const isBound = em.ctx.bound?.(/^platform\.env\.([\w$]+)$/.exec(path)?.[1] ?? '') !== undefined
  if (path !== '' && !HOLDERS.has(path) && !isBound) return undefined
  if (pat.type === 'Identifier') {
    scope.set(pat.name, path ? { kind: 'field', name: path } : { kind: 'ctx', variable: 'ctx' })
    return []
  }
  if (pat.type !== 'ObjectPattern') return em.fail(pat, CONTEXT.nameMembers())
  const properties: Node[] = pat.properties
  return properties.flatMap((prop) => {
    const key: unknown = prop.computed ? undefined : (prop.key?.name ?? prop.key?.value)
    if (typeof key !== 'string') return em.fail(prop, CONTEXT.nameMembers())
    const to: Node = prop.value
    const inner = path ? `${path}.${key}` : key
    const bound = bindBehind(em, to, inner, scope)
    if (bound) return bound
    // Whatever else the context has is told where it is used.
    if (path === '' && to.type === 'Identifier') {
      scope.set(to.name, { kind: 'field', name: key })
      return []
    }
    const at = { start: to.start, end: to.end }
    const object = { type: 'Identifier', name: '\0ctx', ...at }
    // One with a value of its own for what is missing: TypeScript says at its name what it is after that.
    const property = {
      ...at,
      type: 'Identifier',
      name: inner,
      start: to.type === 'Identifier' ? to.start : -1,
    }
    const member = { type: 'MemberExpression', object, property, computed: false, ...at }
    return em.bind(to, em.value(member, scope), scope)
  })
}

export const CONTEXT_PART = refused(
  'other parts of `ctx`',
  inEndpoint(
    "import { json } from 'fyrqo/server'\nexport const GET = (ctx: { nonce: string }) => json(ctx.nonce)",
  ),
  (name: string) => `\`${name}\` has no Duoryn form yet.`,
)

/** What the app stores in: the server that runs JavaScript has the connections. */
export const CONTEXT_STORE = refused(
  'the stores of `ctx`',
  inEndpoint(
    "import { json } from 'fyrqo/server'\nexport const GET = (ctx: { db: { path(): string } }) => json(ctx.db.path())",
  ),
  (name: string) =>
    `\`ctx.${name}\` belongs to the JavaScript, which has the connection. A route that uses it stays there.`,
)
/** Refuses a call of a store, for a target with types. */
export function noStore(em: AnswerEmitter, e: Node, scope: Scope): void {
  if (e.type !== 'CallExpression') return
  const store = /^(?:kv|db|files|kvs|dbs)(?=\.)/.exec(behindContext(e.callee, scope) ?? '')?.[0]
  if (store) em.fail(e, CONTEXT_STORE(store))
}

const WHOLE: ReadonlyMap<string, RequestPart> = new Map([
  ['url', 'url'],
  ['url.searchParams', 'searchParams'],
  ['url.pathname', 'path'],
  ['url.search', 'search'],
  ['url.href', 'href'],
  ['url.origin', 'origin'],
  ['url.protocol', 'protocol'],
  ['url.host', 'host'],
  ['url.hostname', 'hostname'],
  ['url.port', 'port'],
  ['request.method', 'method'],
  ['request.headers', 'headers'],
  ['params', 'params'],
  ['path', 'place'],
  ['requestId', 'id'],
  ['route.id', 'route'],
  ['session.id', 'sessionId'],
  ['session.isNew', 'sessionNew'],
  ['response', 'response'],
  ['response.status', 'status'],
  ['response.ok', 'ok'],
])

const PARTS: ReadonlyMap<string, RequestPart> = new Map([
  ['params', 'param'],
  ['platform.env', 'env'],
  ['locals', 'local'],
])

/** The language of an app that has several, of which each request has one. */
export const SEVERAL = ''

/** `ctx.params.id`, `ctx.platform.env.NAME`, `ctx.locals.user`, `ctx.path`, `ctx.url.pathname` and `ctx.request.method`. `lang`: the language of the app. */
export function requestPart(e: Node, scope: Scope, lang?: string): Value | undefined {
  const path = behindContext(e, scope)
  if (path === undefined) return undefined
  if (path === 'locale' && lang !== undefined)
    return lang === SEVERAL ? spoken('code', e.start) : { op: 'text', value: lang }
  const part = WHOLE.get(path)
  const at = e.type === 'MemberExpression' ? e.property.start : e.start
  if (part) return { op: 'request', part, name: '', at }
  const [, of = '', name] = /^(params|platform\.env|locals)\.([\w$]+)$/.exec(path) ?? []
  const named = PARTS.get(of)
  return named && name ? { op: 'request', part: named, name, at } : undefined
}

const NAMED: ReadonlyMap<string, RequestPart> = new Map([
  ['url.searchParams.get', 'query'],
  ['url.searchParams.getAll', 'queryAll'],
  ['request.headers.get', 'header'],
  ['cookies.get', 'cookie'],
  ['response.headers.get', 'sent'],
  ['session.get', 'session'],
])

/** `ctx.url.searchParams.get('q')` and `ctx.request.headers.get('accept')`, and `has` in the place of `get`. */
export function requestCall(em: AnswerEmitter, e: Node, scope: Scope): Value | undefined {
  const path = behindContext(e.callee, scope) ?? ''
  const part = NAMED.get(path.replace(/\.has$/, '.get'))
  const [name, more, rest] = e.arguments
  if (path === 'audit' && name && !rest) {
    const details = more && em.value(more, scope)
    return { op: 'audit', event: em.value(name, scope), details, at: e.start }
  }
  if (path === 'session.authAge' && !name)
    return { op: 'request', part: 'sessionAge', name: '', at: e.start }
  if (!part || more || !name) return undefined
  const isWritten = name.type === 'Literal' && typeof name.value === 'string'
  if (!isWritten && (!part.startsWith('query') || name.type === 'SpreadElement')) return undefined
  const value: Value = isWritten
    ? { op: 'request', part, name: String(name.value), at: e.start }
    : { op: 'request', part, name: '', by: em.value(name, scope), at: e.start }
  if (!path.endsWith('.has')) return value
  if (part === 'cookie') return undefined
  // One that is there may be `null`.
  if (part === 'session') return { ...value, part: 'sessionHas' }
  return { op: 'compare', operator: '!==', left: value, right: { op: 'null' }, at: e.start }
}

/** What `answerOf` needs of the emitter. */
interface AnswerEmitter {
  readonly ctx: { readonly typed?: boolean | undefined }
  value(node: Node, scope: Scope): Value
  fail(node: Node, refusal: Refusal): never
}

/** Cookies that a target with types has no form for. */
export const SET_COOKIE = refused(
  'cookies whose name or options are worked out',
  inEndpoint(
    "import { json } from 'fyrqo/server'\nexport const GET = (ctx: { cookies: { set(name: string, value: string): void } }) => {\n  const name = 'a'\n  ctx.cookies.set(name, '1')\n  return json(1)\n}",
  ),
  () =>
    "Write the name and the options where the cookie is set, as texts, `true` and `false`: `cookies.set('theme', theme, { path: '/', maxAge: 3600 })`. Only the value and `maxAge` may be worked out, and `expires` has no form here.",
)

/** What changes the session. */
export const SET_SESSION = refused(
  'changing the session with a name that is worked out, or by its owner',
  inEndpoint(
    "import { json } from 'fyrqo/server'\nexport const POST = (ctx: { session: { delete(name: string): void } }) => {\n  const name = 'user'\n  ctx.session.delete(name)\n  return json(1)\n}",
  ),
  () =>
    "Write the name where the session is changed: `ctx.session.set('user', user.id)`. `regenerate({ owner })` and `destroy({ everywhere })` have no form here, as the JavaScript keeps whose sessions they are.",
)

const SESSION_WAYS = ['set', 'delete', 'regenerate', 'destroy'] as const
type SessionWay = (typeof SESSION_WAYS)[number]
const isSessionWay = (way: string): way is SessionWay => SESSION_WAYS.some((one) => one === way)

/** `ctx.session.set('user', user.id)`, `.delete('user')`, `.regenerate()` and `.destroy()`. */
function sessionChange(em: AnswerEmitter, e: Node, way: SessionWay, scope: Scope): Value {
  const [given, value, more]: (Node | undefined)[] = e.arguments
  const name = given && literalOf(given)
  const isKeyed = way === 'set' || way === 'delete'
  const isWritten = typeof name === 'string' && !(name in {})
  if (more || !value !== (way !== 'set') || (isKeyed ? !isWritten : given))
    return em.fail(given ?? e, SET_SESSION())
  const kept = value && em.value(value, scope)
  return { op: 'setSession', way, name: String(name ?? ''), value: kept, at: e.start }
}

/** Headers set on the context that a target with types has no form for. */
export const SET_HEADER = refused(
  'a header whose name is worked out or belongs to the connection',
  inEndpoint(
    "import { json } from 'fyrqo/server'\nexport const GET = (ctx: { setHeader(name: string, value: string): void }) => {\n  const name = 'x-a'\n  ctx.setHeader(name, '1')\n  return json(1)\n}",
  ),
  () =>
    "Write the name of the header where it is set: `ctx.setHeader('x-shop', name)`. Headers of the connection have no form here, and a cookie is set with `ctx.cookies.set()`.",
)

/** Whether each value may stand in the code as an option of a cookie. */
const COOKIE_OPTIONS: Readonly<Record<string, (value: unknown) => boolean>> = {
  path: (value) => typeof value === 'string',
  domain: (value) => typeof value === 'string',
  secure: (value) => typeof value === 'boolean',
  httpOnly: (value) => typeof value === 'boolean',
  partitioned: (value) => typeof value === 'boolean',
  sameSite: (value) => value === 'strict' || value === 'lax' || value === 'none',
  priority: (value) => value === 'low' || value === 'medium' || value === 'high',
}

/** `ctx.cookies.set('theme', theme, { maxAge: 3600 })` and `ctx.cookies.delete('theme')`. */
export function cookieCall(em: AnswerEmitter, e: Node, scope: Scope): Value | undefined {
  const path = behindContext(e.callee, scope)
  const way = path?.startsWith('session.') ? path.slice(8) : undefined
  if (way && isSessionWay(way)) return sessionChange(em, e, way, scope)
  if (path !== 'cookies.set' && path !== 'cookies.delete') return undefined
  const deletes = path === 'cookies.delete'
  const [name, ...others] = e.arguments
  const [value, options, more] = deletes ? [undefined, ...others] : others
  if (more || (!deletes && !value)) return em.fail(e, SET_COOKIE())
  const written = literalOf(name)
  if (typeof written !== 'string') return em.fail(name ?? e, SET_COOKIE())
  const given = optionsOf(em, options)
  if (deletes && given.maxAge) return em.fail(given.maxAge, SET_COOKIE())
  const gone = deletes ? { maxAge: 0, expires: new Date(0) } : {}
  let line = ''
  try {
    line = serializeCookie(written, '', { ...given.options, ...gone })
  } catch {
    // The call throws in JavaScript too.
  }
  if (!/^[\x20-\x7e]+$/.test(line)) return em.fail(e, SET_COOKIE())
  return {
    op: 'setCookie',
    name: written,
    value: value && em.value(value, scope),
    maxAge: given.maxAge && em.value(given.maxAge, scope),
    rest: line.slice(written.length + 1),
    at: e.start,
  }
}

const SENT = {
  'headers.set': 'set',
  'headers.append': 'append',
  'headers.delete': 'delete',
} as const

/** Whether the call changes the headers of the answer: `ctx.setHeader()`, or `response.headers.set()` in an `after` hook. */
export function changesHeaders(e: Node, scope: Scope): boolean {
  const path = behindContext(e.callee, scope) ?? ''
  return path === 'setHeader' || path.replace(/^response\./, '') in SENT
}

/** The name in `ctx.locals.name = value`, for a target with types. */
export function localIn(target: Node, scope: Scope): string | undefined {
  return /^locals\.([\w$]+)$/.exec(behindContext(target, scope) ?? '')?.[1]
}

/** `ctx.setHeader('x-shop', name)`, and `response.headers.set('x-shop', name)` in an `after` hook. */
export function headerCall(em: AnswerEmitter, e: Node, scope: Scope): Value | undefined {
  const path = behindContext(e.callee, scope)
  const [given, value, more] = e.arguments
  for (const [name, how] of Object.entries(SENT)) {
    if (path !== `response.${name}`) continue
    const known = headerName(given)
    if (!known || more || !value !== (how === 'delete')) return em.fail(e, SET_HEADER())
    const to = value && em.value(value, scope)
    return { op: 'sentHeader', how, name: known, value: to, at: e.start }
  }
  if (path !== 'setHeader') return undefined
  const known = headerName(given)
  if (!known || !value || more) return em.fail(e, SET_HEADER())
  return { op: 'setHeader', name: known, value: em.value(value, scope), at: e.start }
}

/** The name of a header in small letters, or none where it is worked out or belongs to the connection. */
function headerName(node: Node): string | undefined {
  const name = literalOf(node)
  const known = typeof name === 'string' && /^[\w-]+$/.test(name) ? name.toLowerCase() : ''
  return NOT_HERE.has(known) ? undefined : known || undefined
}

/** The options of a cookie as they are written, and the code of its `maxAge`. */
function optionsOf(
  em: AnswerEmitter,
  node: Node | undefined,
): { options: CookieOptions; maxAge: Node | undefined } {
  const options: Record<string, unknown> = {}
  let maxAge: Node | undefined
  const object = node && unwrapTs(node)
  if (object && object.type !== 'ObjectExpression') return em.fail(node, SET_COOKIE())
  for (const p of object?.properties ?? []) {
    const plain = p.type === 'Property' && !p.computed && !p.method && p.kind === 'init'
    const name: unknown = plain ? (p.key.name ?? p.key.value) : undefined
    if (typeof name !== 'string' || name in options) return em.fail(p, SET_COOKIE())
    if (name === 'maxAge' && !maxAge) maxAge = p.value
    else {
      const value = literalOf(p.value)
      const known = Object.hasOwn(COOKIE_OPTIONS, name) && COOKIE_OPTIONS[name]?.(value)
      if (!known) return em.fail(p, SET_COOKIE())
      options[name] = value
    }
  }
  return { options, maxAge }
}

type Init = Pick<Answer, 'status' | 'headers' | 'made'>

/** Options of an answer that a target with types has no form for. */
export const ANSWER_INIT = refused(
  'options of an answer other than its status and headers',
  inEndpoint(
    "import { json } from 'fyrqo/server'\nexport const GET = () => json({ a: 1 }, { statusText: 'Fine' })",
  ),
  () =>
    "Write the status and the headers where the answer is made: `{ status: 201, headers: { 'cache-control': 'no-store' } }`. Headers of the connection and `set-cookie` have no form here.",
)

/** Headers that belong to the connection or are made by the server, and one that may stand there several times. */
export const NOT_HERE: ReadonlySet<string> = new Set([
  'connection',
  'content-length',
  'keep-alive',
  'set-cookie',
  'trailer',
  'transfer-encoding',
  'upgrade',
])

/** Whether it is an object without another one in it. */
function isWrittenOut(node: Node): boolean {
  const e = unwrapTs(node)
  return (
    e.type === 'ObjectExpression' && !e.properties.some((p: Node) => p.type === 'SpreadElement')
  )
}

/** `{ status, headers: { 'cache-control': 'no-store' } }` as it is written. */
function initOf(em: AnswerEmitter, node: Node | undefined, scope: Scope): Init {
  const init: {
    status: Value | undefined
    headers: Answer['headers'][number][]
    made?: Value
  } = { status: undefined, headers: [] }
  /** The fields of an object with plain names. */
  const fields = (of: Node): { name: string; value: Node }[] => {
    const object = unwrapTs(of)
    if (object.type !== 'ObjectExpression') return em.fail(of, ANSWER_INIT())
    return object.properties.map((p: Node) => {
      const name: unknown = p.key?.name ?? p.key?.value
      if (
        p.type !== 'Property' ||
        p.computed ||
        p.method ||
        p.kind !== 'init' ||
        typeof name !== 'string'
      )
        return em.fail(p, ANSWER_INIT())
      return { name, value: p.value }
    })
  }
  for (const { name, value } of node ? fields(node) : []) {
    if (name === 'status') init.status = em.value(value, scope)
    else if (name !== 'headers') return em.fail(value, ANSWER_INIT())
    // `new Headers()`, or an object that is put together. A target without types has no form for these.
    else if (em.ctx.typed && !isWrittenOut(value)) init.made = em.value(value, scope)
    else
      for (const field of fields(value)) {
        const header = field.name.toLowerCase()
        const twice = init.headers.some((h) => h.name === header)
        if (twice || NOT_HERE.has(header) || !/^[\w-]+$/.test(header))
          return em.fail(field.value, ANSWER_INIT())
        init.headers.push({ name: header, value: em.value(field.value, scope) })
      }
  }
  return init
}

/** `json(value)` and `json(value, init)`. */
export function answerOf(em: AnswerEmitter, e: Node, scope: Scope): Value {
  const [data, init] = e.arguments
  if (!data) return em.fail(e, CONTEXT.jsonValue())
  const value = em.value(data, scope)
  return { op: 'answer', as: 'json', value, ...initOf(em, init, scope), at: e.start }
}

/** `problem(status, details)`. Its title says what the status is, so a choice of two is one of two answers. */
export function problemOf(em: AnswerEmitter, e: Node, scope: Scope): Value {
  const [code, details] = e.arguments
  if (!code) return em.fail(e, ANSWER_INIT())
  const made = (status: Value): Value => {
    if (status.op !== 'choice') return problemWith(em, status, details, e, scope)
    const [then, otherwise] = [made(status.then), made(status.otherwise)]
    return { ...status, then, otherwise }
  }
  return made(em.value(code, scope))
}

/** The details take the place of what every problem has. */
function problemWith(
  em: AnswerEmitter,
  status: Value,
  details: Node | undefined,
  e: Node,
  scope: Scope,
): Value {
  if (status.op !== 'number') return em.fail(e, ANSWER_INIT())
  const at: number = e.start
  const title = statusTitle(status.value)
  const always: readonly [string, Value][] = [
    ['type', { op: 'text', value: 'about:blank' }],
    ['title', { op: 'text', value: title }],
    ['status', status],
  ]
  const more = details && em.value(details, scope)
  const parts: RecordPart[] =
    more?.op === 'record' ? [...more.parts] : more ? [{ spread: more }] : []
  // One that the details have is written there, as its value may be of another type.
  const first = parts[0] && 'fields' in parts[0] ? parts[0].fields : []
  const own = always.map(
    ([name, value]): Field => first.find((field) => field.name === name) ?? { name, value },
  )
  const others = first.filter((field) => !own.includes(field))
  const rest = first.length ? [{ fields: others }, ...parts.slice(1)] : parts
  const value: Value = { op: 'record', parts: [{ fields: own }, ...rest], at }
  return { op: 'answer', as: 'problem', value, status, headers: [], at }
}

/** `paginate({ items, cursor, limit })`, for a target with types. */
export function pagedOf(em: AnswerEmitter, e: Node, scope: Scope): Value {
  const [given, more]: Node[] = e.arguments
  const all = given && unwrapTs(given)
  const fields: Node[] = all?.type === 'ObjectExpression' && !more ? all.properties : []
  const of = (name: string): Value => {
    const field = fields.find((one) => !one.computed && one.key?.name === name)
    if (fields.length !== 3 || !field || field.method) return em.fail(e, ANSWER_INIT())
    return em.value(field.value, scope)
  }
  return { op: 'paged', items: of('items'), cursor: of('cursor'), limit: of('limit'), at: e.start }
}

/** The type that `Response.json()` gives its answer, on every host that keeps to Fetch, and `paginate()`. */
export const PLAIN_JSON = 'application/json'

/** `Response.json(value, init)`: an answer with the text of the value, as `new Response(JSON.stringify(value), …)` is one. */
export function standardJson(em: AnswerEmitter, e: Node, scope: Scope): Value {
  const [data, given] = e.arguments
  if (!data) return em.fail(e, CONTEXT.jsonValue())
  const at: number = e.start
  const args = [em.value(data, scope)]
  const value: Value = { op: 'builtin', name: 'JSON.stringify', args, known: undefined, at }
  const { made, status, headers } = initOf(em, given, scope)
  const type = { name: 'content-type', value: { op: 'text', value: PLAIN_JSON } } as const
  const typed = headers.some(({ name }) => name === type.name) ? headers : [type, ...headers]
  const all = { value, status, headers: typed, at }
  return { op: 'answer', as: 'text', ...all, ...(made ? { made } : {}) }
}

/** `new Response(text, init)`, or `undefined` for what makes something else. */
export function responseValue(em: AnswerEmitter, e: Node, scope: Scope): Value | undefined {
  if (e.callee.type !== 'Identifier' || e.callee.name !== 'Response' || scope.get('Response'))
    return undefined
  const [data, init] = e.arguments
  const empty = !data || (data.type === 'Literal' && data.value === null && !data.regex)
  const value = empty ? undefined : em.value(data, scope)
  return { op: 'answer', as: 'text', value, ...initOf(em, init, scope), at: e.start }
}
