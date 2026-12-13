/**
 * `fyrqo/before-paint` (RFC 0014): what a before-paint module uses to read the browser's state and put it on the page
 * before the first paint. The build bundles each module listed in `app.beforePaint` into an inline script in
 * `<head>`. Each helper is its own export, so a script carries only the ones it uses.
 */
import { STORE_VERSION } from '#config/defaults'
import { BOOT_KEY } from '#config/keys'
import { openEnvelope } from './envelope.ts'

/**
 * A before-paint module's default export: `export default beforePaint(() => { … })`. The build runs it in `<head>`;
 * an exception skips only this script (and is shown in development).
 */
export function beforePaint(fn: () => void): () => void {
  return () => {
    try {
      fn()
    } catch (e) {
      if (import.meta.env.DEV) console.error('[fyrqo] a before-paint script failed:', e)
    }
  }
}

/** `document.documentElement`: where attributes and CSS variables go. */
export const root = (): HTMLElement => document.documentElement

const read = (area: 'localStorage' | 'sessionStorage', key: string): string | null => {
  try {
    return globalThis[area].getItem(key)
  } catch {
    // Storage off, or blocked (private mode, a sandboxed frame).
    return null
  }
}

/** The string in `localStorage` under `key`, or `null`; never throws. */
export const local = (key: string): string | null => read('localStorage', key)

/** The string in `sessionStorage` under `key`, or `null`; never throws. */
export const session = (key: string): string | null => read('sessionStorage', key)

/** The value stored under `key` parsed as JSON, or `null` when missing or invalid. */
export function json(key: string, storage: 'local' | 'session' = 'local'): unknown {
  try {
    return JSON.parse((storage === 'local' ? local : session)(key) ?? 'null')
  } catch {
    return null
  }
}

/** Where a persisted store is saved, as its `persist` options say. */
export interface SavedStore {
  /** `persist.storage`: `'local'` (default) or `'session'`; asynchronous storage can't be read before the paint. */
  storage?: 'local' | 'session'
  /** `persist.key`. Default `fyrqo:<id>`. */
  key?: string
  /** `persist.version`: a copy of another version is ignored. */
  version?: number
  /** `persist.maxAge`: an older copy is ignored. */
  maxAge?: number
}

/**
 * The saved data of `defineStore(id, …, { persist })`, or `null`: none, unreadable, expired or of another version.
 * Pass the store's `persist` options that differ from the defaults.
 */
export function store(id: string, options: SavedStore = {}): Record<string, unknown> | null {
  return openEnvelope(json(options.key ?? `fyrqo:${id}`, options.storage), {
    version: options.version ?? STORE_VERSION,
    maxAge: options.maxAge,
  })
}

/** A cookie's value, or `null`. */
export function cookie(name: string): string | null {
  for (const part of document.cookie.split('; ')) {
    const i = part.indexOf('=')
    if (part.slice(0, i) === name) {
      try {
        return decodeURIComponent(part.slice(i + 1))
      } catch {
        return part.slice(i + 1)
      }
    }
  }
  return null
}

/** Whether a media query matches: `media('(prefers-color-scheme: dark)')`. */
export const media = (query: string): boolean => matchMedia(query).matches

/**
 * Runs `fn` once the document is parsed, before islands start (deferred and module scripts run after this). Once
 * per page load: after a client navigation, listen to `fyrqo:navigate-end` to run again.
 */
export function ready(fn: () => void): void {
  if (document.readyState !== 'loading') fn()
  else
    document.addEventListener('readystatechange', function once() {
      document.removeEventListener('readystatechange', once)
      fn()
    })
}

/**
 * Where `reflect` puts a value: an attribute (`'data-mode'`, or `{ attribute, omit }` with values that leave it off)
 * or a CSS custom property (`{ property: '--sidebar-width' }`).
 */
export type ReflectTarget =
  | string
  | { attribute: string; omit?: readonly unknown[] }
  | { property: string }

/**
 * Puts `value` on `el` as `persist.reflect` does: `true` is an empty attribute; `null`, `undefined`, `false` and an
 * omitted value remove it. A property gets the value as text.
 */
export function reflect(el: HTMLElement, to: ReflectTarget, value: unknown): void {
  if (typeof to === 'object' && 'property' in to) {
    if (value == null) el.style.removeProperty(to.property)
    else el.style.setProperty(to.property, String(value))
    return
  }
  const name = typeof to === 'string' ? to : to.attribute
  if (value == null || value === false || (typeof to === 'object' && to.omit?.includes(value)))
    el.removeAttribute(name)
  else el.setAttribute(name, value === true ? '' : String(value))
}

/** Hands a JSON value to the page's runtime: `bootValue(name)` from `fyrqo/store` reads it. */
export function set(name: string, value: unknown): void {
  const values: unknown = Reflect.get(globalThis, BOOT_KEY)
  if (values instanceof Map) values.set(name, value)
  else Reflect.set(globalThis, BOOT_KEY, new Map([[name, value]]))
}
