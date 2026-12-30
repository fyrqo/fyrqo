/**
 * `ctx.session` (RFC 0018): data kept for a visitor across requests, in an encrypted and signed cookie.
 *
 * The cookie holds `v1.` and the base64url of a 12-byte IV and the AES-256-GCM ciphertext of
 * `{"i":id,"d":data,"c":created,"a":lastSeen,"r":signedInAt}` (seconds). The key is HKDF-SHA256 of a secret
 * (salt `fyrqo/session`, info `aes-256-gcm`), and the cookie's name is the additional data, so a value can't be
 * moved to another cookie. The first secret encrypts; any listed secret decrypts, so keys rotate without
 * signing everyone out. The Rust runtime reads and writes the same format.
 *
 * With a store (`app.session.store`: `'kv'`, or the app's own `SessionStore`), the data lives there under the
 * session's id, and the cookie holds the same envelope with no data in it (`"d":{}` and `"s":1`).
 *
 * A session with an owner has `"o"` and the owner's mark `"m"` in the envelope too (`session-owner.ts`).
 */

import { readEnv } from '#config'
import {
  COOKIE_MAX_BYTES,
  SESSION_COOKIE,
  SESSION_COOKIE_FULL,
  SESSION_IDLE,
  SESSION_KV_PREFIX,
  SESSION_MAX_AGE,
  SESSION_SECRET_ENV,
  SESSION_STORE,
} from '#config/defaults'
import { SESSION_SECRET_LENGTH } from '#config/defaults-sessions'
import { hasMethods, isRecord } from '#config/guards'
import { readLate } from '#config/read-late'
import { base64url, unbase64url } from '#config/text'
import { inMemory, type KvStore, memoryKv, paced } from '#data'
import type { CookieOptions, Session, SessionValues } from '#router'
import type { SessionOptions } from '#spec'
import { serializeCookie } from './cookies.ts'
import { keyedWrite } from './keyed-write.ts'
import { platformEnv } from './platform.ts'
import { Claim, newId, type Owners, ownersOf, type Whose } from './session-owner.ts'

// For `createContext()` of fyrqo/test.
export { Claim, Owners } from './session-owner.ts'

interface Payload extends Whose {
  i: string
  d: SessionValues
  c: number
  a: number
  r?: number
  /** `1`: the data is in the store (`app.session.store`), not here. */
  s?: 1
}

const enc = new TextEncoder()
const dec = new TextDecoder()

const keys = new Map<string, Promise<CryptoKey>>()

/** The AES-GCM key for a secret (cached: deriving it is the slow part). */
function keyFor(secret: string): Promise<CryptoKey> {
  let key = keys.get(secret)
  if (!key) {
    key = crypto.subtle
      .importKey('raw', enc.encode(secret), 'HKDF', false, ['deriveKey'])
      .then((base) =>
        crypto.subtle.deriveKey(
          {
            name: 'HKDF',
            hash: 'SHA-256',
            salt: enc.encode('fyrqo/session'),
            info: enc.encode('aes-256-gcm'),
          },
          base,
          { name: 'AES-GCM', length: 256 },
          false,
          ['encrypt', 'decrypt'],
        ),
      )
    keys.set(secret, key)
  }
  return key
}

/** Encrypts a session payload for the cookie `name`. */
export async function sealSession(payload: Payload, secret: string, name: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const data = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: enc.encode(name) },
    await keyFor(secret),
    enc.encode(JSON.stringify(payload)),
  )
  const out = new Uint8Array(12 + data.byteLength)
  out.set(iv)
  out.set(new Uint8Array(data), 12)
  return `v1.${base64url(out)}`
}

const isPayload = (v: unknown): v is Payload =>
  typeof v === 'object' &&
  v !== null &&
  typeof Reflect.get(v, 'i') === 'string' &&
  typeof Reflect.get(v, 'c') === 'number' &&
  typeof Reflect.get(v, 'a') === 'number' &&
  typeof Reflect.get(v, 'd') === 'object' &&
  Reflect.get(v, 'd') !== null

