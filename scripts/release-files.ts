/**
 * Puts together what a release sends out, once `bun scripts/publish.ts --dry-run` has packed the npm archives:
 *
 *   bun scripts/release-files.ts <dir> '["fyrqo@0.23.0"]'
 *
 *   <dir>/<name@version>/     the files of that GitHub release: the archive and its SBOM, `fyrqo`'s with the crates
 *   <dir>/<name@version>.md   its text: the version's section of the changelog, as much of it as GitHub takes
 *   <dir>/SHA256SUMS          the checksum of each of them, for `sha256sum --check`
 *
 * What npm and crates.io already have of these versions (a release that stopped half way) has to be the same files.
 * Others were made from another commit, whose own run has to finish that release: this one stops. With `DRY_RUN=true`
 * it only says so: the versions are often out already then.
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { type Pkg, packages, tarballName } from './publish.ts'
import { crateChecksum, npmIntegrity } from './registries.ts'
import { crates, id, releaseFiles } from './release-plan.ts'
import { packCrates } from './reproducible.ts'
import { writeSboms } from './sbom.ts'
import { changelogSection } from './version.ts'

const ROOT = join(import.meta.dir, '..')

const digest = (algorithm: 'sha256' | 'sha512', file: string, encoding: 'hex' | 'base64'): string =>
  new Bun.CryptoHasher(algorithm).update(readFileSync(file)).digest(encoding)

/** The longest text GitHub takes for a release. */
export const MAX_TEXT = 125_000

/** What the changelog says about a version. When that is too long, the entries that fit, and where the others are. */
export function releaseText(p: Pkg, root = ROOT): string {
  const changelog = readFileSync(join(root, p.dir, 'CHANGELOG.md'), 'utf8')
  const text = changelogSection(changelog, p.version)
  // In bytes, which are never fewer than the characters that count.
  if (Buffer.byteLength(text) <= MAX_TEXT) return text
  // Each piece is an entry, or the heading above some.
  const pieces = text.split(/^(?=- |### )/m)
  const fit: string[] = []
  let room = MAX_TEXT - 500
  for (const piece of pieces) {
    room -= Buffer.byteLength(piece)
    if (room < 0) break
    fit.push(piece)
  }
  if (fit.at(-1)?.startsWith('### ')) fit.pop()
  const more = pieces.slice(fit.length).filter((piece) => piece.startsWith('- ')).length
  const whole = `https://github.com/fyrqo/fyrqo/blob/${id(p)}/${p.dir}/CHANGELOG.md`
  return `This release has more changes than fit here: the last ${more} are only in the [changelog](${whole}).\n\n${fit.join('')}`
}

/** Copies the files of the releases `ids` from the folders `from` into `to`, with their texts and checksums. */
export function collect(to: string, ids: string[], from: string[], root = ROOT): void {
  const written: string[] = []
  for (const p of packages(root).filter((p) => ids.includes(id(p)))) {
    mkdirSync(join(to, id(p)), { recursive: true })
    for (const name of releaseFiles(p, root)) {
      const file = from.map((dir) => join(dir, name)).find(existsSync)
      if (!file) throw new Error(`${id(p)}: no ${name} was made`)
      cpSync(file, join(to, id(p), name))
      written.push(`${id(p)}/${name}`)
    }
    writeFileSync(join(to, `${id(p)}.md`), `${releaseText(p, root).trimEnd()}\n`)
    written.push(`${id(p)}.md`)
  }
  const sums = written.map((file) => `${digest('sha256', join(to, file), 'hex')}  ${file}\n`)
  writeFileSync(join(to, 'SHA256SUMS'), sums.join(''))
}

/** What npm or crates.io has under the version of a collected file, but with other bytes. */
export async function others(dir: string, ids: string[], root = ROOT): Promise<string[]> {
  const found: string[] = []
  for (const p of packages(root).filter((p) => ids.includes(id(p)))) {
    const archive = join(dir, id(p), tarballName(p.name, p.version))
    const onNpm = await npmIntegrity(p.name, p.version)
    if (onNpm && onNpm !== `sha512-${digest('sha512', archive, 'base64')}`)
      found.push(`${id(p)} on npm`)
    for (const c of p.name === 'fyrqo' ? crates(root) : []) {
      const file = join(dir, id(p), `${c.name}-${c.version}.crate`)
      const onCrates = await crateChecksum(c.name, c.version)
      if (onCrates && onCrates !== digest('sha256', file, 'hex'))
        found.push(`${id(c)} on crates.io`)
    }
  }
  return found
}

async function main(): Promise<number> {
  const [to = '', list = '[]'] = process.argv.slice(2)
  const parsed: unknown = JSON.parse(list)
  const ids = Array.isArray(parsed) ? parsed.map(String) : []
  if (!to || ids.length === 0) {
    console.error('Usage: bun scripts/release-files.ts <dir> <JSON list of name@version>')
    return 2
  }
  const dir = resolve(to)
  const tarballs = join(ROOT, '.publish', 'tarballs')
  const made = mkdtempSync(join(tmpdir(), 'fyrqo-release-'))
  try {
    packCrates(made)
    writeSboms(made, { tarballs })
    collect(dir, ids, [tarballs, made])
  } finally {
    rmSync(made, { recursive: true, force: true })
  }
  console.log(readFileSync(join(dir, 'SHA256SUMS'), 'utf8'))
  const strange = await others(dir, ids)
  if (strange.length === 0) return 0
  const text = `Not made from this commit: ${strange.join(', ')}`
  if (process.env.DRY_RUN === 'true') {
    console.log(`::notice::${text}`)
    return 0
  }
  console.error(`::error::${text}. Run the release of the commit it was made from again.`)
  return 1
}

if (import.meta.main) process.exit(await main())
