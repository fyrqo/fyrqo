/**
 * What the Release workflow has to do on this commit, as the outputs of its first job:
 *
 *   bun --no-install scripts/release-plan.ts                what is missing
 *   DRY_RUN=true bun --no-install scripts/release-plan.ts   everything, as if nothing were out yet
 *
 *   version=true   changesets wait: the version pull request is opened, or brought up to date
 *   releases=[…]   the packages (`name@version`) whose GitHub release is missing or lacks a file
 *   npm=[…]        those of them that are not on npm, dependencies first
 *   crates=[…]     the crates of `fyrqo`'s release that are not on crates.io, dependencies first
 *
 * While changesets wait nothing is released: the code is already past the version its manifests name. The lists hold
 * only what is missing, so a release that stopped half way can be finished, and most runs have nothing to do. It
 * imports files of this repository only: the job installs nothing.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isRecord, record } from '../packages/fyrqo/src/config/guards.ts'
import { bumps } from './feature-docs.ts'
import { order, type Pkg, packages, tarballName } from './publish.ts'
import { crateChecksum, fromGitHub, npmIntegrity, releaseAssets } from './registries.ts'

const ROOT = join(import.meta.dir, '..')

export interface Plan {
  version: boolean
  releases: string[]
  npm: string[]
  crates: string[]
}

/** A package or crate as the lists name it, which is also its release's tag. */
export const id = (p: Pkg): string => `${p.name}@${p.version}`

/** The crates of the workspace a release publishes (all but those with `publish = false`), dependencies first. */
export function crates(root = ROOT): Pkg[] {
  const toml = (file: string): Record<string, unknown> =>
    record(Bun.TOML.parse(readFileSync(join(root, file), 'utf8'))) ?? {}
  const workspace = record(toml('Cargo.toml').workspace) ?? {}
  const members = Array.isArray(workspace.members) ? workspace.members.map(String) : []
  const found = members.flatMap((member) =>
    [...new Bun.Glob(`${member}/Cargo.toml`).scanSync(root)].flatMap((file): Pkg | Pkg[] => {
      const manifest = toml(file)
      const pkg = record(manifest.package) ?? {}
      if (pkg.publish === false || typeof pkg.name !== 'string') return []
      // `version.workspace = true`: the workspace's version.
      const version = isRecord(pkg.version) ? record(workspace.package)?.version : pkg.version
      // Dependencies are also listed per target (`[target.'cfg(…)'.dependencies]`).
      const tables = [manifest, ...Object.values(record(manifest.target) ?? {}).map(record)]
      const deps = tables.flatMap((t) =>
        [t?.dependencies, t?.['build-dependencies']].flatMap((d) => Object.keys(record(d) ?? {})),
      )
      return { name: pkg.name, version: String(version), dir: file.replace(/\/[^/]+$/, ''), deps }
    }),
  )
  return order(found)
}

/** Every file the GitHub release of a package offers. `fyrqo`'s has the crates too: they share its version. */
export function releaseFiles(pkg: Pkg, root = ROOT): string[] {
  const names = [tarballName(pkg.name, pkg.version)]
  if (pkg.name === 'fyrqo') names.push(...crates(root).map((c) => `${c.name}-${c.version}.crate`))
  return names.flatMap((name) => [name, sbomName(name)])
}

/** An archive's SBOM, as `scripts/sbom.ts` names it. */
const sbomName = (archive: string): string => `${archive.replace(/\.tgz$/, '')}.cdx.json`

/** Whether a changeset waits that names a package (one that names none asks for no version). */
export function changesetsWait(root = ROOT): boolean {
  const dir = join(root, '.changeset')
  return readdirSync(dir).some(
    (f) =>
      f.endsWith('.md') &&
      f !== 'README.md' &&
      bumps(readFileSync(join(dir, f), 'utf8')).length > 0,
  )
}

/** Those of `all` that are not out yet. */
async function missing(all: Pkg[], out: (p: Pkg) => Promise<unknown>): Promise<Pkg[]> {
  const found = await Promise.all(all.map(async (p) => ((await out(p)) ? [] : p)))
  return found.flat()
}

/** Whether `main` is still at this commit. When it is past it, the newer push's own run makes the version change. */
async function mainIsAt(commit: string | undefined): Promise<boolean> {
  const ref = record(await fromGitHub('/git/ref/heads/main'))
  return record(ref?.object)?.sha === commit
}

/** What there is to do on `commit`. `dryRun`: everything a release does, whatever is out already. */
export async function plan(options: {
  commit: string | undefined
  dryRun?: boolean
  root?: string
}): Promise<Plan> {
  const { commit, dryRun = false, root = ROOT } = options
  const npm = packages(root)
  const cargo = crates(root)
  const waiting = changesetsWait(root)
  if (dryRun)
    return { version: waiting, releases: npm.map(id), npm: npm.map(id), crates: cargo.map(id) }
  if (waiting) return { version: await mainIsAt(commit), releases: [], npm: [], crates: [] }
  // A GitHub release gets its files last. With all of them the package is out, also while npm, which takes minutes,
  // does not show the new version yet.
  const releases = await missing(npm, async (p) => {
    const files = await releaseAssets(id(p))
    return releaseFiles(p, root).every((f) => files?.includes(f))
  })
  const withCrates = releases.some((p) => p.name === 'fyrqo')
  const [toNpm, toCrates] = await Promise.all([
    missing(releases, (p) => npmIntegrity(p.name, p.version)),
    missing(withCrates ? cargo : [], (p) => crateChecksum(p.name, p.version)),
  ])
  return {
    version: false,
    releases: releases.map(id),
    npm: toNpm.map(id),
    crates: toCrates.map(id),
  }
}

if (import.meta.main) {
  const dryRun = process.env.DRY_RUN === 'true'
  if (!dryRun && process.env.GITHUB_REF !== 'refs/heads/main') {
    console.error(
      '::error::Only main is released. On another branch, run the workflow with dry-run.',
    )
    process.exit(1)
  }
  const todo = await plan({ commit: process.env.GITHUB_SHA, dryRun })
  for (const [name, value] of Object.entries(todo)) console.log(`${name}=${JSON.stringify(value)}`)
  if (!todo.version && todo.releases.length === 0) console.error('Nothing to release')
}