/** Decrypts a cookie value with any of `secrets`: `null` when none opens it or it is not one. */
export async function openSession(
  value: string,
  secrets: readonly string[],
  name: string,
): Promise<Payload | null> {
  if (!value.startsWith('v1.')) return null
  const bytes = unbase64url(value.slice(3))
  if (!bytes || bytes.length < 12 + 16) return null
  for (const secret of secrets) {
    try {
      const plain = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData: enc.encode(name) },
        await keyFor(secret),
        bytes.slice(12),
      )
      const parsed: unknown = JSON.parse(dec.decode(plain))
      return isPayload(parsed) ? parsed : null
    } catch {
      // Not this key: try the next.
    }
  }
  return null
}

const now = (): number => Math.floor(Date.now() / 1000)

/**
 * Where sessions' data lives when it is not in the cookie: `app.session.store` takes any object with these methods
 * (RFC 0018; Fyrqo ships the interface and `kvSessionStore`, not drivers for other products).
 *
 * The id is 128 random bits Fyrqo draws, never one a client chose: the cookie that carries it is encrypted with the
 * app's keys. A store that throws fails the request (a 500), so a session is never trusted, or reported ended, when
 * the store could not say. Only a session that nobody changed goes on without its longer life.
 */
export interface SessionStore {
  /** The data of session `id`, or `null` when there is none: never stored, ended, or past its `ttl`. */
  get(id: string): Promise<SessionValues | null>
  /** Keeps `data` as the data of session `id` for `ttl` seconds from now (at least 1), replacing what was there. */
  set(id: string, data: SessionValues, options: { ttl: number }): Promise<void>
  /** Ends session `id`: the next `get` of it answers `null`. */
  delete(id: string): Promise<void>
}

/** Whether `v` is a `SessionStore` (an object with its methods). */
export const isSessionStore = (v: unknown): v is SessionStore =>
  hasMethods(v, 'get', 'set', 'delete')

/** A `SessionStore` over a `KvStore`, each session's data under `prefix` and its id: what `store: 'kv'` uses. */
export function kvSessionStore(kv: KvStore, prefix: string = SESSION_KV_PREFIX): SessionStore {
  const store: SessionStore = {
    async get(id) {
      const data = await kv.get<unknown>(prefix + id)
      return isRecord(data) ? data : null
    },
    set: (id, data, { ttl }) => kv.set(prefix + id, data, { ttl }),
    delete: (id) => kv.delete(prefix + id),
  }
  if (inMemory(kv)) forgetful.add(store)
  return store
}

/** The stores of sessions that end with the process. */
const forgetful = new WeakSet<SessionStore>()

/** Sessions in this process's memory, for tests and one-instance servers: they end when it restarts. */
export function memorySessionStore(): SessionStore {
  return kvSessionStore(memoryKv())
}

/** `app.session` as a handler made in code takes it: `store` may be the app's own `SessionStore` (TS runtime). */
export interface SessionSettings extends Omit<SessionOptions, 'store'> {
  /** `cookie` (default), `kv` (in `ctx.kv`), or a `SessionStore` of the app's own. */
  store?: SessionOptions['store'] | SessionStore
}

/** The resolved session settings. */
export interface SessionConfig {
  cookie: string
  maxAge: number
  idle: number
  secretEnv: string
  store: 'cookie' | 'kv' | SessionStore
  dev?: boolean
}

/**
 * `session` from the app options, with the defaults. In `fyrqo dev` on http the cookie has no `__Host-` prefix. A
 * `store` that is neither a name nor a store throws: a store object that lost its methods on the way (written as
 * JSON) must not quietly put the data in the cookie instead.
 */
export function sessionConfig(options: SessionSettings, dev: boolean): SessionConfig {
  const cookie = options.cookie ?? SESSION_COOKIE
  const store = options.store ?? SESSION_STORE
  if (store !== 'cookie' && store !== 'kv' && !isSessionStore(store))
    throw new Error(
      "[fyrqo] app.session.store: 'cookie', 'kv', or a SessionStore (an object with get, set and delete). A store object in fyrqo.config.ts can't reach the built server: pass it where the handler is made.",
    )
  return {
    cookie: dev ? cookie.replace(/^__Host-/, '') : cookie,
    maxAge: options.maxAge ?? SESSION_MAX_AGE,
    idle: options.idle ?? SESSION_IDLE,
    secretEnv: options.secretEnv ?? SESSION_SECRET_ENV,
    store,
    ...(dev ? { dev } : {}),
  }
}

