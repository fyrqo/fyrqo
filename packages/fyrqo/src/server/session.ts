/**
 * `ctx.session` (RFC 0018): data kept for a visitor across requests, in an encrypted and signed cookie.
 *
 * The cookie holds `v1.` and the base64url of a 12-byte IV and the AES-256-GCM ciphertext of
 * `{"i":id,"d":data,"c":created,"a":lastSeen,"r":signedInAt}` (seconds). The key is HKDF-SHA256 of a secret
 * (salt `fyrqo/session`, info `aes-256-gcm`), and the cookie's name is the additional data, so a value can't be
 * moved to another cookie. The first secret encrypts; any listed secret decrypts, so keys rotate without
 * signing everyone out. The Rust runtime reads and writes the same format.
 */

import { readEnv } from '#config'
import {
  SESSION_COOKIE,
  SESSION_IDLE,
  SESSION_KV_PREFIX,
  SESSION_MAX_AGE,
  SESSION_SECRET_ENV,
  SESSION_STORE,
} from '#config/defaults'
import { base64url, unbase64url } from '#config/text'
import type { KvStore } from '#data'
import type { CookieOptions, Session, SessionValues } from '#router'
import type { SessionOptions } from '#spec'
import { serializeCookie } from './cookies.ts'
import { platformEnv } from './platform.ts'

