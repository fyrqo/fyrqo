/**
 * What `bun run preflight` remembers between runs: a hash for every unit it can run (a step of CI's main job, an
 * area's unit tests, a script's test, a crate's fmt, clippy and tests, an example's parity, an e2e test file), and
 * the results each one had (`.preflight/status.json`, git-ignored). A unit whose hash is the hash of a recorded
 * pass is not run again: nothing it depends on changed.
 *
 * - A file's hash is git's blob hash: of the index for what is unchanged, of the work tree for what changed or is
 *   new.
 * - A unit's hash is over every file it reaches in the registry (`scripts/registry.ts`: what it imports, reads and
 *   builds, and what generated files are made from), and over what outside the repository can change its result
 *   (`EXTERNAL` in `scripts/registry.config.ts`: the lockfiles, Bun, Node, the Rust toolchain and its targets,
 *   the OS, Chrome and the fonts, the last release on npm, CodeQL and main's alerts, the base commit, the
 *   preflight's own scripts).
 * - Each unit keeps its last `KEEP` passing hashes, so a revert, or a switch back to another branch, finds its
 *   pass again.
 * - Only a pass is ever reused. A failure, a unit that could not run, a run that skipped a test or a test file
 *   with `.only` is run again next time, and a failure drops the pass of its hash.
 * - A unit test's coverage report is kept with its pass, with the hash of every file the report covers: the pass
 *   holds only while those files are the same (also a file the registry does not link to the unit), so the
 *   coverage check never counts the numbers of a file that changed since.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, posix } from 'node:path'
import { findCli, knownOnMain } from './codeql.ts'
import { oldestVersion } from './oldest-bun.ts'
import {
  COVERAGE,
  fileName,
  isRecord,
  KEEP,
  type Pass,
  parseJson,
  type RunRecord,
  type Store,
  sha,
  TREES,
} from './preflight-records.ts'
import { EXTERNAL, NEVER_CACHED } from './registry.config.ts'
import { closure, pathTo, type Registry, type Trail, type UnitEntry } from './registry.ts'

const ROOT = join(import.meta.dir, '..')

/** The preflight's own scripts: a change in how units are found, hashed or run runs them all again. */
export const SCRIPTS = [
  'scripts/preflight.ts',
  'scripts/preflight-cache.ts',
  'scripts/preflight-records.ts',
  'scripts/registry.ts',
  'scripts/registry.config.ts',
  'scripts/oldest-bun.ts',
]

const run = (cmd: string[], env: { [key: string]: string } = {}): { ok: boolean; out: string } => {
  if (!Bun.which(cmd[0] ?? '')) return { ok: false, out: '' }
  const r = Bun.spawnSync(cmd, {
    cwd: ROOT,
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, ...env },
  })
  return { ok: r.exitCode === 0, out: r.stdout.toString().trim() }
}

/** What outside the repository a unit's result depends on, by the keys of `EXTERNAL`. */
export interface Environment {
  [key: string]: string
}

/** The version of an installed package of a folder, or `none`. */
function installed(dir: string, name: string): string {
  const file = join(dir, 'node_modules', name, 'package.json')
  if (!existsSync(file)) return `${name} none`
  const manifest: unknown = JSON.parse(readFileSync(file, 'utf8'))
  const version = isRecord(manifest) ? manifest.version : undefined
  return `${name} ${typeof version === 'string' ? version : '?'}`
}