/**
 * The store of `config`, made once per handler: `undefined` for sessions in the cookie, `ctx.kv`'s for `'kv'`, else
 * the app's own.
 */
export function sessionStoreOf(
  config: SessionConfig,
  kv: KvStore | undefined,
): SessionStore | undefined {
  if (config.store === 'cookie') return undefined
  if (config.store !== 'kv') return config.store
  if (!kv)
    throw new Error("[fyrqo] app.session.store 'kv' needs ctx.kv (`data.kv` in fyrqo.config.ts)")
  return kvSessionStore(kv)
}

/** Whose sessions these are (`regenerate({ owner })`), in the app's `ctx.kv`: made once per handler. */
const sessionOwners = ({ store, maxAge, dev }: SessionConfig, kv: () => KvStore): Owners =>
  ownersOf(kv, {
    maxAge,
    dev: dev === true,
    outlive: store === 'cookie' || (store !== 'kv' && !forgetful.has(store)),
  })

/** The stores that failed to prolong a session, told once each. */
const unprolonged = new WeakSet<object>()

/**
 * The newest stored data with this request's own changes: the keys it set or deleted (`touched`), and the values it
 * changed in place since it read `before` (as JSON).
 */
function merged(
  before: string,
  own: SessionValues,
  touched: ReadonlySet<string>,
  newest: SessionValues,
): SessionValues {
  if (JSON.stringify(newest) === before) return own
  const was: SessionValues = JSON.parse(before)
  const out = { ...newest }
  for (const key of new Set([...touched, ...Object.keys(was), ...Object.keys(own)])) {
    if (!touched.has(key) && JSON.stringify(own[key]) === JSON.stringify(was[key])) continue
    if (Object.hasOwn(own, key)) out[key] = own[key]
    else delete out[key]
  }
  return out
}

/** `op` of the store, with a failure said as one: the request fails, it does not go on without the session. */
async function guarded<T>(op: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (cause) {
    throw new Error(`[fyrqo] session store: ${op} failed`, { cause })
  }
}

let devSecret: string | undefined

/**
 * The session keys: the platform binding or environment variable named `secretEnv`, comma-separated. In
 * development without one, a key for this process (sessions end on restart), with a warning.
 */
export function sessionSecrets(config: SessionConfig, platform: unknown, dev: boolean): string[] {
  const keys = sessionKeys(config, platform, dev)
  if (typeof keys === 'string') throw new Error(keys)
  return [...keys]
}

/** The keys last read, and what they gave: one value in a process, so it is parsed once, not per request. */
let lastKeys:
  | { raw: string; env: string; dev: boolean; keys: readonly string[] | string }
  | undefined

/**
 * `sessionSecrets`, or why there are none as a message: every request of an app without keys asks again, and a
 * thrown error a request (its stack captured each time) cost that app a fifth more memory under load.
 */
function sessionKeys(
  config: SessionConfig,
  platform: unknown,
  dev: boolean,
): readonly string[] | string {
  const bound = platformEnv(platform)?.[config.secretEnv]
  const raw = typeof bound === 'string' ? bound : (readEnv(config.secretEnv) ?? '')
  const last = lastKeys
  if (last && last.raw === raw && last.env === config.secretEnv && last.dev === dev)
    return last.keys
  const keys = parseKeys(raw, config.secretEnv, dev)
  lastKeys = { raw, env: config.secretEnv, dev, keys }
  return keys
}

function parseKeys(raw: string, env: string, dev: boolean): readonly string[] | string {
  const secrets = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  if (secrets.some((s) => s.length < SESSION_SECRET_LENGTH))
    return `[fyrqo] ${env}: each session key needs at least ${SESSION_SECRET_LENGTH} characters`
  if (secrets.length > 0) return secrets
  if (!dev)
    return `[fyrqo] sessions need keys: set ${env} (${SESSION_SECRET_LENGTH}+ random characters; comma-separated to rotate)`
  if (!devSecret) {
    devSecret = newId() + newId()
    console.warn(
      `[fyrqo] ${env} is not set: sessions use a key for this dev server, and end when it restarts`,
    )
  }
  return [devSecret]
}

