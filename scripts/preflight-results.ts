/**
 * The preflight's passes kept in the repository itself, on the branch `preflight-results`, so that every CI run (a
 * pull request, main after the merge, a later push) skips a unit another run already passed with the same inputs.
 * Only CI writes it: a pass is a unit's hash (its files and its environment, `scripts/preflight-cache.ts`), so a pass
 * from another machine would not match anyway, and the branch is written with the run's own token (a pull request
 * from a fork has a read-only one).
 *
 *   bun scripts/preflight-results.ts pull   the branch's passes and coverage reports into `.preflight`
 *   bun scripts/preflight-results.ts push   this run's new passes onto the branch (again from its tip if another
 *                                           run pushed first)
 *
 * The branch holds `passes/<unit>/<hash>.json` (the pass, with its unit) and `coverage/<unit>/<hash>.lcov` and
 * `.json` (a unit test's report and the files it covers, as `.preflight/coverage` has them). It keeps a unit's
 * newest `KEEP` passes of the last `MAX_AGE_DAYS`, and is one commit without history: each push replaces it (with
 * a lease on the tip it read, so a run that pushed in between is read again, not overwritten), so a clone of the
 * repository never carries the passes of the past.
 *
 * Who can push can record a pass: the run's token can (`contents: write`), a pull request from a fork's cannot.
 */

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import {
  COVERAGE,
  fileName,
  KEEP,
  loadStore,
  type Pass,
  type RunRecord,
  type Store,
  saveStore,
  treeState,
} from './preflight-cache.ts'

const ROOT = join(import.meta.dir, '..')
/** The branch the passes are kept on. */
export const BRANCH = 'preflight-results'
/** Days a pass is kept: past them, the files have changed so much that it would never match again. */
export const MAX_AGE_DAYS = 60
/** Where the branch is checked out during a run. */
const CHECKOUT = '.preflight/results-branch'
/**
 * Attempts at a push another run's push got in before: the jobs of one run end together and push one after
 * another, each waiting a random while longer at every attempt.
 */
const ATTEMPTS = 20

/** A pass as the branch keeps it: with the unit it is of. */
interface Kept extends Pass {
  unit: string
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** A kept pass read back, or `undefined` for a file that is not one (cut short, another shape). */
export function readKept(text: string): Kept | undefined {
  let v: unknown
  try {
    v = JSON.parse(text)
  } catch {
    return undefined
  }
  if (!isRecord(v)) return undefined
  const { unit, hash, date, commit, tree, seconds } = v
  if (typeof unit !== 'string' || typeof hash !== 'string' || !/^[0-9a-f]{8,}$/.test(hash))
    return undefined
  return {
    unit,
    hash,
    date: typeof date === 'string' ? date : '',
    commit: typeof commit === 'string' ? commit : '',
    tree: typeof tree === 'string' ? tree : '',
    seconds: typeof seconds === 'number' ? seconds : 0,
  }
}

const files = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir) : [])

/**
 * Adds the passes of a checkout of the branch (`dir`) to the store, and their coverage reports to `.preflight`,
 * where it has none for that hash. Returns how many passes were new to the store.
 */
export function importPasses(dir: string, store: Store, root = ROOT): number {
  let added = 0
  for (const unitDir of files(join(dir, 'passes')))
    for (const name of files(join(dir, 'passes', unitDir))) {
      const kept = readKept(readFileSync(join(dir, 'passes', unitDir, name), 'utf8'))
      if (!kept || fileName(kept.unit) !== unitDir || name !== `${kept.hash}.json`) continue
      const { unit, ...pass } = kept
      const r = store.units[unit]
      if (
        r?.passes?.some((p) => p.hash === pass.hash) ||
        (r?.result === 'pass' && r.hash === pass.hash)
      )
        continue
      store.units[unit] = r ? { ...r, passes: [...(r.passes ?? []), pass] } : fromPass(pass)
      added++
    }
  for (const unitDir of files(join(dir, 'coverage'))) {
    mkdirSync(join(root, COVERAGE, unitDir), { recursive: true })
    for (const name of files(join(dir, 'coverage', unitDir))) {
      const to = join(root, COVERAGE, unitDir, name)
      if (!existsSync(to)) copyFileSync(join(dir, 'coverage', unitDir, name), to)
    }
  }
  return added
}