interface Payload {
  i: string
  d: SessionValues
  c: number
  a: number
  r?: number
  /** `1`: the data is in the store (`app.session.store: 'kv'`), not here. */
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

const newId = (): string => base64url(crypto.getRandomValues(new Uint8Array(16)))
const now = (): number => Math.floor(Date.now() / 1000)

/** The resolved session settings. */
export interface SessionConfig {
  cookie: string
  maxAge: number
  idle: number
  secretEnv: string
  store: 'cookie' | 'kv'
}

/** `session` from the app options, with the defaults. In `fyrqo dev` on http the cookie has no `__Host-` prefix. */
export function sessionConfig(options: SessionOptions, dev: boolean): SessionConfig {
  const cookie = options.cookie ?? SESSION_COOKIE
  return {
    cookie: dev ? cookie.replace(/^__Host-/, '') : cookie,
    maxAge: options.maxAge ?? SESSION_MAX_AGE,
    idle: options.idle ?? SESSION_IDLE,
    secretEnv: options.secretEnv ?? SESSION_SECRET_ENV,
    store: options.store ?? SESSION_STORE,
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
  if (secrets.some((s) => s.length < 32))
    return `[fyrqo] ${env}: each session key needs at least 32 characters`
  if (secrets.length > 0) return secrets
  if (!dev)
    return `[fyrqo] sessions need keys: set ${env} (32+ random characters; comma-separated to rotate)`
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

/** `ctx.session` when `app.session` is not configured: any use says how to turn it on. */
export const noSession: Session = unavailableSession(
  '[fyrqo] ctx.session needs `app.session` in fyrqo.config.ts',
)

/**
 * The request's session. Without usable keys, a session that throws why on use: the requests that don't use one
 * still work.
 */
export function requestSession(
  cookies: () => Record<string, string>,
  config: SessionConfig,
  platform: unknown,
  dev: boolean,
  onEvent?: (event: string) => void,
  kv?: KvStore,
): LoadedSession | Promise<LoadedSession> {
  const secrets = sessionKeys(config, platform, dev)
  // Without keys nothing is read: not the cookies, and no promise to wait for.
  if (typeof secrets === 'string') return unavailable(secrets)
  return loadSession(cookies(), config, secrets, onEvent, kv)
}

/** Sessions without usable keys, by why: one each, not one per request, as nothing in them changes. */
const unusable = new Map<string, LoadedSession>()

function unavailable(why: string): LoadedSession {
  let loaded = unusable.get(why)
  if (!loaded) {
    loaded = { session: unavailableSession(why), commit: () => null }
    unusable.set(why, loaded)
  }
  return loaded
}

/** A session read from the request, and what it writes to the response. */
export interface LoadedSession {
  session: Session
  /** The `Set-Cookie` value to send, if the session changed or must be kept alive; `null` otherwise. */
  commit(): string | null | Promise<string | null>
}

/** Reads the session from the request's cookies. */
export async function loadSession(
  cookies: Record<string, string>,
  config: SessionConfig,
  secrets: readonly string[],
  /** Told of `session.regenerated` and `session.destroyed` (audit events). */
  onEvent: (event: string) => void = () => {},
  /** `ctx.kv`, for `store: 'kv'`. */
  kv?: KvStore,
): Promise<LoadedSession> {
  const t = now()
  const raw = cookies[config.cookie]
  let payload = raw ? await openSession(raw, secrets, config.cookie) : null
  // Past the absolute or the idle timeout: as if there were none.
  if (payload && (t - payload.c >= config.maxAge || t - payload.a >= config.idle)) payload = null
  const store = config.store === 'kv' ? kv : undefined
  if (config.store === 'kv' && !store)
    throw new Error("[fyrqo] app.session.store 'kv' needs ctx.kv (`data.kv` in fyrqo.config.ts)")
  // The data of a stored session: none there means it was ended on the server.
  if (payload && store) {
    const data =
      payload.s === 1 ? await store.get<SessionValues>(SESSION_KV_PREFIX + payload.i) : null
    payload = data && typeof data === 'object' ? { ...payload, d: data } : null
  }
  /** Ids whose stored data goes when the answer is written: replaced by `regenerate`, or ended by `destroy`. */
  const gone: string[] = []
  const isNew = !payload
  let state: Payload = payload ?? { i: newId(), d: {}, c: t, a: t }
  let dirty = false
  let destroyed = false
  const session: Session = {
    get id() {
      return state.i
    },
    isNew,
    get: (key) => state.d[key],
    has: (key) => Object.hasOwn(state.d, key),
    set(key, value) {
      state.d[key] = value
      dirty = true
      destroyed = false
    },
    delete(key) {
      if (Object.hasOwn(state.d, key)) {
        delete state.d[key]
        dirty = true
      }
    },
    async regenerate() {
      onEvent('session.regenerated')
      gone.push(state.i)
      state = { ...state, i: newId(), r: now() }
      dirty = true
      destroyed = false
    },
    destroy() {
      onEvent('session.destroyed')
      gone.push(state.i)
      state = { i: newId(), d: {}, c: now(), a: now() }
      destroyed = true
      dirty = false
    },
    authAge: () => (state.r === undefined ? undefined : now() - state.r),
  }
  const options: CookieOptions = { httpOnly: true, secure: true, sameSite: 'lax', path: '/' }
  return {
    session,
    async commit() {
      if (store) for (const id of gone.splice(0)) await store.delete(SESSION_KV_PREFIX + id)
      if (destroyed)
        return raw ? serializeCookie(config.cookie, '', { ...options, maxAge: 0 }) : null
      const empty = Object.keys(state.d).length === 0
      if (empty && !raw) return null
      // Kept alive: written again once a quarter of the idle time has passed, so busy sessions don't time out.
      const stale = now() - state.a >= Math.floor(config.idle / 4)
      if (!dirty && !stale) return null
      state.a = now()
      const left = Math.max(0, state.c + config.maxAge - state.a)
      let sealed: Payload = state
      if (store) {
        // The store keeps the data as long as the session can live; the cookie carries only the id.
        await store.set(SESSION_KV_PREFIX + state.i, state.d, { ttl: Math.min(left, config.idle) })
        sealed = { ...state, d: {}, s: 1 }
      }
      return serializeCookie(
        config.cookie,
        await sealSession(sealed, secrets[0] ?? '', config.cookie),
        {
          ...options,
          maxAge: left,
        },
      )
    },
  }
}