/** A `ctx.session` that can't be used: any use throws `message` (sessions off, or no keys in production). */
export function unavailableSession(message: string): Session {
  const off = (): never => {
    throw new Error(message)
  }
  return {
    get id(): string {
      return off()
    },
    get isNew(): boolean {
      return off()
    },
    get: off,
    has: off,
    set: off,
    delete: off,
    regenerate: off,
    destroy: off,
    authAge: off,
  }
}

/** `ctx.session` without the sessions plugin: any use says how to turn it on. */
export const noSession: Session = unavailableSession(
  '[fyrqo] ctx.session needs the sessions plugin in fyrqo.config.ts: `plugins: [sessions()]`',
)

/** `ctx.session` of a request whose session could not be read, for its error page. */
const UNREAD = '[fyrqo] ctx.session: the session store failed, so this request has no session'
const unreadSession: Session = unavailableSession(UNREAD)

const unread = { session: unreadSession, peek: () => UNREAD, commit: () => null }

/** `ctx.session` in the render `revalidate` keeps for everybody. */
export const nobodysSession: Session = unavailableSession(
  '[fyrqo] ctx.session: a route with `revalidate` is rendered for everybody, so it has no session (read it in an island, or remove `revalidate`)',
)

/**
 * The request's session. Without usable keys, a session that throws why on use: the requests that don't use one
 * still work.
 */
export function requestSession(
  cookie: (name: string) => string | undefined,
  config: SessionConfig,
  platform: unknown,
  dev: boolean,
  onEvent: (event: string) => void = () => {},
  /** Where the data is (`sessionStoreOf`); none: in the cookie. */
  store?: SessionStore,
  /** Whose sessions they are (`sessionOwners`). */
  owners?: Owners,
): LoadedSession | Promise<LoadedSession> {
  const secrets = sessionKeys(config, platform, dev)
  // Without keys nothing is read: not the cookies, and no promise to wait for.
  if (typeof secrets === 'string') return unavailable(secrets)
  const raw = cookie(config.cookie)
  if (raw)
    return opened(raw, config, secrets, onEvent, store, owners).catch(
      (failure): LoadedSession => ({ ...unread, failure }),
    )
  // A visitor without a session: one is made if the request reads it, else nothing is.
  return new Unopened(() => sessionOf(null, undefined, config, secrets, onEvent, store, owners))
}

/** A session as a Rust endpoint gets it (`rust-endpoint.ts`). */
export interface SessionGiven {
  id: string
  isNew: boolean
  data: SessionValues
  /** When it last got a new id, in seconds. */
  signedIn: number | undefined
}

/** A new session, made when it is first read: most requests without one never read it. */
class Unopened implements LoadedSession {
  #made: LoadedSession | undefined
  readonly #make: () => LoadedSession
  constructor(make: () => LoadedSession) {
    this.#make = make
  }
  get session(): Session {
    this.#made ??= this.#make()
    return this.#made.session
  }
  peek(): SessionGiven | string {
    this.#made ??= this.#make()
    return this.#made.peek()
  }
  // Never read, so never written: a new session with nothing in it sends no cookie.
  commit(): string | null | Promise<string | null> {
    return this.#made ? this.#made.commit() : null
  }
}

/** Sessions without usable keys, by why: one each, not one per request, as nothing in them changes. */
const unusable = new Map<string, LoadedSession>()

function unavailable(why: string): LoadedSession {
  let loaded = unusable.get(why)
  if (!loaded) {
    loaded = { session: unavailableSession(why), peek: () => why, commit: () => null }
    unusable.set(why, loaded)
  }
  return loaded
}

/** A session read from the request, and what it writes to the response. */
export interface LoadedSession {
  readonly session: Session
  /** The session the visitor came with, and whether anything has used it yet. None for a new one. */
  readonly known?: { used: boolean } | undefined
  /** The session's data, or why there is none. It counts as no use of the session. */
  peek(): SessionGiven | string
  /** The `Set-Cookie` value to send, if the session changed or must be kept alive; `null` otherwise. */
  commit(): string | null | Promise<string | null>
  /** What the store threw when the session was read: the request fails with it. */
  readonly failure?: unknown
}

