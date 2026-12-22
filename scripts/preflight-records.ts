/**
 * The preflight's store on disk (`.preflight/status.json`): its shape, and reading and writing it. This module
 * imports nothing but Node's own: `scripts/preflight-results.ts` runs from a checkout without installed packages.
 */
import { createHash } from 'node:crypto'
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

const ROOT = join(import.meta.dir, '..')
export const STORE = '.preflight/status.json'
/** The files of the trees the records were taken at, by tree. */
export const TREES = '.preflight/trees'
/** Each unit test's coverage report, by unit and hash: `<unit>/<hash>.lcov` and the files it covers. */
export const COVERAGE = '.preflight/coverage'
/** How many passing hashes a unit keeps. */
export const KEEP = 8

/** A pass a unit keeps: its hash, and when and where it was. */
export interface Pass {
  hash: string
  date: string
  commit: string
  tree: string
  seconds: number
}

export interface RunRecord {
  hash: string
  result: 'pass' | 'fail' | 'incomplete'
  pass: number
  fail: number
  skip: number
  seconds: number
  date: string
  commit: string
  /** The tree the inputs were in (git's tree hash of the work tree, new files included). */
  tree: string
  /** What outside the repository was part of the hash. */
  env: { [key: string]: string }
  /** The last passes, newest first (at most `KEEP`). */
  passes?: Pass[]
}

export interface Store {
  tree?: string
  commit?: string
  date?: string
  units: { [id: string]: RunRecord }
}

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** A JSON text read back; `undefined` for one that is not JSON (a file cut short). */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

export const sha = (data: string | Uint8Array): string =>
  createHash('sha256').update(data).digest('hex').slice(0, 32)

/** A unit's id as a file name: `test:adapters/node` → `test-adapters-node`. */
export const fileName = (id: string): string => id.replace(/[:/]/g, '-')

/** The work tree as git would commit it: its tree hash and every file's blob hash (new files included). */
export function treeState(root = ROOT): { tree: string; blobs: Map<string, string> } {
  const index = Bun.spawnSync(['git', 'rev-parse', '--git-path', 'index'], { cwd: root })
    .stdout.toString()
    .trim()
  mkdirSync(join(root, '.preflight'), { recursive: true })
  const temp = join(root, '.preflight', 'index.hash')
  // A copy of the index keeps git's record of what is unchanged, so only changed files are read and hashed.
  const indexPath = index.startsWith('/') ? index : join(root, index)
  if (existsSync(indexPath)) copyFileSync(indexPath, temp)
  else rmSync(temp, { force: true })
  const env = { ...process.env, GIT_INDEX_FILE: temp }
  const git = (args: string[]): string => {
    const r = Bun.spawnSync(['git', ...args], { cwd: root, env, stdout: 'pipe', stderr: 'pipe' })
    if (r.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr.toString()}`)
    return r.stdout.toString()
  }
  git(['add', '--all', '--', '.'])
  const tree = git(['write-tree']).trim()
  const blobs = new Map<string, string>()
  for (const line of git(['ls-files', '--stage', '-z']).split('\0')) {
    const m = /^\d+ ([0-9a-f]+) \d\t(.+)$/s.exec(line)
    if (m?.[1] && m[2]) blobs.set(m[2], m[1])
  }
  rmSync(temp, { force: true })
  return { tree, blobs }
}

const isStore = (v: unknown): v is Store => isRecord(v) && isRecord(v.units)

export function loadStore(root = ROOT): Store {
  const file = join(root, STORE)
  const parsed = existsSync(file) ? parseJson(readFileSync(file, 'utf8')) : undefined
  return isStore(parsed) ? parsed : { units: {} }
}

/** Writes the store, the files of the trees its records were taken at (for `--affected`), and drops the rest. */
export function saveStore(
  store: Store,
  blobs: Map<string, string>,
  tree: string,
  root = ROOT,
): void {
  mkdirSync(join(root, TREES), { recursive: true })
  const snapshot = join(root, TREES, `${tree}.json`)
  if (!existsSync(snapshot)) writeFileSync(snapshot, JSON.stringify(Object.fromEntries(blobs)))
  const used = new Set<string>()
  for (const r of Object.values(store.units)) {
    used.add(`${r.tree}.json`)
    for (const p of r.passes ?? []) used.add(`${p.tree}.json`)
  }
  for (const f of readdirSync(join(root, TREES)))
    if (!used.has(f)) rmSync(join(root, TREES, f), { force: true })
  // The coverage reports of passes that are no longer kept.
  const reports = join(root, COVERAGE)
  if (existsSync(reports))
    for (const dir of readdirSync(reports)) {
      const id = Object.keys(store.units).find((u) => fileName(u) === dir)
      const keep = new Set((id ? (store.units[id]?.passes ?? []) : []).map((p) => p.hash))
      for (const f of readdirSync(join(reports, dir)))
        if (!keep.has(f.replace(/\.(lcov|json)$/, '')))
          rmSync(join(reports, dir, f), { force: true })
    }
  writeFileSync(join(root, STORE), `${JSON.stringify(store, null, 1)}\n`)
}
