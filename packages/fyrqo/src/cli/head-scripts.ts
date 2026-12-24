/**
 * Before-paint scripts (RFC 0014): each module of `app.beforePaint`, bundled into one minified script with no
 * imports left, which both runtimes write into every page's `<head>`. They block rendering, so they are checked.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import type { BunPlugin } from 'bun'

export interface BeforePaintBuild {
  /** `app.beforePaint`, as written: paths resolve from `root`, anything else is a package specifier. */
  modules: readonly string[]
  /** Modules Fyrqo writes (`persist.reflect`), by name: they run first, so an app's module can read what they set. */
  generated?: readonly { name: string; source: string }[]
  maxBytes: number
  root: string
  /** Where the entry files go (the build's cache). */
  dir: string
  define: Record<string, string>
  plugins: BunPlugin[]
}

/** A built before-paint script, and which module it is (for messages). */
export interface BeforePaintScript {
  where: string
  code: string
}

/**
 * Minified code as it can stand in `<script>`: a `</script` inside it would end the element, and `<!--` can keep a later
 * one from ending it. Minified, both only occur in strings, templates and regular expressions: `<\/` means the same in
 * each (a regular expression has its `/` escaped already), and so does `\x3C` (in Unicode mode too).
 */
export const inlineCode = (code: string): string =>
  code
    .trim()
    .replace(/<\/(script)/gi, '<\\/$1')
    .replaceAll('<!--', '\\x3C!--')

/** Each module's script, in order; an error names the module and what's wrong. */
export async function beforePaintScripts(b: BeforePaintBuild): Promise<BeforePaintScript[]> {
  const generated = b.generated ?? []
  if (b.modules.length === 0 && generated.length === 0) return []
  mkdirSync(b.dir, { recursive: true })
  const modules = [
    ...generated.map(({ name, source }) => {
      const file = join(b.dir, `${name}.module.ts`)
      writeFileSync(file, source)
      return { where: name, target: file }
    }),
    ...b.modules.map((spec) => ({
      where: `app.beforePaint '${spec}'`,
      target: spec.startsWith('.') || isAbsolute(spec) ? resolve(b.root, spec) : spec,
    })),
  ]
  const out: BeforePaintScript[] = []
  for (const [i, { where, target }] of modules.entries()) {
    const entry = join(b.dir, `${i}.ts`)
    writeFileSync(entry, `import run from ${JSON.stringify(target)}\nrun()\n`)
    const built = await Bun.build({
      entrypoints: [entry],
      root: b.root,
      target: 'browser',
      // One script that runs as it is parsed: nothing of it is a module.
      format: 'iife',
      minify: true,
      define: b.define,
      plugins: b.plugins,
      throw: false,
    })
    if (!built.success)
      throw new Error(
        `${where}:\n${[...new Set(built.logs.map((l) => `  ${l.message}`))].join('\n')}`,
      )
    const code = inlineCode((await built.outputs[0]?.text()) ?? '')
    if (/\bimport\s*\(/.test(code))
      throw new Error(
        `${where}: \`import()\` can't load before the first paint. Everything it needs must be in the script`,
      )
    const bytes = new TextEncoder().encode(code).length
    if (bytes > b.maxBytes)
      throw new Error(
        `${where} is ${bytes} bytes once minified, over ${b.maxBytes} (\`app.beforePaintMaxBytes\`): these scripts block rendering, so keep them small`,
      )
    out.push({ where, code })
  }
  return out
}

/** A store whose `persist.reflect` the build writes a before-paint script for, as `defineStore` declared it. */
export interface ReflectedStore {
  id: string
  persist: {
    storage?: unknown
    key?: unknown
    version?: unknown
    maxAge?: unknown
    reflect?: unknown
  }
}

/**
 * The source of the before-paint module that sets every reflected field from its store's saved copy (it reads the
 * copy with `store()`, so the storage format stays in one place), or `undefined` when no store reflects.
 */
export function reflectModule(stores: readonly ReflectedStore[]): string | undefined {
  if (stores.length === 0) return undefined
  const list = stores.map(({ id, persist }) => {
    const storage = persist.storage ?? 'local'
    if (storage !== 'local' && storage !== 'session')
      throw new Error(
        `store '${id}': persist.reflect needs local or session storage, which can be read before the first paint`,
      )
    const read: Record<string, unknown> = { storage }
    for (const k of ['key', 'version', 'maxAge'] as const)
      if (persist[k] !== undefined) read[k] = persist[k]
    return [id, read, persist.reflect]
  })
  return `import { beforePaint, reflect, root, store } from 'fyrqo/before-paint'
const stores = ${JSON.stringify(list)}
export default beforePaint(() => {
  for (const [id, read, fields] of stores) {
    const data = store(id, read)
    if (data) for (const [field, to] of Object.entries(fields)) if (Object.hasOwn(data, field)) reflect(root(), to, data[field])
  }
})
`
}
