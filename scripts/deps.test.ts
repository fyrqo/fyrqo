/**
 * Every published package declares what its source imports. An undeclared import works in this workspace and in
 * most installs (another package pulls it in), then fails in an app whose install happens not to have it: `fyrqo`
 * imported `@fyrqo/spec` without declaring it (0.6.1). With one package (RFC 0010) the areas of `fyrqo` share its
 * `dependencies`; platform tools (`wrangler`, the Workers types, `@tauri-apps/api`) are optional peers, installed
 * only by the apps that use that platform. Dynamic imports are left out: they are the optional ones.
 *
 * And `fyrqo` depends only on reviewed packages, within a budget for what they pull in (RFC 0013).
 */
import { expect, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { builtinModules } from 'node:module'
import { join } from 'node:path'
import { parseSync } from 'oxc-parser'

const ROOT = join(import.meta.dir, '..')
const PACKAGES = ['packages/fyrqo', 'packages/create-fyrqo']
const BUILTIN = new Set(builtinModules)

interface Manifest {
  name: string
  dependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  peerDependenciesMeta?: Record<string, { optional?: boolean }>
  optionalDependencies?: Record<string, string>
}

const manifest = (dir: string): Manifest =>
  JSON.parse(readFileSync(join(ROOT, dir, 'package.json'), 'utf8')) as Manifest

/** `@scope/name/sub` → `@scope/name`, `name/sub` → `name`. */
const packageOf = (spec: string): string =>
  spec
    .split('/')
    .slice(0, spec.startsWith('@') ? 2 : 1)
    .join('/')

const sources = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir, { recursive: true })
        .map(String)
        .filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.d.ts'))
        .map((f) => join(dir, f))
    : []

/** What a file imports or re-exports statically, read by the parser (code inside template strings is not imports). */
const staticImports = (file: string): string[] => {
  const { module } = parseSync(file, readFileSync(file, 'utf8'))
  return [
    ...module.staticImports.map((i) => i.moduleRequest.value),
    ...module.staticExports.flatMap((e) =>
      e.entries.flatMap((x) => (x.moduleRequest ? [x.moduleRequest.value] : [])),
    ),
  ]
}

test('every published package declares the packages its source imports', () => {
  const missing: string[] = []
  for (const dir of PACKAGES) {
    const pkg = manifest(dir)
    const declared = new Set([
      pkg.name,
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.peerDependencies ?? {}),
      ...Object.keys(pkg.optionalDependencies ?? {}),
    ])
    for (const file of [...sources(join(ROOT, dir, 'src')), ...sources(join(ROOT, dir, 'bin'))]) {
      for (const spec of staticImports(file)) {
        if (spec.startsWith('.') || spec.startsWith('#') || spec.startsWith('node:')) continue
        if (spec === 'bun' || spec.startsWith('bun:')) continue
        const dep = packageOf(spec)
        if (BUILTIN.has(dep) || declared.has(dep)) continue
        missing.push(`${pkg.name}: ${dep} (${file.slice(ROOT.length + 1)})`)
      }
    }
  }
  expect([...new Set(missing)]).toEqual([])
})

test('fyrqo: platform tools and og are optional peers, and nothing else is a peer', () => {
  const pkg = manifest('packages/fyrqo')
  const peers = Object.keys(pkg.peerDependencies ?? {}).sort()
  expect(peers).toEqual([
    '@cloudflare/workers-types',
    '@fontsource/inter',
    '@tauri-apps/api',
    'satori',
    'wrangler',
  ])
  for (const p of peers) {
    expect(pkg.peerDependenciesMeta?.[p]?.optional).toBe(true)
    expect(pkg.dependencies?.[p]).toBeUndefined()
  }
})

test('fyrqo depends on no @fyrqo/* package: they are its own areas now', () => {
  const pkg = manifest('packages/fyrqo')
  const all = { ...pkg.dependencies, ...pkg.peerDependencies, ...pkg.optionalDependencies }
  expect(Object.keys(all).filter((d) => d.startsWith('@fyrqo/'))).toEqual([])
})

/**
 * `fyrqo`'s required dependencies and why each is there (RFC 0013). Adding one means adding it here, where a review
 * sees the reason. A feature with a large tree makes its packages optional peers instead (`fyrqo add <feature>`).
 */
const REVIEWED: Record<string, string> = {
  'oxc-parser': "the compiler's parser for TS and TSX (native, from the Oxc project)",
  'magic-string': 'source edits with source maps in the compiler',
  '@jsquash/avif': '<Image>: AVIF encoding (Squoosh codecs, wasm)',
  '@jsquash/jpeg': '<Image>: JPEG decoding and encoding',
  '@jsquash/oxipng': '<Image>: lossless PNG optimisation',
  '@jsquash/png': '<Image>: PNG decoding and encoding',
  '@jsquash/resize': '<Image>: resizing to each width',
  '@jsquash/webp': '<Image>: WebP encoding',
  '@resvg/resvg-wasm': 'app icons and og images: SVG to PNG (wasm)',
}

/** How many packages `fyrqo`'s required dependencies may install, themselves included (RFC 0013). */
const TRANSITIVE_BUDGET = 16

type LockEntry = [
  string,
  string,
  { dependencies?: Record<string, string>; optionalDependencies?: Record<string, string> }?,
]

/** The packages `fyrqo`'s required dependencies install, by bun.lock key (a platform binary counts once). */
function installedBy(deps: string[]): Set<string> {
  // bun.lock is JSON with trailing commas.
  const text = readFileSync(join(ROOT, 'bun.lock'), 'utf8').replace(/,(\s*[}\]])/g, '$1')
  const lock: { packages: Record<string, LockEntry> } = JSON.parse(text)
  const seen = new Set<string>()
  const visit = (key: string): void => {
    if (seen.has(key)) return
    const entry = lock.packages[key]
    if (!entry) return
    seen.add(key)
    const meta = entry[2] ?? {}
    for (const dep of Object.keys(meta.dependencies ?? {}))
      visit(lock.packages[`${key}/${dep}`] ? `${key}/${dep}` : dep)
    // Optional dependencies are the platform builds of a native package: an install gets one of them.
    if (Object.keys(meta.optionalDependencies ?? {}).length) seen.add(`${key} (platform build)`)
  }
  for (const dep of deps) visit(dep)
  return seen
}

test('fyrqo depends only on reviewed packages', () => {
  const deps = Object.keys(manifest('packages/fyrqo').dependencies ?? {}).sort()
  expect(deps).toEqual(Object.keys(REVIEWED).sort())
})

test("fyrqo's required dependencies stay within the install budget", () => {
  const installed = installedBy(Object.keys(manifest('packages/fyrqo').dependencies ?? {}))
  expect(installed.size, [...installed].sort().join(', ')).toBeLessThanOrEqual(TRANSITIVE_BUDGET)
  // The count really comes from the lock: every reviewed package is in it.
  for (const name of Object.keys(REVIEWED)) expect(installed.has(name)).toBe(true)
})