/**
 * Reads the session from the request's cookies. A request without the cookie gets an empty session at once: there is
 * nothing to open or look up, and nothing to wait for, so an app that has sessions costs a visitor without one
 * almost nothing.
 */
export function loadSession(
  cookies: Record<string, string>,
  config: SessionConfig,
  secrets: readonly string[],
  /** Told of `session.regenerated` and `session.destroyed` (audit events). */
  onEvent: (event: string) => void = () => {},
  /** Where the data is (`sessionStoreOf`); none: in the cookie. */
  store?: SessionStore,
  /** Whose sessions they are (`sessionOwners`). */
  owners?: Owners,
): LoadedSession | Promise<LoadedSession> {
  const raw = cookies[config.cookie]
  if (!raw) return sessionOf(null, raw, config, secrets, onEvent, store, owners)
  return opened(raw, config, secrets, onEvent, store, owners)
}

/** The session a cookie carries. */
const opened = (
  raw: string,
  config: SessionConfig,
  secrets: readonly string[],
  onEvent: (event: string) => void,
  store: SessionStore | undefined,
  owners: Owners | undefined,
): Promise<LoadedSession> =>
  openPayload(raw, config, secrets, store, owners).then((payload) =>
    sessionOf(payload, raw, config, secrets, onEvent, store, owners),
  )

/** The payload of a session cookie, or `null` when it is invalid, timed out or ended on the server. */
async function openPayload(
  raw: string,
  config: SessionConfig,
  secrets: readonly string[],
  store: SessionStore | undefined,
  owners: Owners | undefined,
): Promise<Payload | null> {
  const t = now()
  const payload = await openSession(raw, secrets, config.cookie)
  // Past the absolute or the idle timeout: as if there were none.
  if (!payload || t - payload.c >= config.maxAge || t - payload.a >= config.idle) return null
  // A cookie without `s` (written before the store) carries data the store never held: it is not trusted.
  if (store && payload.s !== 1) return null
  /** Whether the owner's sessions were not ended since. Only a session with an owner costs a look. */
  const holds = payload.o === undefined ? true : (owners?.holds(payload) ?? false)
  if (!store) return holds === true || (await holds) ? payload : null
  // The data of a stored session: none there means it was ended on the server.
  const [data, live] = await Promise.all([guarded('get', () => store.get(payload.i)), holds])
  return live && isRecord(data) ? { ...payload, d: data } : null
}

let toldFull = false

/**
 * A browser drops a cookie that is too large without a word, and keeps the one before. So the request fails that would
 * send it: its answer must not say that something was saved. In development the log says it before that, once.
 */
function checkSize(size: number, data: SessionValues, dev: boolean | undefined): void {
  const tooLarge = size > COOKIE_MAX_BYTES
  if (!tooLarge && !(dev && size >= SESSION_COOKIE_FULL && !toldFull)) return
  const largest = Object.entries(data)
    .map(([key, value]) => ({ key, bytes: enc.encode(JSON.stringify(value)).length }))
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, 3)
    .map(({ key, bytes }) => `\`${key}\` (${bytes} bytes)`)
  const message = `[fyrqo] ctx.session: the session makes a cookie of ${size} bytes, and browsers take ${COOKIE_MAX_BYTES} at most. Its largest values: ${largest.join(', ')}. Keep its data on the server with \`sessions({ store: 'kv' })\`, or keep less in it.`
  if (tooLarge) throw new Error(message)
  toldFull = true
  console.warn(message)
}

/** Reads a value of a session's data. */
type ReadValue = (data: SessionValues, key: string) => unknown
const valueIn: ReadValue = (data, key) => data[key]

/**
 * Gives `payload` data of its own, and reads from it: a value that can change is a copy, made when it is first read. Most
 * requests read an id alone, and a copy of a large session takes longer than the rest of the read.
 */
function copying(payload: Payload, json: string): ReadValue {
  const given = payload.d
  payload.d = { ...given }
  let copy: SessionValues | undefined
  return (data, key) => {
    const value = data[key]
    if (typeof value !== 'object' || value === null || value !== given[key]) return value
    copy ??= JSON.parse(json)
    data[key] = copy?.[key]
    return data[key]
  }
}