/** Reads every outside input the units of a run need, once. */
export function environment(
  blobs: Map<string, string>,
  options: { rust: boolean; e2e: boolean; base?: string | undefined; codeql: boolean },
): Environment {
  const env: Environment = {}
  env.lockfile = blobs.get('bun.lock') ?? 'none'
  env.bun = `${Bun.version} ${Bun.revision.slice(0, 12)}`
  env.oldest = oldestVersion(ROOT)
  env.node = run(['node', '--version']).out || 'none'
  const release = existsSync('/etc/os-release')
    ? (/^PRETTY_NAME="?([^"\n]*)/m.exec(readFileSync('/etc/os-release', 'utf8'))?.[1] ?? '')
    : ''
  env.os = `${process.platform} ${run(['uname', '-srm']).out} ${release}`.trim()
  env.scripts = SCRIPTS.map((s) => `${s} ${blobs.get(s) ?? 'none'}`).join(', ')
  if (options.rust) {
    const targets = run(['rustup', 'target', 'list', '--installed']).out.split('\n').join(' ')
    env.rust = [
      run(['rustc', '--version']).out || 'no rustc',
      run(['cargo', '--version']).out || 'no cargo',
      run(['rustfmt', '--version']).out || 'no rustfmt',
      run(['cargo', 'clippy', '--version']).out || 'no clippy',
      `targets: ${targets || 'unknown'}`,
    ].join('; ')
  }
  if (options.e2e) {
    const chrome = process.env.CHROME_PATH ?? '/usr/bin/google-chrome'
    env.chrome = existsSync(chrome)
      ? `${chrome}: ${run([chrome, '--version']).out}`
      : `${chrome}: not installed`
    const firefox = process.env.FIREFOX_PATH ?? '/usr/bin/firefox'
    env.firefox = existsSync(firefox)
      ? `${firefox}: ${run([firefox, '--version']).out}`
      : `${firefox}: not installed`
    env.fonts = ['sans-serif', 'serif', 'monospace', 'system-ui']
      .map((f) => `${f}: ${run(['fc-match', '-f', '%{family[0]} %{style[0]}', f]).out || '?'}`)
      .join(', ')
    const tools = join(ROOT, '.fyrqo', 'cloudflare-e2e')
    env.wrangler = `${installed(tools, 'wrangler')}, ${installed(tools, '@cloudflare/workers-types')}`
    env.deno = run(['deno', '--version']).out.split('\n')[0] || 'none'
    const hosts = join(ROOT, '.fyrqo', 'runtimes')
    env.hosts = `${installed(hosts, 'wrangler')}, ${installed(hosts, 'edge-runtime')}`
    env.release = run(['bun', 'scripts/compare-release.ts', '--last']).out || 'not asked (offline)'
  }
  if (options.base) env.base = options.base
  if (options.codeql) {
    const cli = findCli()
    const known = cli ? knownOnMain() : undefined
    const alerts = known
      ? sha(
          [...known]
            .map(([k, n]) => `${k}\t${n}`)
            .sort()
            .join('\n'),
        )
      : 'not asked (no gh, or offline)'
    env.codeql = `${cli ? run([cli, 'version', '--format=terse']).out : 'none'}; main's alerts ${alerts}`
  }
  return env
}

/** Whether a unit's closure uses the Rust toolchain: a crate, or a file that runs a Rust tool or Cargo. */
function usesRust(reg: Registry, files: Set<string>): boolean {
  for (const f of files) {
    const entry = reg.files[f]
    if (posix.basename(f) === 'Cargo.toml' || entry?.rust || entry?.cargo) return true
  }
  return false
}

/** The keys of the environment a unit depends on. */
export function envKeys(reg: Registry, id: string, files: Set<string>): string[] {
  const unit = reg.units[id]
  const keys: string[] = []
  for (const [key, e] of Object.entries(EXTERNAL)) {
    const on =
      e.units === 'all' ||
      (e.units === 'rust' && usesRust(reg, files)) ||
      ((e.units === 'e2e' || e.units === 'oldest') && unit?.job === e.units) ||
      (Array.isArray(e.units) && e.units.includes(id))
    if (on) keys.push(key)
  }
  return keys
}

/** Hashes units, remembering each one's closure. */
export class Hasher {
  private closures = new Map<string, { files: Set<string>; trail: Trail }>()
  private hashes = new Map<string, string>()
  constructor(
    readonly reg: Registry,
    readonly blobs: Map<string, string>,
    readonly env: Environment,
  ) {}

  closure(id: string): { files: Set<string>; trail: Trail } {
    let c = this.closures.get(id)
    if (!c) {
      c = closure(
        this.reg,
        id,
        [...this.blobs.keys()].filter((f) => this.reg.files[f]),
      )
      this.closures.set(id, c)
    }
    return c
  }

  envOf(id: string): { [key: string]: string } {
    return Object.fromEntries(
      envKeys(this.reg, id, this.closure(id).files).map((k) => [k, this.env[k] ?? 'none']),
    )
  }

