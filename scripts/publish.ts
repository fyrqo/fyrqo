/**
 * Publishes every public package whose version isn't on npm yet, in dependency order.
 *
 *   bun run release:npm         # you, on your machine: logs in through the browser, then publishes
 *   bun run release:dry         # build and pack only: tarballs + order in .publish/, nothing sent
 *   bun scripts/publish.ts --ci # the release workflow: npm trusted publishing (OIDC) + provenance
 *
 * Packages are packed with `bun pm pack` (it pins `workspace:*` to real versions) into
 * `.publish/tarballs/`, and `.publish/order.json` lists them dependencies-first. The tarballs are
 * what gets published, so the working tree is never rewritten. Versions already on npm are
 * skipped, so a run that stopped half way can simply be run again.
 *
 * npm itself: `npm` on the PATH if there is one, otherwise `bunx npm@latest` (no Node needed).
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const root = join(import.meta.dir, '..')
const out = join(root, '.publish')
const FIELDS = ['dependencies', 'peerDependencies', 'optionalDependencies'] as const

export interface Manifest {
  name: string
  version: string
  private?: boolean
  license?: string
  description?: string
  [field: string]: unknown
}

export interface Pkg {
  name: string
  version: string
  dir: string
  deps: string[]
}

/** The file `bun pm pack` writes for a package: `@scope/name` → `scope-name-1.0.0.tgz`. */
export const tarballName = (name: string, version: string): string =>
  `${name.replaceAll('@', '').replaceAll('/', '-')}-${version}.tgz`

/** Every package under `packages/`, by name, with its folder relative to the root. */
export function manifests(dir = root): Map<string, Manifest & { dir: string }> {
  const found = new Map<string, Manifest & { dir: string }>()
  for (const rel of new Bun.Glob('packages/**/package.json').scanSync(dir)) {
    if (rel.includes('node_modules')) continue
    const m = JSON.parse(readFileSync(join(dir, rel), 'utf8')) as Manifest
    found.set(m.name, { ...m, dir: dirname(rel) })
  }
  return found
}

/** Dependencies first; throws on a cycle. */
export function order(pkgs: Pkg[]): Pkg[] {
  const byName = new Map(pkgs.map((p) => [p.name, p]))
  const done = new Set<string>()
  const visiting = new Set<string>()
  const sorted: Pkg[] = []
  const visit = (p: Pkg, path: string[]) => {
    if (done.has(p.name)) return
    if (visiting.has(p.name)) throw new Error(`Dependency cycle: ${[...path, p.name].join(' → ')}`)
    visiting.add(p.name)
    for (const d of p.deps) {
      const dep = byName.get(d)
      if (dep) visit(dep, [...path, p.name])
    }
    visiting.delete(p.name)
    done.add(p.name)
    sorted.push(p)
  }
  for (const p of [...pkgs].sort((a, b) => a.name.localeCompare(b.name))) visit(p, [])
  return sorted
}

/** What would make a package unusable once published. */
export function problems(m: Manifest, all: Map<string, Manifest>, hasReadme = true): string[] {
  const found: string[] = []
  if (!hasReadme) found.push(`${m.name}: no README.md (it is the package's page on npm)`)
  if (!m.license) found.push(`${m.name}: no license`)
  if (!m.description) found.push(`${m.name}: no description`)
  for (const field of FIELDS)
    for (const name of Object.keys((m[field] as Record<string, string>) ?? {}))
      if (all.get(name)?.private) found.push(`${m.name} depends on private ${name}`)
  return found
}

function run(cmd: string[], cwd = root, quiet = false): { code: number; out: string } {
  const r = Bun.spawnSync(cmd, {
    cwd,
    stdin: 'inherit',
    stdout: quiet ? 'pipe' : 'inherit',
    stderr: quiet ? 'pipe' : 'inherit',
  })
  return { code: r.exitCode, out: quiet ? `${r.stdout}${r.stderr}` : '' }
}

/** Asks the registry itself: `npm view` output can carry warnings that break a text comparison. */
/** The line changesets/action reads from CHANGESETS_OUTPUT to tag and release `name@version`. */
export function tagEvent(name: string, version: string): string {
  return `${JSON.stringify({ type: 'git-tag', tag: `${name}@${version}`, packageName: name })}\n`
}

