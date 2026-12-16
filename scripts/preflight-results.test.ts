/**
 * The preflight's passes on the branch `preflight-results` (scripts/preflight-results.ts): what one run pushes,
 * another pulls and skips; the branch stays one commit, bounded in passes and age; a file that is not a pass is
 * never read as one; and every CI job that runs the preflight reads the branch before and writes it after.
 */
import { describe, expect, test } from 'bun:test'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cached, KEEP, loadStore, record, type Store } from './preflight-cache.ts'
import {
  authHeader,
  BRANCH,
  expired,
  exportPasses,
  importPasses,
  MAX_AGE_DAYS,
  prune,
  pull,
  push,
  readKept,
} from './preflight-results.ts'

const NOW = new Date('2026-12-16T12:00:00')
const TODAY = '2026-12-16 10:00'

const temp = (name: string): string => mkdtempSync(join(tmpdir(), `preflight-results-${name}-`))

const git = (cwd: string, ...args: string[]): string => {
  const r = Bun.spawnSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd,
    stdout: 'pipe',
    stderr: 'pipe',
  })
  if (r.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr.toString()}`)
  return r.stdout.toString().trim()
}

/** A store with one pass of `unit` at `hash`. */
function storeWith(unit: string, hash: string, date = TODAY): Store {
  const store: Store = { units: {} }
  record(store, unit, {
    hash,
    result: 'pass',
    pass: 1,
    fail: 0,
    skip: 0,
    seconds: 2,
    date,
    commit: 'c0ffee',
    tree: 'beef',
    env: {},
  })
  return store
}

/** Writes a pass file into a checkout of the branch. */
function writePass(dir: string, unit: string, hash: string, date: string): void {
  const unitDir = join(dir, 'passes', unit.replace(/[:/]/g, '-'))
  mkdirSync(unitDir, { recursive: true })
  writeFileSync(
    join(unitDir, `${hash}.json`),
    JSON.stringify({ unit, hash, date, commit: 'c', tree: 't', seconds: 1 }),
  )
}

/** A work tree with one commit whose `origin` is a fresh bare repository. */
function workTree(origin: string): string {
  const root = temp('root')
  git(root, 'init', '--quiet')
  writeFileSync(join(root, 'a.txt'), 'a')
  git(root, 'add', 'a.txt')
  git(root, 'commit', '--quiet', '-m', 'a')
  git(root, 'remote', 'add', 'origin', origin)
  return root
}

describe('a pass file', () => {
  test('is read only when it is one', () => {
    const good = {
      unit: 'test:core',
      hash: 'abcdef12',
      date: TODAY,
      commit: 'c',
      tree: 't',
      seconds: 3,
    }
    expect(readKept(JSON.stringify(good))).toEqual(good)
    expect(readKept('{"unit":')).toBeUndefined()
    expect(readKept('[]')).toBeUndefined()
    expect(readKept(JSON.stringify({ ...good, unit: 1 }))).toBeUndefined()
    // A hash names files: nothing but hex digits, so never a path.
    expect(readKept(JSON.stringify({ ...good, hash: '../../x' }))).toBeUndefined()
    expect(readKept(JSON.stringify({ ...good, hash: 'abc' }))).toBeUndefined()
    // Fields a pass can do without read as empty.
    expect(readKept(JSON.stringify({ unit: 'u', hash: 'abcdef12' }))).toEqual({
      unit: 'u',
      hash: 'abcdef12',
      date: '',
      commit: '',
      tree: '',
      seconds: 0,
    })
  })

  test('expires after MAX_AGE_DAYS, or at once without a date', () => {
    const daysAgo = (n: number): string =>
      new Date(NOW.getTime() - n * 86_400_000).toLocaleString('sv').slice(0, 16)
    expect(expired(daysAgo(MAX_AGE_DAYS - 1), NOW)).toBe(false)
    expect(expired(daysAgo(MAX_AGE_DAYS + 1), NOW)).toBe(true)
    expect(expired('', NOW)).toBe(true)
    expect(expired('yesterday', NOW)).toBe(true)
  })
})

describe('the branch and the store', () => {
  test('a pass written to the branch is a pass read back, with its coverage report', () => {
    const from = temp('from')
    const branch = temp('branch')
    const to = temp('to')
    const store = storeWith('test:core', 'abcdef12')
    mkdirSync(join(from, '.preflight/coverage/test-core'), { recursive: true })
    writeFileSync(join(from, '.preflight/coverage/test-core/abcdef12.lcov'), 'SF:a.ts\n')
    writeFileSync(join(from, '.preflight/coverage/test-core/abcdef12.json'), '{"a.ts":"1"}')

    expect(exportPasses(branch, store, NOW, from)).toBe(1)
    expect(exportPasses(branch, store, NOW, from)).toBe(0)
    const read: Store = { units: {} }
    expect(importPasses(branch, read, to)).toBe(1)
    expect(cached(read.units['test:core'], 'abcdef12', 'test:core', false)).toBe(true)
    expect(cached(read.units['test:core'], 'abcdef13', 'test:core', false)).toBe(false)
    expect(readFileSync(join(to, '.preflight/coverage/test-core/abcdef12.lcov'), 'utf8')).toBe(
      'SF:a.ts\n',
    )
    // Read twice, it is one pass.
    expect(importPasses(branch, read, to)).toBe(0)
    expect(read.units['test:core']?.passes).toHaveLength(1)
  })

  test('a pass joins the passes a unit already has, and a kept report is not replaced', () => {
    const branch = temp('branch')
    const root = temp('root')
    writePass(branch, 'test:core', 'abcdef12', TODAY)
    mkdirSync(join(branch, 'coverage/test-core'), { recursive: true })
    writeFileSync(join(branch, 'coverage/test-core/abcdef12.lcov'), 'theirs')
    mkdirSync(join(root, '.preflight/coverage/test-core'), { recursive: true })
    writeFileSync(join(root, '.preflight/coverage/test-core/abcdef12.lcov'), 'mine')
    const store = storeWith('test:core', '11111111')
    expect(importPasses(branch, store, root)).toBe(1)
    expect(store.units['test:core']?.passes?.map((p) => p.hash)).toEqual(['11111111', 'abcdef12'])
    // The last run's own result stays what it was.
    expect(store.units['test:core']?.hash).toBe('11111111')
    expect(readFileSync(join(root, '.preflight/coverage/test-core/abcdef12.lcov'), 'utf8')).toBe(
      'mine',
    )
  })

  test('a file in the wrong place, or not a pass, is not read', () => {
    const branch = temp('branch')
    writePass(branch, 'test:core', 'abcdef12', TODAY)
    // Named for another hash than it holds, or in another unit's folder.
    writeFileSync(
      join(branch, 'passes/test-core/99999999.json'),
      readFileSync(join(branch, 'passes/test-core/abcdef12.json')),
    )
    mkdirSync(join(branch, 'passes/test-dom'))
    writeFileSync(
      join(branch, 'passes/test-dom/abcdef12.json'),
      readFileSync(join(branch, 'passes/test-core/abcdef12.json')),
    )
    writeFileSync(join(branch, 'passes/test-core/cut.json'), '{"unit":"test:co')
    const store: Store = { units: {} }
    expect(importPasses(branch, store, temp('root'))).toBe(1)
    expect(Object.keys(store.units)).toEqual(['test:core'])
  })

  test('the branch keeps a unit’s newest KEEP passes of the last MAX_AGE_DAYS, and their reports only', () => {
    const branch = temp('branch')
    const hashes = Array.from({ length: KEEP + 2 }, (_, i) => `${String(i).padStart(2, '0')}abcdef`)
    hashes.forEach((h, i) => {
      writePass(branch, 'test:core', h, `2026-12-${String(i + 1).padStart(2, '0')} 10:00`)
    })
    writePass(branch, 'test:dom', 'aaaaaaaa', '2026-01-01 10:00')
    writeFileSync(join(branch, 'passes/test-dom/bbbbbbbb.json'), 'not json')
    mkdirSync(join(branch, 'coverage/test-core'), { recursive: true })
    for (const h of hashes) writeFileSync(join(branch, `coverage/test-core/${h}.lcov`), '')
    writeFileSync(join(branch, 'coverage/test-core/ffffffff.lcov'), '')

    prune(branch, NOW)
    const newest = hashes.slice(2).map((h) => `${h}.json`)
    expect(readdirSync(join(branch, 'passes/test-core')).sort()).toEqual(newest.sort())
    expect(readdirSync(join(branch, 'passes/test-dom'))).toEqual([])
    expect(readdirSync(join(branch, 'coverage/test-core')).sort()).toEqual(
      hashes
        .slice(2)
        .map((h) => `${h}.lcov`)
        .sort(),
    )
  })
})

describe('pull and push', () => {
  test('what one run pushes, another pulls and skips; the branch stays one commit', () => {
    const origin = temp('origin')
    git(origin, 'init', '--quiet', '--bare')
    const a = workTree(origin)
    const b = workTree(origin)

    // No branch yet: nothing to pull.
    expect(pull(a, origin)).toBe(0)
    mkdirSync(join(a, '.preflight'), { recursive: true })
    writeFileSync(
      join(a, '.preflight/status.json'),
      JSON.stringify(storeWith('test:core', 'abcdef12')),
    )
    expect(push(a, origin, NOW)).toBe(1)
    // Nothing new: no commit.
    const tip = git(origin, 'rev-parse', BRANCH)
    expect(push(a, origin, NOW)).toBe(0)
    expect(git(origin, 'rev-parse', BRANCH)).toBe(tip)

    expect(pull(b, origin)).toBe(1)
    expect(cached(loadStore(b).units['test:core'], 'abcdef12', 'test:core', false)).toBe(true)

    // B's own pass joins A's on the branch, which is still a single commit.
    const store = loadStore(b)
    Object.assign(store.units, storeWith('test:dom', '12345678').units)
    writeFileSync(join(b, '.preflight/status.json'), JSON.stringify(store))
    expect(push(b, origin, NOW)).toBe(1)
    expect(git(origin, 'rev-list', '--count', BRANCH)).toBe('1')
    expect(git(origin, 'ls-tree', '-r', '--name-only', BRANCH).split('\n').sort()).toEqual([
      'passes/test-core/abcdef12.json',
      'passes/test-dom/12345678.json',
    ])
  })

  test('without a remote there is nothing to pull or push', () => {
    const root = temp('lonely')
    git(root, 'init', '--quiet')
    expect(pull(root)).toBe(0)
    expect(push(root)).toBe(0)
    expect(existsSync(join(root, '.preflight/results-branch'))).toBe(false)
  })

  test('CI’s token is sent as actions/checkout sends it', () => {
    const header = authHeader(temp('root'), { GITHUB_TOKEN: 'tok' })
    expect(header).toBe(`AUTHORIZATION: basic ${btoa('x-access-token:tok')}`)
  })
})

test('every CI job that runs the preflight pulls the passes before it and pushes them after', () => {
  const ci = readFileSync(join(import.meta.dir, '../.github/workflows/ci.yml'), 'utf8')
  const jobs = ci.split(/\n {2}(?=[a-z-]+:\n)/).filter((j) => j.includes('bun run preflight'))
  expect(jobs.length).toBeGreaterThan(0)
  for (const job of jobs) {
    const at = (s: string): number => job.indexOf(s)
    expect(at('contents: write')).toBeGreaterThan(-1)
    expect(at('preflight-results.ts pull')).toBeGreaterThan(-1)
    expect(at('preflight-results.ts pull')).toBeLessThan(at('bun run preflight'))
    expect(at('preflight-results.ts push')).toBeGreaterThan(at('bun run preflight'))
    expect(job).not.toContain('actions/cache')
  }
})
