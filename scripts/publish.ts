/**
 * Publishes every public package that isn't on npm yet (`changeset publish`).
 *
 * `changeset publish` runs `npm publish`, which (unlike `bun publish` or pnpm) doesn't rewrite
 * `workspace:*` dependencies: packages would be published with deps no one can install. This
 * pins them to the exact versions being released, publishes, then restores the manifests.
 *
 *   bun scripts/publish.ts            # what CI's release job runs
 *   bun scripts/publish.ts --dry-run  # build types, rewrite, check, print, restore
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dir, '..')
const dryRun = process.argv.includes('--dry-run')
const FIELDS = ['dependencies', 'peerDependencies', 'optionalDependencies'] as const

interface Manifest {
  name: string
  version: string
  private?: boolean
  [field: string]: unknown
}

const files = [...new Bun.Glob('packages/**/package.json').scanSync(root)]
  .filter((f) => !f.includes('node_modules'))
  .map((f) => join(root, f))
const originals = new Map(files.map((f) => [f, readFileSync(f, 'utf8')]))
const manifests = new Map(files.map((f) => [f, JSON.parse(originals.get(f) as string) as Manifest]))
const versions = new Map([...manifests.values()].map((m) => [m.name, m.version]))

/** Pins `workspace:` ranges to the released version; returns problems found. */
export function pin(manifest: Manifest, known: Map<string, string>): string[] {
  const problems: string[] = []
  for (const field of FIELDS) {
    const deps = manifest[field] as Record<string, string> | undefined
    if (!deps) continue
    for (const [name, range] of Object.entries(deps)) {
      if (!range.startsWith('workspace:')) continue
      const version = known.get(name)
      if (!version) {
        problems.push(`${manifest.name}: ${name} is not a workspace package`)
        continue
      }
      const spec = range.slice('workspace:'.length)
      deps[name] = spec === '^' || spec === '~' ? `${spec}${version}` : version
    }
  }
  return problems
}

let code = 0
try {
  // Declarations (`dist/*.d.ts`) are built for each release, never committed.
  const types = Bun.spawnSync(['bun', join(root, 'scripts', 'build-types.ts')], {
    cwd: root,
    stdio: ['ignore', 'inherit', 'inherit'],
  })
  if (types.exitCode !== 0) throw new Error('Building declarations failed')
  const problems: string[] = []
  for (const [file, manifest] of manifests) {
    if (manifest.private) continue
    problems.push(...pin(manifest, versions))
    for (const field of FIELDS) {
      const deps = manifest[field] as Record<string, string> | undefined
      for (const [name, range] of Object.entries(deps ?? {}))
        if (range.startsWith('workspace:')) problems.push(`${manifest.name}: ${name}@${range}`)
      for (const name of Object.keys(deps ?? {})) {
        const dep = [...manifests.values()].find((m) => m.name === name)
        if (dep?.private) problems.push(`${manifest.name} depends on private ${name}`)
      }
    }
    writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`)
  }
  if (problems.length > 0) throw new Error(`Can't publish:\n  ${problems.join('\n  ')}`)
  if (dryRun) {
    for (const m of manifests.values())
      if (!m.private) console.log(`${m.name}@${m.version}`, JSON.stringify(m.dependencies ?? {}))
  } else {
    const proc = Bun.spawn(['bunx', 'changeset', 'publish'], {
      cwd: root,
      stdio: ['inherit', 'inherit', 'inherit'],
    })
    code = await proc.exited
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : e)
  code = 1
} finally {
  for (const [file, text] of originals) writeFileSync(file, text)
}
process.exit(code)
