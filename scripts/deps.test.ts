/**
 * Every published package declares what its source imports. An undeclared import works in this workspace and in
 * most installs (another package pulls it in), then fails in an app whose install happens not to have it: `fyrqo`
 * imported `@fyrqo/spec` without declaring it (0.6.1). With one package (RFC 0010) the areas of `fyrqo` share its
 * `dependencies`; platform tools (`wrangler`, the Workers types, `@tauri-apps/api`) are optional peers, installed
 * only by the apps that use that platform. Dynamic imports are left out: they are the optional ones.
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

test('fyrqo: platform tools are optional peers, and nothing else is a peer', () => {
  const pkg = manifest('packages/fyrqo')
  const peers = Object.keys(pkg.peerDependencies ?? {}).sort()
  expect(peers).toEqual(['@cloudflare/workers-types', '@tauri-apps/api', 'wrangler'])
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