/** A unit's record made of one kept pass: what `cached()` reads. */
function fromPass(pass: Pass): RunRecord {
  return { ...pass, result: 'pass', pass: 0, fail: 0, skip: 0, env: {}, passes: [pass] }
}

/** The passes of the store, each with its unit: the current result's and the kept ones. */
function passesOf(store: Store): Kept[] {
  const out = new Map<string, Kept>()
  for (const [unit, r] of Object.entries(store.units)) {
    const all = [...(r.passes ?? [])]
    if (r.result === 'pass')
      all.push({ hash: r.hash, date: r.date, commit: r.commit, tree: r.tree, seconds: r.seconds })
    for (const p of all) out.set(`${unit} ${p.hash}`, { unit, ...p })
  }
  return [...out.values()]
}

/**
 * Whether a pass's date (`2026-12-16 14:05`, as the preflight writes it) is older than `MAX_AGE_DAYS` at `now`, or
 * not a date at all (it would never be dropped).
 */
export function expired(date: string, now: Date): boolean {
  const at = Date.parse(date.replace(' ', 'T'))
  return !Number.isFinite(at) || now.getTime() - at > MAX_AGE_DAYS * 86_400_000
}

/**
 * Writes the store's passes that a checkout of the branch (`dir`) does not have yet, with their coverage reports,
 * and drops the passes (and reports) past `MAX_AGE_DAYS`. Returns how many passes were written.
 */
export function exportPasses(dir: string, store: Store, now = new Date(), root = ROOT): number {
  let written = 0
  for (const p of passesOf(store)) {
    if (expired(p.date, now)) continue
    const unitDir = fileName(p.unit)
    const to = join(dir, 'passes', unitDir, `${p.hash}.json`)
    if (existsSync(to)) continue
    mkdirSync(join(dir, 'passes', unitDir), { recursive: true })
    writeFileSync(to, `${JSON.stringify(p)}\n`)
    written++
    for (const ext of ['lcov', 'json']) {
      const from = join(root, COVERAGE, unitDir, `${p.hash}.${ext}`)
      if (!existsSync(from)) continue
      mkdirSync(join(dir, 'coverage', unitDir), { recursive: true })
      copyFileSync(from, join(dir, 'coverage', unitDir, `${p.hash}.${ext}`))
    }
  }
  prune(dir, now)
  return written
}

/** Drops the passes of a checkout (and their reports) past `MAX_AGE_DAYS`, past a unit's newest `KEEP`, or unreadable. */
export function prune(dir: string, now: Date): void {
  const drop = (unitDir: string, name: string): void => {
    rmSync(join(dir, 'passes', unitDir, name))
    const hash = name.replace(/\.json$/, '')
    for (const ext of ['lcov', 'json'])
      rmSync(join(dir, 'coverage', unitDir, `${hash}.${ext}`), { force: true })
  }
  for (const unitDir of files(join(dir, 'passes'))) {
    const kept: { name: string; date: string }[] = []
    for (const name of files(join(dir, 'passes', unitDir))) {
      const pass = readKept(readFileSync(join(dir, 'passes', unitDir, name), 'utf8'))
      if (pass && !expired(pass.date, now)) kept.push({ name, date: pass.date })
      else drop(unitDir, name)
    }
    // The dates sort as text (`2026-12-16 14:05`): newest first.
    kept.sort((a, b) => b.date.localeCompare(a.date))
    for (const { name } of kept.slice(KEEP)) drop(unitDir, name)
  }
  // A report whose pass is gone (another run's prune, a cut-short push).
  for (const unitDir of files(join(dir, 'coverage')))
    for (const name of files(join(dir, 'coverage', unitDir))) {
      const hash = name.replace(/\.(lcov|json)$/, '')
      if (!existsSync(join(dir, 'passes', unitDir, `${hash}.json`)))
        rmSync(join(dir, 'coverage', unitDir, name))
    }
}

