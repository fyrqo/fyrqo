/**
 * `ctx` of a route that is JavaScript beside a Rust server. The context itself is the server's own
 * (`#server/context`). What it stands on is here: the stores, the jobs and the channels are the program's, which is
 * asked, and what the route does to its request is told to it (`crates/fyrqo/src/beside/state.rs`).
 */
import process from 'node:process'
import { hasMethods } from '#config/guards'
import { readLate } from '#config/read-late'
import type { Jobs } from '#jobs'
import { NOT_SERVED, noChannels, noSender, type ServerChannels, sendersBy } from '#realtime/senders'
import {
  type Cookies,
  contextStores,
  type HookRequestContext,
  requestLocals,
  type Session,
  withPluginValues,
} from '#router'
import { requestContext } from '#server/context'
import { createCookies } from '#server/cookies'
import { noSession, unavailableSession } from '#server/session'
import { endsWith, NO_OWNER, newId } from '#server/session-owner'
import { type Head, Lost, type SessionTold, sessionTold } from './beside-head.ts'
import { Refused, Writer } from './beside-values.ts'

/** The program, for one request. */
export interface Program {
  /** What `ctx.platform.env` has. */
  readonly env: object
  /** Asks for something that takes a while. */
  ask(what: string, ...args: unknown[]): Promise<unknown>
  /** Tells what the route does to its request. The program does it in this order. */
  tell(what: string, ...args: unknown[]): void
  /** `ctx.defer(task)`. */
  defer(task: PromiseLike<unknown> | (() => unknown)): void
  /** Keeps the request open until `work` has settled. */
  keep(work: Promise<unknown>): void
}

/** `value` as JSON keeps it: what the stores give back for it on either server. */
function asJson(value: unknown): unknown {
  const text = JSON.stringify(value)
  return text === undefined ? undefined : JSON.parse(text)
}

const now = (): number => Math.floor(Date.now() / 1000)
const isObject = (value: unknown): boolean => typeof value === 'object' && value !== null

/* ------------------------------------------------------------------ stores */

const isJobs = (v: unknown): v is Jobs => hasMethods(v, 'send', 'failed', 'retry')

const never = (what: string, why: string): never => {
  throw new Error(`[fyrqo] ${what}: ${why}`)
}

/** `ctx.kv`, or the one with this name. */
const kvOf = ({ ask }: Program, name?: string): object => ({
  get: (key: string) => ask('kv.get', name, key),
  set(key: string, value: unknown, options?: { ttl?: number }) {
    const json = asJson(value)
    if (json === undefined)
      return Promise.reject(
        new Error(`ctx.kv.set(${JSON.stringify(key)}): the value is not JSON-serializable`),
      )
    return ask('kv.set', name, key, json, options)
  },
  delete: (key: string) => ask('kv.delete', name, key),
  increment: (key: string, options: { ttl: number }) =>
    ask('kv.increment', name, key, undefined, options),
})

const NO_TRANSACTION =
  'a transaction holds the connection of the program, which JavaScript beside it has not. Use `batch`, or do it in code that compiles.'

/** Code that looks for it would do without, and lose what it is for. */
const withTransaction = readLate<{ db: string }, { transaction: never }>({
  transaction: ({ db }) => never(`ctx.${db}.transaction`, NO_TRANSACTION),
})
const dbOf = ({ ask }: Program, dialect: unknown, name?: string): object => {
  const own = {
    query: (sql: string, params: readonly unknown[] = []) => ask('db.query', name, sql, params),
    run: (sql: string, params: readonly unknown[] = []) => ask('db.run', name, sql, params),
    batch: (statements: readonly unknown[]) => ask('db.batch', name, statements),
    ...(dialect === undefined ? {} : { dialect }),
  }
  return withTransaction(own, { db: name === undefined ? 'db' : `dbs.${name}` })
}

const TEXT_ONLY = 'only its text comes from the program (`text()`, `json()`)'

const onlyText = (field: string) => (): never => never(`ctx.files.get(…).${field}`, TEXT_ONLY)
const withoutBytes = readLate<object, Record<'body' | 'size' | 'type' | 'etag', never>>({
  body: onlyText('body'),
  size: onlyText('size'),
  type: onlyText('type'),
  etag: onlyText('etag'),
})
const filesOf = ({ ask }: Program): object => ({
  async get(key: string) {
    const text = await ask('files.text', key)
    if (typeof text !== 'string') return null
    const file = { text: async () => text, json: async (): Promise<unknown> => JSON.parse(text) }
    return withoutBytes(file, file)
  },
  async put(key: string, body: unknown, options?: { type?: string }) {
    if (typeof body !== 'string')
      throw new TypeError(
        '[fyrqo] ctx.files.put: JavaScript beside the program can store a text, no bytes and no stream',
      )
    await ask('files.put', key, body, options)
  },
  delete: (key: string) => ask('files.delete', key),
  list: (prefix?: string) => ask('files.list', prefix),
})

