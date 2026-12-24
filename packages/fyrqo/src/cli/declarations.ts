/**
 * What an app declares while its modules load, and the first bytes of a page need: its preferences (`preference()` from
 * `fyrqo/store`) and the stores that reflect fields (`persist.reflect`). Declaring fills a registry; the build loads
 * the modules and reads it.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { BuildConfig } from 'bun'
import type { ModuleFiles } from '#compiler'
import { isRecord } from '#config/guards'
import { PREFERENCES_KEY, REFLECT_KEY } from '#config/keys'
import { scriptJson } from '#config/text'
import { display } from './boundary.ts'
import type { ImportGraph } from './css-split.ts'
import type { ReflectedStore } from './head-scripts.ts'
import { reach } from './inventory.ts'
import { warnOnce } from './warn-once.ts'

/** A preference as the build sees it. */
interface DeclaredPreference {
  name: string
  values: string[]
  default: string
  attribute: string
}

interface Declarations {
  preferences: DeclaredPreference[]
  reflected: ReflectedStore[]
}

const KEYS = [PREFERENCES_KEY, REFLECT_KEY]
const FRAMEWORK = resolve(import.meta.dir, '..')
/** Where Fyrqo declares both: a module that imports neither has nothing to declare. */
const DECLARING = ['#store/preference', '#store/store'].map((m) =>
  Bun.resolveSync(m, import.meta.dir),
)

/**
 * The modules that declare something and that the server bundle has no code of: what nothing but an event handler
 * uses is only in the browser's.
 */
export function browserDeclarations(
  browser: ImportGraph,
  server: readonly string[],
  read: ModuleFiles['read'],
): string[] {
  const declares = (file: string): boolean => {
    const names = new Set([...(read(file)?.imports.values() ?? [])].map((i) => i.name))
    if (names.has('preference')) return true
    return names.has('defineStore') && /\breflect\s*:/.test(readFileSync(file, 'utf8'))
  }
  const importers = new Map<string, string[]>()
  for (const [file, imports] of browser)
    for (const imported of imports) {
      const known = importers.get(imported)
      if (known) known.push(file)
      else importers.set(imported, [file])
    }
  const bundled = new Set(server)
  return [...reach(DECLARING, importers)]
    .filter((file) => !bundled.has(file) && !file.startsWith(FRAMEWORK) && declares(file))
    .sort()
}

/** Loads each of `files` in a bundle of their own, made as the server's is. One that needs a browser is named. */
async function loadBrowserModules(
  files: readonly string[],
  bundle: BuildConfig,
  dir: string,
  root: string,
): Promise<void> {
  mkdirSync(dir, { recursive: true })
  const entry = join(dir, 'declared-entry.js')
  const list = files.map((file) => `() => import(${scriptJson(file)})`)
  writeFileSync(entry, `export default [${list.join(', ')}]\n`)
  const { success, logs } = await Bun.build({
    ...bundle,
    entrypoints: [entry],
    outdir: dir,
    naming: 'declared.js',
    sourcemap: 'none',
    throw: false,
  })
  const loads: unknown = success
    ? (await import(`${join(dir, 'declared.js')}?build=${performance.now()}`)).default
    : undefined
  for (const [i, file] of files.entries())
    try {
      const load: unknown = Array.isArray(loads) ? loads[i] : undefined
      if (typeof load !== 'function') throw new Error(logs[0]?.message)
      await load()
    } catch (error) {
      warnOnce(
        root,
        `${display(root, file)} declares a preference, or a store with \`persist.reflect\`, and the build could not load it: ${error instanceof Error ? error.message : error}. Pages do not have its attribute before the first paint. Move the declaration into a module of its own.`,
      )
    }
}

// The registries are global. Keep the short step that fills and reads them exclusive, also when separate apps compile
// and prerender concurrently.
let reading: Promise<unknown> = Promise.resolve()

/** What the app declares: in the server bundle `entry`, and in the modules that only the browser has. */
export async function declarations(
  outputs: readonly { text: () => Promise<string> }[],
  entry: string,
  browser: { files: readonly string[]; bundle: BuildConfig; dir: string; root: string },
): Promise<Declarations> {
  const texts = await Promise.all(outputs.map((o) => o.text()))
  const inServer = texts.some((text) => KEYS.some((key) => text.includes(String(key.description))))
  if (!inServer && !browser.files.length) return { preferences: [], reflected: [] }
  const read = async (): Promise<Declarations> => {
    // A dev rebuild: only what this build declares.
    for (const key of KEYS) Reflect.set(globalThis, key, new Map())
    if (inServer) await import(entry)
    if (browser.files.length)
      await loadBrowserModules(browser.files, browser.bundle, browser.dir, browser.root)
    return registered()
  }
  const result = reading.then(read)
  reading = result.catch(() => {})
  return result
}

function registered(): Declarations {
  const entries = (key: symbol): [unknown, unknown][] => {
    const found: unknown = Reflect.get(globalThis, key)
    return found instanceof Map ? [...found.entries()] : []
  }
  const text = (v: unknown): v is string => typeof v === 'string'
  const preferences = entries(PREFERENCES_KEY).flatMap(([, p]) =>
    isRecord(p) &&
    text(p.name) &&
    text(p.default) &&
    text(p.attribute) &&
    Array.isArray(p.values) &&
    p.values.every(text)
      ? [{ name: p.name, values: [...p.values], default: p.default, attribute: p.attribute }]
      : [],
  )
  const reflected = entries(REFLECT_KEY).flatMap(([id, persist]) =>
    text(id) && isRecord(persist) ? [{ id, persist }] : [],
  )
  return { preferences, reflected }
}