export async function isPublished(
  name: string,
  version: string,
  registry = 'https://registry.npmjs.org',
): Promise<boolean> {
  const res = await fetch(`${registry}/${name.replaceAll('/', '%2f')}/${version}`, {
    headers: { accept: 'application/json' },
  })
  if (res.status === 404) return false
  if (!res.ok) throw new Error(`npm registry: ${res.status} for ${name}@${version}`)
  return ((await res.json()) as { version?: string }).version === version
}

function npm(): string[] {
  return Bun.which('npm') ? ['npm'] : ['bunx', 'npm@latest']
}

async function main(): Promise<number> {
  const args = new Set(process.argv.slice(2))
  const dryRun = args.has('--dry-run')
  const ci = args.has('--ci')

  const all = manifests()
  const pub = [...all.values()].filter((m) => !m.private)
  const found = pub.flatMap((m) => problems(m, all, existsSync(join(root, m.dir, 'README.md'))))
  if (found.length > 0) {
    console.error(`Can't publish:\n  ${found.join('\n  ')}`)
    return 1
  }
  const pkgs = order(
    pub.map((m) => ({
      name: m.name,
      version: m.version,
      dir: m.dir,
      deps: FIELDS.flatMap((f) => Object.keys((m[f] as Record<string, string>) ?? {})),
    })),
  )

  // Declarations (`dist/*.d.ts`) are built for each release, never committed.
  console.log('Building declarations…')
  if (run(['bun', join(root, 'scripts', 'build-types.ts')], root, true).code !== 0) {
    console.error('Building declarations failed: run `bun scripts/build-types.ts` to see why.')
    return 1
  }

  rmSync(out, { recursive: true, force: true })
  const tarballs = join(out, 'tarballs')
  mkdirSync(tarballs, { recursive: true })
  const staged: { name: string; version: string; tarball: string }[] = []
  for (const p of pkgs) {
    const packed = run(
      ['bun', 'pm', 'pack', '--destination', tarballs, '--quiet'],
      join(root, p.dir),
      true,
    )
    const tarball = join(tarballs, tarballName(p.name, p.version))
    if (packed.code !== 0) {
      console.error(`Packing ${p.name} failed:\n${packed.out}`)
      return 1
    }
    const manifest = run(['tar', 'xzf', tarball, '-O', 'package/package.json'], root, true).out
    if (manifest.includes('workspace:')) {
      console.error(`${p.name}: the packed package.json still has a workspace: dependency`)
      return 1
    }
    staged.push({ name: p.name, version: p.version, tarball })
  }
  writeFileSync(join(out, 'order.json'), `${JSON.stringify(staged, null, 2)}\n`)
  console.log(
    `Packed ${staged.length} packages into .publish/tarballs (order: .publish/order.json)`,
  )

  if (dryRun) {
    for (const s of staged) console.log(`  ${s.name}@${s.version}`)
    return 0
  }

  const cli = npm()
  if (!ci && run([...cli, 'whoami'], root, true).code !== 0) {
    console.log('\nnpm: not logged in. Opening the npm login in your browser…')
    if (run([...cli, 'login', '--auth-type=web']).code !== 0) return 1
  }

  const published: string[] = []
  const skipped: string[] = []
  for (const s of staged) {
    const id = `${s.name}@${s.version}`
    if (await isPublished(s.name, s.version)) {
      skipped.push(id)
      continue
    }
    console.log(`\nPublishing ${id}`)
    const flags = ['--access', 'public', ...(ci ? ['--provenance'] : ['--auth-type=web'])]
    if (run([...cli, 'publish', s.tarball, ...flags]).code !== 0) {
      console.error(
        `\nStopped at ${id}. Fix the error above and run it again: published versions are skipped.`,
      )
      return 1
    }
    published.push(id)
    // changesets/action creates the git tag and GitHub release of each package named in the file it passes as
    // CHANGESETS_OUTPUT (one JSON event per line); without it the action warns and makes neither.
    const output = process.env.CHANGESETS_OUTPUT
    if (ci && output) appendFileSync(output, tagEvent(s.name, s.version))
  }

  console.log(`\nPublished ${published.length}, already on npm ${skipped.length}.`)
  if (!ci && published.length > 0)
    console.log(
      'If your npm account stages publishes, approve them at https://www.npmjs.com → Staged Packages (or `npm stage approve`).',
    )
  return 0
}

if (import.meta.main) process.exit(await main())