/** Stores by name, each made when it is read. */
const byName = (make: (name: string) => object): object =>
  new Proxy({}, { get: (_, name) => (typeof name === 'string' ? make(name) : undefined) })

function jobsOf({ ask }: Program): Jobs {
  const jobs: unknown = {
    send: (name: string, payload: unknown, options: unknown) =>
      ask('jobs.send', name, asJson(payload), asJson(options)),
    failed: (limit?: number) => ask('jobs.failed', limit),
    retry: (id: string) => ask('jobs.retry', id),
  }
  if (isJobs(jobs)) return jobs
  throw new TypeError('[fyrqo] ctx.jobs lost its methods')
}

function channelsOf({ tell }: Program, served: readonly string[]): ServerChannels {
  if (served.length === 0) return noChannels
  return sendersBy((name) => {
    if (!served.includes(name)) return noSender(name, NOT_SERVED)
    return {
      to: (room) => ({
        emit: (event, ...data) => tell('emit', name, room, event, asJson(data[0])),
        close: (why) => tell('close', name, room, why.status, why.message),
      }),
      broadcast: (event, ...data) => tell('emit', name, undefined, event, asJson(data[0])),
    }
  })
}

/* ------------------------------------------------------------------ session and locals */

/** `ctx.session`: a copy of the program's session, which does the same to its own. */
class SessionCopy implements Session {
  #told: SessionTold
  readonly #program: Program
  /** The JSON of the values that code here holds and may change in place, as the program has them. */
  readonly #given = new Map<string, string>()

