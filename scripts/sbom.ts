/**
 * CycloneDX SBOMs of what a release publishes (RFC 0018 §7). The release workflow attaches them to the GitHub
 * releases, with build provenance attestations.
 *
 *   bun scripts/sbom.ts                      # into .publish/sbom
 *   bun scripts/sbom.ts --out <dir> --no-crates
 *
 * One per public npm package, named like its tarball (`fyrqo-0.10.0.cdx.json`), and one per published crate
 * (`fyrqo-server-0.10.0.crate.cdx.json`). Each lists what the package depends on as this checkout resolves it: the
 * npm packages installed from bun.lock, with their integrity hashes, and the crates from `cargo metadata` and
 * Cargo.lock, with their checksums. When `bun scripts/publish.ts` has packed the tarball, its SHA-256 is the
 * subject's hash, which ties the SBOM to the published bytes. The time is `SOURCE_DATE_EPOCH`, else the HEAD
 * commit's: the same commit writes the same files.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import {
  type Component,
  cargoGraph,
  cargoPurl,
  cycloneDx,
  fileHash,
  licenses,
  npmGraph,
  npmPurl,
  readCargo,
  sbomTime,
} from '../packages/fyrqo/src/cli/sbom.ts'
import { isRecord } from '../packages/fyrqo/src/config/guards.ts'
import { manifests, tarballName } from './publish.ts'

const root = join(import.meta.dir, '..')

/** The HEAD commit's time, for a document that does not change between two runs on one commit. */
function commitTime(): string {
  const epoch = process.env.SOURCE_DATE_EPOCH
  if (epoch) return sbomTime({ SOURCE_DATE_EPOCH: epoch })
  const git = Bun.spawnSync(['git', 'log', '-1', '--format=%ct'], { cwd: root, stdout: 'pipe' })
  const seconds = git.stdout.toString().trim()
  return sbomTime(git.exitCode === 0 && seconds ? { SOURCE_DATE_EPOCH: seconds } : {})
}

/** Writes the documents into `out` and returns their file names. `tarballs`: where `bun pm pack` wrote them. */
export function writeSboms(
  out: string,
  options: { crates?: boolean; tarballs?: string; timestamp?: string } = {},
): string[] {
  const { crates = true, tarballs = join(root, '.publish', 'tarballs') } = options
  const timestamp = options.timestamp ?? commitTime()
  mkdirSync(out, { recursive: true })
  const tool = { name: 'fyrqo', version: manifests(root).get('fyrqo')?.version ?? '0.0.0' }
  const written: string[] = []
  const write = (file: string, doc: Record<string, unknown>): void => {
    writeFileSync(join(out, file), `${JSON.stringify(doc, null, 2)}\n`)
    written.push(file)
  }
  for (const m of manifests(root).values()) {
    if (m.private) continue
    const tarball = join(tarballs, tarballName(m.name, m.version))
    const lic = licenses(m.license)
    const component: Component = {
      'bom-ref': `npm:${m.name}@${m.version}`,
      type: 'library',
      name: m.name,
      version: m.version,
      purl: npmPurl(m.name, m.version),
      ...(lic ? { licenses: lic } : {}),
      ...(existsSync(tarball) ? { hashes: [fileHash(tarball)] } : {}),
    }
    // What installing it brings: its dependencies, not the repository's build tools.
    const graph = npmGraph(join(root, m.dir))
    write(
      tarballName(m.name, m.version).replace(/\.tgz$/, '.cdx.json'),
      cycloneDx({ component, graphs: [graph], tool, timestamp }),
    )
  }
  if (!crates) return written
  const { metadata, lock } = readCargo('cargo', join(root, 'Cargo.toml'), false)
  const members = new Set(
    isRecord(metadata) && Array.isArray(metadata.workspace_members)
      ? metadata.workspace_members.filter((id) => typeof id === 'string')
      : [],
  )
  const packages = isRecord(metadata) && Array.isArray(metadata.packages) ? metadata.packages : []
  for (const p of packages) {
    if (!isRecord(p) || typeof p.id !== 'string' || !members.has(p.id)) continue
    if (typeof p.name !== 'string' || typeof p.version !== 'string') continue
    // `publish = false`: an example or a test crate, not released.
    if (Array.isArray(p.publish) && p.publish.length === 0) continue
    const lic = licenses(typeof p.license === 'string' ? p.license : undefined)
    const component: Component = {
      'bom-ref': `cargo:${p.name}@${p.version}`,
      type: 'library',
      name: p.name,
      version: p.version,
      purl: cargoPurl(p.name, p.version),
      ...(lic ? { licenses: lic } : {}),
    }
    write(
      `${p.name}-${p.version}.crate.cdx.json`,
      cycloneDx({ component, graphs: [cargoGraph(metadata, lock, p.id)], tool, timestamp }),
    )
  }
  return written
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const at = args.indexOf('--out')
  const out = resolve(root, at >= 0 ? (args[at + 1] ?? '.publish/sbom') : '.publish/sbom')
  const files = writeSboms(out, { crates: !args.includes('--no-crates') })
  for (const f of files) {
    const doc: unknown = JSON.parse(readFileSync(join(out, f), 'utf8'))
    const count = isRecord(doc) && Array.isArray(doc.components) ? doc.components.length : 0
    console.log(`  ${f}: ${count} components`)
  }
}