/**
 * Keeps the data of a session in `store` for as long as it can live (a second at least: a TTL of 0 means "forever" to
 * some stores). Returns what its cookie carries: only the id.
 */
async function stored(store: SessionStore, state: Payload, live: number): Promise<Payload> {
  await guarded('set', () => store.set(state.i, state.d, { ttl: Math.max(1, live) }))
  return { ...state, d: {}, s: 1 }
}

const COOKIE: CookieOptions = { httpOnly: true, secure: true, sameSite: 'lax', path: '/' }

/** What stands in the header of a session's cookie behind its age, for the server in Duoryn that writes it too. */
export const SESSION_COOKIE_REST = serializeCookie('s', '', COOKIE).slice('s='.length)

/** Keeps `state`, seen now: the `Set-Cookie` value for it. */
async function setCookie(
  state: Payload,
  config: SessionConfig,
  secrets: readonly string[],
  store: SessionStore | undefined,
): Promise<string> {
  state.i ||= newId()
  state.a = now()
  const left = Math.max(0, state.c + config.maxAge - state.a)
  const sealed = store ? await stored(store, state, Math.min(left, config.idle)) : state
  const value = await sealSession(sealed, secrets[0] ?? '', config.cookie)
  if (!store) checkSize(config.cookie.length + value.length, state.d, config.dev)
  return serializeCookie(config.cookie, value, { ...COOKIE, maxAge: left })
}

const withId = readLate<() => string, Pick<Session, 'id'>>({ id: (idOf) => idOf() })
/** Who reads the session has used it. */
const withSession = readLate<
  { session: Session; known: { used: boolean } | undefined },
  Pick<LoadedSession, 'session'>
>({
  session({ session, known }) {
    if (known) known.used = true
    return session
  },
})

/** The session over `payload` (a new one when `null`), and what it writes to the response. */
function sessionOf(
  payload: Payload | null,
  raw: string | undefined,
  config: SessionConfig,
  secrets: readonly string[],
  onEvent: (event: string) => void,
  store: SessionStore | undefined,
  owners: Owners | undefined,
): LoadedSession {
  const claim = new Claim(owners, payload)
  /** Ids whose stored data goes when the answer is written: replaced by `regenerate`, or ended by `destroy`. */
  const gone: string[] = []
  const original =
    store && payload
      ? { id: payload.i, read: JSON.stringify(payload.d), signedIn: payload.r !== undefined }
      : undefined
  // A store may give the object it keeps. This request changes one of its own, and the store learns of it at the end.
  const read = original && payload ? copying(payload, original.read) : valueIn
  /** The keys this request set or deleted. */
  const touched = new Set<string>()
  /** `destroy` ended the session the request came with: one that is written after all has nothing of it. */
  let ended = false
  const t = now()
  // A new session's id is drawn when something reads it or it is written: '' until then.
  let state: Payload = payload ?? { i: '', d: {}, c: t, a: t }
  const idOf = (): string => (state.i ||= newId())
  let dirty = false
  let destroyed = false
  const own: Omit<Session, 'id'> = {
    isNew: !payload,
    get: (key) => read(state.d, key),
    has: (key) => Object.hasOwn(state.d, key),
    set(key, value) {
      state.d[key] = value
      touched.add(key)
      dirty = true
      destroyed = false
    },
    delete(key) {
      // Another request may have set it meanwhile.
      touched.add(key)
      if (Object.hasOwn(state.d, key)) {
        delete state.d[key]
        dirty = true
      }
    },
    async regenerate(options) {
      const whose = options ? await claim.renew(options) : undefined
      onEvent('session.regenerated')
      if (state.i) gone.push(state.i)
      state = { ...state, i: newId(), r: now(), ...whose }
      dirty = true
      destroyed = false
    },
    destroy(options) {
      claim.drop(options?.everywhere)
      onEvent('session.destroyed')
      if (state.i) gone.push(state.i)
      state = { i: '', d: {}, c: now(), a: now() }
      ended = true
      destroyed = true
      dirty = false
    },
    authAge: () => (state.r === undefined ? undefined : now() - state.r),
  }
  const session: Session = withId(own, idOf)
  // Kept alive: written again once a quarter of the idle time has passed, so busy sessions don't time out.
  const stale = () => now() - state.a >= Math.floor(config.idle / 4)
  // Synchronous when there is nothing to write, the common case: no promise for the response to wait on.
  const write = (): string | null | Promise<string> => {
    if (destroyed) return raw ? serializeCookie(config.cookie, '', { ...COOKIE, maxAge: 0 }) : null
    const empty = Object.keys(state.d).length === 0
    if (empty && !raw) return null
    if (!dirty && !stale()) return null
    return setCookie(state, config, secrets, store)
  }
  // The replaced or ended ids go first: a failure fails the request, so a signed-out session is never left
  // alive in the store behind an expired cookie.
  const settle = () => claim.settle().then(() => (store ? forget(store, gone) : undefined))
  const commit = () => (claim.ending || (store && gone.length) ? settle().then(write) : write())
  /** `commit`, unless the owner's sessions were ended meanwhile: a late answer must not bring this one back. */
  const commitOwned = async (): Promise<string | null> => {
    if (!(await claim.overtaken())) return commit()
    if (dirty) console.warn(ENDED)
    await settle()
    return null
  }
  const known = payload ? { used: false } : undefined
  const loaded: Omit<LoadedSession, 'session'> = {
    known,
    peek: () => ({ id: idOf(), isNew: !payload, data: state.d, signedIn: state.r }),
    commit() {
      if (!store || !original) {
        if (!claim.owned || (!dirty && !stale())) return commit()
        return dirty || !owners ? commitOwned() : prolonged(owners, commitOwned())
      }
      const changed = dirty || gone.length > 0 || destroyed
      if (!changed && !stale()) return null
      const own: Own = { ...original, data: state.d, touched, changed }
      const update = async (): Promise<string | null> => {
        if (!ended && (state.i === own.id || gone.includes(own.id))) {
          const newest = await newestWith(store, own, state.i !== own.id)
          if (!newest) return null
          state.d = newest
        }
        return commitOwned()
      }
      if (changed) return keyedWrite(store, own.id, () => paced(update))
      return prolonged(store, keyedWrite(store, own.id, update))
    },
  }
  return withSession(loaded, { session, known })
}