  constructor(told: SessionTold, program: Program) {
    this.#told = told
    this.#program = program
  }
  get id(): string {
    return this.#told.id
  }
  get isNew(): boolean {
    return this.#told.isNew
  }
  get: Session['get'] = (key) => {
    const value = this.#told.data[key]
    if (isObject(value) && !this.#given.has(key)) this.#given.set(key, JSON.stringify(value))
    return value
  }
  has = (key: string): boolean => Object.hasOwn(this.#told.data, key)
  set: Session['set'] = (key, value) => {
    const json = asJson(value)
    this.#told.data[key] = value
    this.#given.delete(key)
    if (isObject(value)) this.#given.set(key, JSON.stringify(json))
    // JSON has no `undefined`: a cookie or a store loses the key.
    if (json === undefined) this.#program.tell('delete', key)
    else this.#program.tell('set', key, json)
  }
  delete = (key: string): void => {
    delete this.#told.data[key]
    this.#given.delete(key)
    this.#program.tell('delete', key)
  }
  regenerate: Session['regenerate'] = async (options) => {
    const told = sessionTold(await this.#program.ask('regenerate', options))
    if (told) this.#told = { ...told, isNew: this.#told.isNew, data: this.#told.data }
  }
  destroy: Session['destroy'] = (options) => {
    if (options?.everywhere && this.#told.alone) throw new Error(NO_OWNER)
    const id = newId()
    this.#program.tell('destroy', options, id)
    this.#given.clear()
    this.#told = { ...this.#told, id, data: {}, signedIn: undefined }
  }
  authAge = (): number | undefined => {
    const at = this.#told.signedIn
    return at === undefined ? undefined : now() - at
  }

  /** Tells of the values that were changed in place. */
  sync(): void {
    for (const [key, before] of this.#given) {
      const value = this.#told.data[key]
      const json = JSON.stringify(value)
      if (json === before || json === undefined) continue
      this.#given.set(key, json)
      this.#program.tell('put', key, asJson(value))
    }
  }
}

/** Writes values to compare them. */
const scratch = new Writer()

/** The bytes of `value`. Throws `Refused` when it can't cross. */
function bytesOf(value: unknown): Buffer {
  scratch.clear()
  scratch.begin(0)
  scratch.whole(value)
  return Buffer.from(scratch.bytes.subarray(0, scratch.at))
}

/** `ctx.locals`, and what of it the program has. */
class Locals {
  readonly values = requestLocals()
  readonly #tell: Program['tell']
  /** What the program has; `undefined` for a value that did not come here. */
  readonly #known = new Map<string, Buffer | undefined>()

  constructor(given: ReadonlyMap<string, unknown>, { tell }: Program) {
    this.#tell = tell
    for (const [name, value] of given) {
      put(this.values, name, value, `ctx.locals.${name}`)
      this.#known.set(name, value instanceof Lost ? undefined : bytesOf(value))
    }
  }

  /** Tells of what is new, other or gone. Throws when one of them can't cross: a hook after the route would miss it. */
  sync(): void {
    const { values } = this
    const names = Object.keys(values)
    for (const name of names) {
      const field = Object.getOwnPropertyDescriptor(values, name)
      if (!field || field.get) continue
      const value: unknown = field.value
      let bytes: Buffer
      try {
        bytes = bytesOf(value)
      } catch (e) {
        throw e instanceof Refused ? new TypeError(`ctx.locals.${name} is ${e.message}`) : e
      }
      const known = this.#known.get(name)
      if (known?.equals(bytes)) continue
      this.#known.set(name, bytes)
      this.#tell('local', name, value)
    }
    for (const name of [...this.#known.keys()]) {
      if (names.includes(name)) continue
      this.#known.delete(name)
      this.#tell('forget', name)
    }
  }
}

/** Puts a value of the program on `target`. Reading one that did not come here says so. */
function put(target: object, name: string, value: unknown, label: string): void {
  const plain = { configurable: true, enumerable: true, writable: true }
  Object.defineProperty(
    target,
    name,
    value instanceof Lost
      ? {
          configurable: true,
          enumerable: true,
          get: () =>
            never(label, `it is ${value.what} of the program, which can't go to JavaScript`),
          set: (other: unknown) => Object.defineProperty(target, name, { ...plain, value: other }),
        }
      : { ...plain, value },
  )
}

/* ------------------------------------------------------------------ context */

/** The `Headers` that `ctx.setHeader` and `ctx.cookies` write to: the program's. */
function headersOf({ tell }: Program): Pick<Headers, 'append' | 'set'> {
  const write = (name: string, value: string): void => {
    // It refuses what is no header.
    const [checked] = new Headers([[name, value]])
    if (checked) tell('header', ...checked)
  }
  return { append: write, set: write }
}

/** The host's platform as the TypeScript server passes it, as far as there is one here. */
function platformOf(head: Head, { env, keep }: Program): object {
  const waitUntil = (work: Promise<unknown>): void => keep(Promise.resolve(work))
  return {
    env,
    host: 'bun',
    ctx: { waitUntil, passThroughOnException() {} },
    waitUntil,
    clientAddress: head.address,
    requestId: head.requestId,
    tls: head.tls,
    ...(head.trace === undefined ? {} : { trace: head.trace }),
  }
}

/** The context of a request, and what tells the program of values that were changed without a call. */
export interface Made {
  ctx: HookRequestContext
  sync(): void
}

export function contextOf(head: Head, request: Request, program: Program): Made {
  const locals = new Locals(head.locals, program)
  const { session: told } = head
  const copy = typeof told === 'object' ? new SessionCopy(told, program) : undefined
  const absent = typeof told === 'string' ? unavailableSession(told) : noSession
  let used = false
  const headers = headersOf(program)
  let jar: Cookies | undefined
  let cookiesRead = false
  const stores = contextStores({
    kv: kvOf(program),
    db: dbOf(program, head.dialects['']),
    files: filesOf(program),
    kvs: byName((name) => kvOf(program, name)),
    dbs: byName((name) => dbOf(program, head.dialects[name], name)),
  })
  endsWith(stores.kv, (owner) => program.ask('endSessions', owner))
  const platform = platformOf(head, program)
  const parts = {
    request,
    url: new URL(head.url),
    path: () => head.path,
    platform,
    shownPlatform: platform,
    locals: locals.values,
    audit(event: string, details: Record<string, unknown> = {}) {
      // It says who: `ctx.locals.user`.
      locals.sync()
      program.tell('audit', event, asJson(details))
    },
    defer: (task: Parameters<typeof program.defer>[0]) => program.defer(task),
    headers,
    locale: head.locale,
    cookies() {
      jar ??= createCookies(
        request,
        headers,
        () => {
          if (!cookiesRead) program.tell('cookies')
          cookiesRead = true
        },
        head.cookies,
      )
      return jar
    },
    session() {
      if (!copy) return absent
      if (!used) program.tell('session')
      used = true
      return copy
    },
    requestId: () => head.requestId,
    jobs: () => jobsOf(program),
  }
  const base = requestContext(parts, stores, channelsOf(program, head.channels))
  if (head.nonce !== undefined) base.nonce = head.nonce
  const id = head.route.id
  const ctx = withPluginValues(
    Object.assign(base, {
      params: head.params,
      search: head.search,
      route: { id: typeof id === 'string' ? id : '' },
    }),
  )
  for (const [name, value] of head.derived) put(ctx, name, value, `ctx.${name}`)
  return {
    ctx,
    sync() {
      locals.sync()
      copy?.sync()
    },
  }
}
