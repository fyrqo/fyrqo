// Every option both runtimes are given (the shared spec's options) is read by both: an option one runtime ignores is
// drift the types can't see, since both sides are generated from the same definition. Options only one runtime has
// a use for are listed below, each with why.
import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dir, '..')

/** The spec's objects whose fields are options the runtimes act on. */
const OPTIONS = [
  'AppOptions',
  'ServeOptions',
  'CorsOptions',
  'DataOptions',
  'DriverOptions',
  'CacheOptions',
  'CacheStoreOptions',
  'RevalidateDefaults',
  'I18nOptions',
  'I18nRouting',
  'I18nCookie',
  'IslandOptions',
  'LimitOptions',
  'CompressionOptions',
  'RateLimitRule',
  'RealtimeOptions',
  'SessionOptions',
  'ShutdownOptions',
  'TlsOptions',
  'AdminOptions',
  'FetchOptions',
  'StaticOptions',
  'PreferencesOptions',
  'ImageOptions',
  'RouteLists',
  'PathRule',
  'HeaderRule',
  'Builtin',
]

/** Options one runtime has no use for, and why. */
const ONE_SIDED: Record<string, string> = {
  'ServeOptions.perProcess':
    'TS workers are processes, so it warns that in-memory state is split; Rust workers are threads of one process',
  'ServeOptions.aside':
    'a JavaScript process has one thread for its requests; Rust gives long calculations threads of their own',
  'ServeOptions.restartDelay':
    'TS workers are processes (Deno: threads) a supervisor starts again; Rust workers are threads of one process',
  'CacheOptions.maxHosts':
    'TS bounds the hosts it remembers for stores without keys(); the Rust stores list their keys',
  'FetchOptions.idlePerHost':
    "the Rust server's connection pool; Bun, Node and Deno keep their own, which their `fetch` doesn't let an app size",
  'FetchOptions.idleMs':
    "the Rust server's connection pool; Bun, Node and Deno keep their own, which their `fetch` doesn't let an app size",
  'IslandOptions.lifecycle': 'the build includes the same event reporter in both runtimes’ loader',
  'IslandOptions.visibleMargin': 'the browser loader’s, inlined by the build',
  'IslandOptions.idleTimeout': 'the browser loader’s, inlined by the build',
  'IslandOptions.idleFallback': 'the browser loader’s, inlined by the build',
}

const sources = async (dirs: string[], skip: RegExp): Promise<string> => {
  let text = ''
  for (const dir of dirs)
    for await (const f of new Bun.Glob('**/*.{ts,rs}').scan({ cwd: join(root, dir) }))
      if (!skip.test(f)) text += readFileSync(join(root, dir, f), 'utf8')
  return text
}
const snake = (s: string): string => s.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)
const RUST_KEYWORDS = new Set(['type', 'static', 'ref', 'move'])
const literal = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

test('every shared option is read by both runtimes, or says why not', async () => {
  const schema: { $defs: Record<string, { properties?: Record<string, unknown> }> } = JSON.parse(
    readFileSync(join(root, 'packages/fyrqo/spec/schema.json'), 'utf8'),
  )
  const rust = await sources(
    ['crates/fyrqo/src', 'crates/fyrqo-server/src', 'crates/fyrqo-worker/src'],
    /(^|\/)(spec|defaults)\.rs$/,
  )
  const ts = await sources(['packages/fyrqo/src'], /^(spec\/types\.ts|cli\/|compiler\/)/)
  const drift: string[] = []
  for (const name of OPTIONS) {
    const def = schema.$defs[name]
    expect(def, `${name} is in the spec`).toBeDefined()
    for (const key of Object.keys(def?.properties ?? {})) {
      const id = `${name}.${key}`
      if (ONE_SIDED[id]) continue
      const field = RUST_KEYWORDS.has(snake(key)) ? `r#${snake(key)}` : snake(key)
      // A field (`.max_age`), or a key read from a JSON value (`"maxAge"`).
      const inRust = new RegExp(`\\.${literal(field)}\\b|"${literal(key)}"`).test(rust)
      // A property read (`.maxAge`), declared (`maxAge?:`), or destructured (`{ maxAge, … } =`).
      const inTs = new RegExp(
        `\\.${literal(key)}\\b|\\b${literal(key)}\\??:|\\{[^}]*\\b${literal(key)}\\b[^}]*\\}\\s*=`,
      ).test(ts)
      if (!inRust || !inTs)
        drift.push(`${id}: ${inRust ? '' : 'Rust '}${inTs ? '' : 'TS '}never reads it`)
    }
  }
  expect(drift).toEqual([])
  // A one-sided entry for an option that is gone, or now read by both, is stale.
  for (const id of Object.keys(ONE_SIDED)) {
    const [name = '', key = ''] = id.split('.')
    expect(Object.keys(schema.$defs[name]?.properties ?? {}), id).toContain(key)
  }
})
