import { PREFERENCES_COOKIE, PREFERENCES_MAX_AGE, PREFERENCES_STORAGE_KEY } from '#config/defaults'
import { PREFERENCES_KEY, PREFS_KEY } from '#config/keys'
import { currentScope, Signal } from '#core'

/** A preference as the build and both runtimes see it. */
export interface PreferenceDeclaration {
  name: string
  values: readonly string[]
  default: string
  /** Set on `<html>`: `data-text-size` for `textSize`. */
  attribute: string
}

export interface PreferenceOptions<V extends string> {
  values: readonly V[]
  default: NoInfer<V>
  /** The `<html>` attribute it is rendered as. Default `data-` and the name in kebab case. */
  attribute?: string
}

/** Every declared preference: the build reads it to render them in both runtimes. */
const REGISTRY = PREFERENCES_KEY
/** The request's values (set by the server for each render). */
const REQUEST = PREFS_KEY

/** The preferences declared so far, in declaration order. */
export function declaredPreferences(): PreferenceDeclaration[] {
  const g = globalThis as Record<symbol, Map<string, PreferenceDeclaration> | undefined>
  return [...(g[REGISTRY]?.values() ?? [])]
}

/** Where preferences are kept in the browser: the cookie, its age in seconds, the `localStorage` key. */
type Kept = [cookie: string, maxAge: number, storageKey: string]
declare const __FYRQO_PREFERENCES__: Kept
const DEFAULTS: Kept = [PREFERENCES_COOKIE, PREFERENCES_MAX_AGE, PREFERENCES_STORAGE_KEY]
/** What the build configured (`preferences` in the config); the defaults where no build defined it (tests). */
const [COOKIE, MAX_AGE, STORAGE_KEY]: Kept = (() => {
  try {
    return __FYRQO_PREFERENCES__
  } catch {
    return DEFAULTS
  }
})()

const browser = (): boolean => typeof document !== 'undefined' && !currentScope()

function saved(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Record<string, string>
  } catch {
    return {}
  }
}

class PreferenceSignal<V extends string> extends Signal<V> {
  constructor(readonly declaration: PreferenceDeclaration) {
    super(declaration.default as V)
  }

  /** On the server, the request's value; in the browser, the signal's. */
  override get value(): V {
    const request = currentScope()?.data.get(REQUEST) as Record<string, string> | undefined
    if (request) return (request[this.declaration.name] ?? this.declaration.default) as V
    return super.value
  }

  /** Sets it for this reader: `<html>`, the cookie the server reads, and every open tab. */
  override set value(next: V) {
    const d = this.declaration
    if (!d.values.includes(next) || !browser()) return
    super.value = next
    document.documentElement.setAttribute(d.attribute, next)
    const all = { ...saved(), [d.name]: next }
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(all))
    } catch {
      // storage off (private mode): the cookie still keeps it
    }
    const value = new URLSearchParams(all).toString()
    // biome-ignore lint/suspicious/noDocumentCookie: one small cookie, read by the server
    document.cookie = `${COOKIE}=${encodeURIComponent(value)};path=/;max-age=${MAX_AGE};samesite=lax`
  }
}

/**
 * A reader preference (text size, density, motion…): the server renders it into the first HTML
 * as an attribute of `<html>`, so CSS styles the page right from the first paint, with no flash.
 * Kept in one cookie (read by the server) and `localStorage` (prerendered pages read it before
 * paint), and in sync across tabs.
 *
 *   export const textSize = preference('textSize', { values: ['normal', 'large'], default: 'normal' })
 *   // CSS: html[data-text-size='large'] { font-size: 1.25rem }
 *   textSize.value = 'large'
 */
export function preference<V extends string>(
  name: string,
  options: PreferenceOptions<V>,
): Signal<V> {
  const declaration: PreferenceDeclaration = {
    name,
    values: options.values,
    default: options.default,
    attribute: options.attribute ?? `data-${name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`,
  }
  const g = globalThis as Record<symbol, Map<string, PreferenceDeclaration> | undefined>
  if (!g[REGISTRY]) g[REGISTRY] = new Map()
  g[REGISTRY].set(name, declaration)
  const s = new PreferenceSignal<V>(declaration)
  if (browser()) {
    const own = (v: string | null | undefined): v is V => !!v && options.values.includes(v as V)
    // The value the page was rendered with (server or head script), else this tab's last choice.
    const html = document.documentElement.getAttribute(declaration.attribute)
    const initial = own(html) ? html : saved()[name]
    if (own(initial)) setRaw(s, initial)
    addEventListener('storage', (e: Event) => {
      if ((e as StorageEvent).key !== STORAGE_KEY) return
      const v = saved()[name]
      if (own(v) && v !== s.peek()) {
        setRaw(s, v)
        document.documentElement.setAttribute(declaration.attribute, v)
      }
    })
  }
  return s
}

/** Sets the signal without saving (the value came from the page or another tab). */
function setRaw<V extends string>(s: PreferenceSignal<V>, v: V): void {
  const set = Object.getOwnPropertyDescriptor(Signal.prototype, 'value')?.set
  set?.call(s, v)
}
