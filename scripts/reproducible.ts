/**
 * Reproducible builds (RFC 0018 §7): builds what a release publishes twice, from the same checkout, and compares
 * the bytes. CI's `reproducible` job runs it; a difference fails it with the files that differ.
 *
 *   bun scripts/reproducible.ts            # the npm tarballs (declarations, then `bun pm pack`) and their SBOMs
 *   bun scripts/reproducible.ts --crates   # the crates (`cargo package`) and their SBOMs
 *
 * It also fails when a tarball holds the absolute path of the checkout (a build that records where it ran differs
 * on every machine), and warns when file modes carry a group or other write bit: `bun pm pack` keeps the modes of
 * the checkout, so a clone made with umask 002 packs other bytes than the release's (made with umask 022).
 */
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isRecord } from '../packages/fyrqo/src/config/guards.ts'
import { manifests, tarballName } from './publish.ts'
import { writeSboms } from './sbom.ts'

const root = join(import.meta.dir, '..')

/** SHA-256 of every file in `dir`, by name. */
export function digests(dir: string): Map<string, string> {
  const found = new Map<string, string>()
  for (const name of readdirSync(dir).sort())
    found.set(
      name,
      new Bun.CryptoHasher('sha256').update(readFileSync(join(dir, name))).digest('hex'),
    )
  return found
}

/** The files whose bytes differ between two builds, or that only one build wrote. */
export function differences(a: Map<string, string>, b: Map<string, string>): string[] {
  const names = [...new Set([...a.keys(), ...b.keys()])].sort()
  return names.flatMap((n) => {
    if (!a.has(n)) return [`${n}: only in the second build`]
    if (!b.has(n)) return [`${n}: only in the first build`]
    return a.get(n) === b.get(n) ? [] : [`${n}: ${a.get(n)} ≠ ${b.get(n)}`]
  })
}

/** Entries of a `tar -tvzf` listing whose mode lets the group or others write. */
export function looseModes(listing: string): string[] {
  return listing
    .split('\n')
    .filter((line) => /^-....w|^-.......w/.test(line))
    .map((line) => line.split(/\s+/).at(-1) ?? line)
}

function sh(cmd: string[], cwd = root): string {
  const r = Bun.spawnSync(cmd, { cwd, stdout: 'pipe', stderr: 'pipe' })
  if (r.exitCode !== 0) throw new Error(`${cmd.join(' ')} failed:\n${r.stderr}${r.stdout}`)
  return r.stdout.toString()
}

/** One build of the npm tarballs into `out`. */
function packNpm(out: string): void {
  sh(['bun', join(root, 'scripts', 'build-types.ts')])
  for (const m of manifests(root).values())
    if (!m.private) sh(['bun', 'pm', 'pack', '--destination', out, '--quiet'], join(root, m.dir))
}

/** One build of the crates into `out`: `cargo package` writes them to the target folder, copied from there. */
export function packCrates(out: string): void {
  sh(['cargo', 'package', '--workspace', '--no-verify', '--locked', '--allow-dirty'])
  const meta: unknown = JSON.parse(sh(['cargo', 'metadata', '--format-version', '1', '--no-deps']))
  const target = isRecord(meta) ? meta.target_directory : undefined
  if (typeof target !== 'string') throw new Error('cargo metadata: no target_directory')
  const dir = join(target, 'package')
  for (const f of readdirSync(dir)) if (f.endsWith('.crate')) cpSync(join(dir, f), join(out, f))
}

/** What else a tarball must not hold: the checkout's path. Returns the problems found. */
function inspect(tarball: string, unpackTo: string): { leaks: string[]; loose: string[] } {
  mkdirSync(unpackTo, { recursive: true })
  sh(['tar', '-xzf', tarball, '-C', unpackTo])
  const leaks: string[] = []
  for (const file of new Bun.Glob('**/*').scanSync({ cwd: unpackTo, dot: true }))
    if (readFileSync(join(unpackTo, file)).includes(root)) leaks.push(file)
  return { leaks, loose: looseModes(sh(['tar', '-tvzf', tarball])) }
}

function main(): number {
  const crates = process.argv.includes('--crates')
  const work = mkdtempSync(join(tmpdir(), 'fyrqo-reproducible-'))
  try {
    const builds = [join(work, 'a'), join(work, 'b')]
    for (const out of builds) {
      mkdirSync(out, { recursive: true })
      console.log(`build ${out === builds[0] ? 1 : 2} of 2…`)
      if (crates) packCrates(out)
      else packNpm(out)
      // The SBOMs of this build's tarballs (their hashes are the tarballs').
      writeSboms(join(out, 'sbom'), { crates, tarballs: out })
      for (const f of readdirSync(join(out, 'sbom'))) cpSync(join(out, 'sbom', f), join(out, f))
      rmSync(join(out, 'sbom'), { recursive: true })
    }
    const [a = new Map<string, string>(), b = new Map<string, string>()] = builds.map(digests)
    const differ = differences(a, b)
    let failed = differ.length > 0
    for (const d of differ) console.error(`✗ ${d}`)
    if (!crates)
      for (const m of manifests(root).values()) {
        if (m.private) continue
        const name = tarballName(m.name, m.version)
        const { leaks, loose } = inspect(
          join(builds[0] ?? work, name),
          join(work, 'unpacked', name),
        )
        for (const f of leaks) console.error(`✗ ${name}: ${f} holds the checkout's path (${root})`)
        if (leaks.length > 0) failed = true
        if (loose.length > 0)
          console.warn(
            `! ${name}: ${loose.length} files are group- or world-writable (${loose[0]}, …): clone with umask 022 to get the release's bytes`,
          )
      }
    if (failed) return 1
    for (const [name, digest] of a) console.log(`✓ ${name} ${digest}`)
    console.log(`REPRODUCIBLE (${a.size} files, built twice)`)
    return 0
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

if (import.meta.main) process.exit(main())