  hash(id: string): string {
    const known = this.hashes.get(id)
    if (known) return known
    const unit: UnitEntry | undefined = this.reg.units[id]
    const lines = [`unit ${id}`, `cmd ${JSON.stringify(unit?.cmd ?? [])}`]
    for (const [k, v] of Object.entries(this.envOf(id))) lines.push(`env ${k} ${v}`)
    for (const f of [...this.closure(id).files].sort())
      lines.push(`file ${f} ${this.blobs.get(f) ?? 'missing'}`)
    // A results unit reads what the units before it wrote: it changes with any of them.
    for (const a of unit?.after ?? []) lines.push(`after ${a} ${this.hash(a)}`)
    const h = sha(lines.join('\n'))
    this.hashes.set(id, h)
    return h
  }
}

/** Records a run: a pass joins the unit's passes (newest first, `KEEP` of them); a failure drops its hash. */
export function record(store: Store, id: string, r: RunRecord): void {
  const before = store.units[id]?.passes ?? []
  const others = before.filter((p) => p.hash !== r.hash)
  const passes =
    r.result === 'pass'
      ? [
          { hash: r.hash, date: r.date, commit: r.commit, tree: r.tree, seconds: r.seconds },
          ...others,
        ].slice(0, KEEP)
      : others
  store.units[id] = { ...r, passes }
}

/** The files of a tree a record was taken at, when they were kept. */
function snapshotOf(tree: string, root = ROOT): Map<string, string> | undefined {
  const file = join(root, TREES, `${tree}.json`)
  if (!existsSync(file)) return undefined
  const parsed = parseJson(readFileSync(file, 'utf8'))
  if (!isRecord(parsed)) return undefined
  return new Map(
    Object.entries(parsed).flatMap(([k, v]): [string, string][] =>
      typeof v === 'string' ? [[k, v]] : [],
    ),
  )
}

/** The pass of a record with this hash, if it has one. */
export function passOf(r: RunRecord | undefined, hash: string): Pass | undefined {
  if (!r) return undefined
  const kept = r.passes?.find((p) => p.hash === hash)
  if (kept) return kept
  return r.result === 'pass' && r.hash === hash
    ? { hash, date: r.date, commit: r.commit, tree: r.tree, seconds: r.seconds }
    : undefined
}

/** Whether a unit can be skipped: a recorded pass with this hash. */
export function cached(
  r: RunRecord | undefined,
  hash: string,
  id: string,
  noCache: boolean,
): boolean {
  return !noCache && !NEVER_CACHED[id] && passOf(r, hash) !== undefined
}

// ---------------------------------------------------------------------------------------------------------------
// Coverage reports.

const reportPath = (id: string, hash: string, root = ROOT): string =>
  join(root, COVERAGE, fileName(id), `${hash}.lcov`)
const coveredPath = (id: string, hash: string, root = ROOT): string =>
  join(root, COVERAGE, fileName(id), `${hash}.json`)

/** The source files a coverage report covers. */
export const sourcesOf = (lcov: string): string[] =>
  [...lcov.matchAll(/^SF:(.+)$/gm)].map((m) => m[1] ?? '')

/** Keeps a unit's coverage report with its pass, and the hash each file it covers had. */
export function keepReport(
  id: string,
  hash: string,
  lcov: string,
  blobs: Map<string, string>,
  root = ROOT,
): void {
  mkdirSync(join(root, COVERAGE, fileName(id)), { recursive: true })
  writeFileSync(reportPath(id, hash, root), lcov)
  const covered = Object.fromEntries(
    sourcesOf(lcov).flatMap((f) => (blobs.has(f) ? [[f, blobs.get(f) ?? '']] : [])),
  )
  writeFileSync(coveredPath(id, hash, root), JSON.stringify(covered))
}

/**
 * A unit's kept coverage report for this hash, when every file it covers is as it was: `stale` names a file that
 * changed (one the registry did not link to the unit, since a linked one changes the hash), `missing` that there
 * is no report.
 */
export function keptReport(
  id: string,
  hash: string,
  blobs: Map<string, string>,
  root = ROOT,
): { lcov?: string; stale?: string; missing?: true } {
  const lcov = reportPath(id, hash, root)
  const covered = coveredPath(id, hash, root)
  if (!existsSync(lcov) || !existsSync(covered)) return { missing: true }
  const files = parseJson(readFileSync(covered, 'utf8'))
  if (!isRecord(files)) return { missing: true }
  for (const [f, blob] of Object.entries(files)) if (blobs.get(f) !== blob) return { stale: f }
  return { lcov: readFileSync(lcov, 'utf8') }
}