/** Runs git in `cwd`; its output, or `undefined` when it failed. */
function git(cwd: string, ...args: string[]): string | undefined {
  const r = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' })
  return r.exitCode === 0 ? r.stdout.toString().trim() : undefined
}

/** The header git sends GitHub the run's token in, as `actions/checkout` sets it. */
const HEADER = 'http.https://github.com/.extraheader'

/** The header with `GITHUB_TOKEN` (CI), else the one `root`'s checkout has (none locally: git's own credentials). */
export function authHeader(
  root: string,
  env: { [key: string]: string | undefined },
): string | undefined {
  const token = env.GITHUB_TOKEN
  if (token)
    return `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`
  return git(root, 'config', '--get', HEADER)
}

/**
 * Makes `dir` a checkout of the branch's tip on `remote` (with the token of `root`'s checkout), or an empty one
 * when there is no branch yet. Returns the tip's commit, `''` without one.
 */
function checkout(root: string, dir: string, remote: string): string {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  git(dir, 'init', '--quiet')
  git(dir, 'remote', 'add', 'origin', remote)
  const header = authHeader(root, process.env)
  if (header) git(dir, 'config', HEADER, header)
  if (git(dir, 'fetch', '--quiet', '--depth=1', 'origin', BRANCH) === undefined) return ''
  git(dir, 'checkout', '--quiet', '-B', BRANCH, 'FETCH_HEAD')
  return git(dir, 'rev-parse', 'HEAD') ?? ''
}

/** `pull`: the branch's passes into the store. Returns how many were new; 0 without a remote or a branch. */
export function pull(root = ROOT, remote = git(root, 'remote', 'get-url', 'origin')): number {
  if (!remote) return 0
  const dir = join(root, CHECKOUT)
  checkout(root, dir, remote)
  const store = loadStore(root)
  const added = importPasses(dir, store, root)
  if (added > 0) {
    const { blobs, tree } = treeState(root)
    saveStore(store, blobs, tree, root)
  }
  return added
}

/** `push`: this run's passes onto the branch, again from its new tip when another run pushed first. */
export function push(
  root = ROOT,
  remote = git(root, 'remote', 'get-url', 'origin'),
  now = new Date(),
): number {
  if (!remote) return 0
  const dir = join(root, CHECKOUT)
  const store = loadStore(root)
  const bot = [
    '-c',
    'user.name=github-actions[bot]',
    '-c',
    'user.email=41898282+github-actions[bot]@users.noreply.github.com',
  ]
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    if (attempt > 1) Bun.sleepSync(Math.random() * 1000 * attempt)
    const tip = checkout(root, dir, remote)
    const written = exportPasses(dir, store, now, root)
    git(dir, 'add', '--all')
    const tree = git(dir, 'write-tree')
    if (!tree) throw new Error('preflight-results: git write-tree failed')
    if (tip && tree === git(dir, 'rev-parse', `${tip}^{tree}`)) return 0
    // One commit, no parent: the branch never keeps the passes of the past.
    const commit = git(dir, ...bot, 'commit-tree', tree, '-m', `preflight: ${written} new pass(es)`)
    if (!commit) throw new Error('preflight-results: git commit-tree failed')
    const lease = `--force-with-lease=refs/heads/${BRANCH}:${tip}`
    if (
      git(dir, 'push', '--quiet', lease, 'origin', `${commit}:refs/heads/${BRANCH}`) !== undefined
    )
      return written
  }
  throw new Error(`preflight-results: the push failed ${ATTEMPTS} times`)
}

if (import.meta.main) {
  const mode = process.argv[2]
  if (mode === 'pull') console.log(`preflight-results: ${pull()} pass(es) from ${BRANCH}`)
  else if (mode === 'push')
    try {
      console.log(`preflight-results: ${push()} new pass(es) onto ${BRANCH}`)
    } catch (e) {
      // A pass not kept only runs again: never a reason for CI to fail.
      console.log(`::warning::${e instanceof Error ? e.message : String(e)}`)
    }
  else {
    console.error('Usage: bun scripts/preflight-results.ts pull|push')
    process.exit(2)
  }
}
