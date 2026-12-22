/**
 * Emits `.d.ts` declarations for every public package (`fyrqo`) into `<package>/dist/`.
 *
 * Packages publish their TypeScript source (bundled by `fyrqo build` with Bun) plus these
 * declarations, which every export points at with a `types` condition. A user's TypeScript
 * reads the declarations, so it works whatever their tsconfig (no `allowImportingTsExtensions`
 * needed, no type errors from our sources under stricter settings).
 *
 *   bun scripts/build-types.ts          # build
 *   bun scripts/build-types.ts --check  # also verify every export has its declaration
 */
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { buildVite } from './build-vite.ts'
import { measureSizes, type Size } from './size-check.ts'

const root = join(import.meta.dir, '..')
const out = join(root, '.fyrqo', 'types')

rmSync(out, { recursive: true, force: true })
const tsc = Bun.spawnSync(['bunx', 'tsc', '-p', 'tsconfig.build.json'], {
  cwd: root,
  stdio: ['ignore', 'inherit', 'inherit'],
})
if (tsc.exitCode !== 0) throw new Error('Declaration build failed')

type Exports = Record<string, string | { types?: string; default?: string }>
const problems: string[] = []
let count = 0
for (const rel of new Bun.Glob('packages/**/package.json').scanSync(root)) {
  if (rel.includes('node_modules')) continue
  const dir = join(root, dirname(rel))
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
    name: string
    private?: boolean
    exports?: Exports
    imports?: Exports
    bin?: unknown
  }
  if (pkg.private || !pkg.exports) continue
  const from = join(out, dirname(rel).replace(/^packages\//, ''), 'src')
  if (!existsSync(from)) {
    // create-fyrqo is a CLI with no importable API; any other package must have declarations.
    if (!pkg.bin)
      problems.push(`${pkg.name}: no declarations built (add it to tsconfig.build.json)`)
    continue
  }
  rmSync(join(dir, 'dist'), { recursive: true, force: true })
  cpSync(from, join(dir, 'dist'), { recursive: true })
  if (pkg.name === 'fyrqo') await buildVite(dir)
  count++
  // The `imports` map too: the declarations reach the other areas through `#core`, `#router`, …
  const entries = Object.entries({ ...pkg.exports, ...pkg.imports }).filter(
    ([e]) => !e.includes('*'),
  )
  for (const [entry, target] of entries) {
    // JSON files are typed by TypeScript itself (resolveJsonModule).
    if (typeof target === 'string' && target.endsWith('.json')) continue
    const types = typeof target === 'string' ? undefined : target.types
    if (!types) problems.push(`${pkg.name} "${entry}": no types condition`)
    else if (!existsSync(join(dir, types)))
      problems.push(`${pkg.name} "${entry}": missing ${types}`)
  }
}
if (problems.length > 0) {
  console.error(`Declarations incomplete:\n  ${problems.join('\n  ')}`)
  process.exit(1)
}
console.log(`types: ${count} packages`)

// Ship the same offline init command and starter as create-fyrqo, without an npm dependency.
for (const part of ['src', 'template', 'templates']) {
  cpSync(
    join(root, 'packages/create-fyrqo', part),
    join(root, 'packages/fyrqo/dist/starter', part),
    { recursive: true },
  )
}

// Installed tools read the matching version of the guide, including when offline.
const guide = join(root, 'docs/guide')
const offline = join(root, 'packages/fyrqo/dist/docs')
cpSync(guide, offline, { recursive: true })
// Resolve the site's placeholders once when packing. Installed readers need no bundler or network.
const sizes = new Map<string, Size>()
for (const entry of await measureSizes()) sizes.set(entry.name, entry)
for (const name of readdirSync(guide)) {
  if (!name.endsWith('.md')) continue
  const source = readFileSync(join(guide, name), 'utf8')
  const text = source.replace(
    /\{\{(size|budget):([\w-]+)\}\}/g,
    (marker, kind: string, key: string) => {
      const entry = sizes.get(key)
      if (!entry) throw new Error(`Unknown size placeholder ${marker} in ${name}`)
      const bytes = kind === 'size' ? entry.brotli : entry.budget
      return `${(bytes / 1024).toFixed(2)} KB`
    },
  )
  if (text !== source) writeFileSync(join(offline, name), text)
}