// ---------------------------------------------------------------------------------------------------------------
// Why a unit runs, and what a run says.

/** Why a unit runs: no record, the last result, or the paths through the registry to what changed. */
export function why(
  id: string,
  r: RunRecord | undefined,
  hasher: Hasher,
  noCache: boolean,
  root = ROOT,
): string[] {
  if (noCache) return ['--no-cache']
  const never = NEVER_CACHED[id]
  if (never) return [`never cached: ${never}`]
  if (!r) return ['never run here']
  const hash = hasher.hash(id)
  if (passOf(r, hash)) {
    const kept = keptReport(id, hash, hasher.blobs, root)
    if (kept.stale) return [`a file its coverage report covers changed: ${kept.stale}`]
    if (kept.missing) return ['its coverage report is not kept']
    return ['cached']
  }
  const last = r.passes?.[0]
  if (!last) return [`it ${r.result === 'fail' ? 'failed' : 'did not finish'} on ${r.date}`]
  const reasons: string[] = []
  if (r.result !== 'pass')
    reasons.push(`it ${r.result === 'fail' ? 'failed' : 'did not finish'} on ${r.date}`)
  const env = hasher.envOf(id)
  for (const [k, v] of Object.entries(env))
    if (r.env[k] !== v) reasons.push(`${k}: ${r.env[k] ?? '(not recorded)'} → ${v}`)
  const before = snapshotOf(last.tree, root)
  if (!before)
    return [...reasons, `the files it passed with (tree ${last.tree}) are no longer kept`]
  const c = hasher.closure(id)
  const changed = [...c.files].filter((f) => before.get(f) !== hasher.blobs.get(f)).sort()
  for (const f of changed.slice(0, 3))
    reasons.push(`${before.has(f) ? '' : 'new: '}${pathTo(c.trail, f, id)}`)
  if (changed.length > 3) reasons.push(`and ${changed.length - 3} more file(s)`)
  if (!reasons.length)
    reasons.push(
      'what it depends on changed (a file it used is gone, the registry links it differently, or a unit it reads)',
    )
  return reasons
}

/** The counts of a `bun test` run, from its JUnit report. */
export interface TestReport {
  tests: number
  failures: number
  skipped: number
}

export function readJunit(xml: string): TestReport {
  const top = /<testsuites\b[^>]*>/.exec(xml)?.[0] ?? ''
  const attr = (name: string): number =>
    Number(new RegExp(`\\b${name}="(\\d+)"`).exec(top)?.[1] ?? 0)
  const cases = [...xml.matchAll(/<testcase\b[^>]*?(\/>|>([\s\S]*?)<\/testcase>)/g)]
  const failed = cases.filter((c) => /<(failure|error)\b/.test(c[2] ?? '')).length
  const skipped = cases.filter((c) => /<(skipped|todo)\b/.test(c[2] ?? '')).length
  return {
    tests: attr('tests') || cases.length,
    failures: attr('failures') || failed,
    skipped: attr('skipped') || skipped,
  }
}

/** The test files of a closure with `.only`: their run says nothing about the tests it left out. */
export function hasOnly(files: Iterable<string>, root = ROOT): string[] {
  return [...files].filter(
    (f) =>
      /(?:\.|_)(?:test|spec)\.[cm]?[jt]sx?$/.test(f) &&
      existsSync(join(root, f)) &&
      /\b(?:test|it|describe)\.only\s*\(/.test(readFileSync(join(root, f), 'utf8')),
  )
}

/** The result of a run. A skipped test, `.only`, or no test at all is not a pass. */
export function verdict(
  exitCode: number,
  report: TestReport | undefined,
  only: string[],
): Pick<RunRecord, 'result' | 'pass' | 'fail' | 'skip'> {
  if (!report)
    return {
      result: exitCode === 0 ? 'pass' : 'fail',
      pass: 0,
      fail: exitCode === 0 ? 0 : 1,
      skip: 0,
    }
  const counts = {
    pass: report.tests - report.failures - report.skipped,
    fail: report.failures,
    skip: report.skipped,
  }
  if (exitCode !== 0 || report.failures > 0)
    return { result: 'fail', ...counts, fail: Math.max(1, counts.fail) }
  if (report.skipped > 0 || only.length > 0 || report.tests === 0)
    return { result: 'incomplete', ...counts }
  return { result: 'pass', ...counts }
}