/** The session was read as it is, so the request goes on when keeping it alive fails. The next one tries again. */
const prolonged = (store: object, written: Promise<string | null>): Promise<string | null> =>
  written.catch((e) => {
    if (!unprolonged.has(store)) console.error('[fyrqo] a session was not prolonged:', e)
    unprolonged.add(store)
    return null
  })

/** Ends the stored sessions `ids`. Each is listed until it is gone: a refused one is tried again. */
async function forget(store: SessionStore, ids: string[]): Promise<void> {
  for (let id = ids[0]; id !== undefined; id = ids[0]) {
    const old = id
    await guarded('delete', () => store.delete(old))
    ids.shift()
  }
}

/** What a request read of a stored session, and made of it. */
interface Own {
  id: string
  /** The data it read, as JSON. */
  read: string
  /** The session had a `regenerate()` before this request. */
  signedIn: boolean
  data: SessionValues
  /** The keys it set or deleted. */
  touched: ReadonlySet<string>
  changed: boolean
}

/**
 * The newest stored data with this request's own changes: another request of the visitor may have changed the session
 * since this one read it. `null` when one ended it. A request that gave it a new id (`renewed`) and set values, such as
 * the second of two sign-ins at the same moment, then has a session of its own: these values, and none of the old one.
 * Not when the visitor was signed in before: that may have been the sign-out, and it wins.
 */
async function newestWith(
  store: SessionStore,
  own: Own,
  renewed: boolean,
): Promise<SessionValues | null> {
  const newest = await guarded('get', () => store.get(own.id))
  if (isRecord(newest)) return merged(own.read, own.data, own.touched, newest)
  const values = Object.entries(own.data).filter(([key]) => own.touched.has(key))
  if (renewed && !own.signedIn && values.length) return Object.fromEntries(values)
  if (own.changed) console.warn(ENDED)
  return null
}

const ENDED =
  '[fyrqo] ctx.session: another request ended the session while this one changed it, so the change is not kept'

/** Linked into an app's server entry only when it configures sessions. */
export const sessionsCode = {
  config: sessionConfig,
  store: sessionStoreOf,
  owners: sessionOwners,
  read: requestSession,
}
