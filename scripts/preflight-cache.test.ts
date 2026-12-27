/**
 * The preflight's memory (scripts/preflight-cache.ts): a change reaches exactly the units that use it, the
 * outside inputs are in every hash they can change, only a whole pass is ever reused, and a revert finds its pass.
 */
import { describe, expect, setDefaultTimeout, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  behindMain,
  checksSomething,
  command,
  outcome,
  plan,
  select,
  unitEnv,
  unknownFlags,
  withoutGit,
} from './preflight.ts'
import {
  cached,
  envKeys,
  Hasher,
  hasOnly,
  keepReport,
  keptReport,
  passOf,
  readJunit,
  record,
  verdict,
} from './preflight-cache.ts'
import { KEEP, loadStore, type RunRecord, type Store, treeState } from './preflight-records.ts'
import { generate, type Job } from './registry.ts'

// Every unit's hash is worked out several times over: 5 seconds are not enough on a busy machine.
setDefaultTimeout(30_000)

const ROOT = join(import.meta.dir, '..')
const reg = generate()
const units = plan(reg, new Set<Job>(['main', 'oldest', 'rust', 'e2e', 'codeql']), 'base')
const { blobs } = treeState()
const ENV = {
  lockfile: 'lock-1',
  bun: '1.5.0',
  oldest: '1.4.5',
  node: 'v24',
  os: 'linux',
  scripts: 'scripts-1',
  rust: 'rustc 1',
  chrome: 'Chrome 1',
  firefox: 'Firefox 1',
  fonts: 'fonts-1',
  wrangler: 'wrangler 4',
  deno: 'deno 2',
  hosts: 'wrangler 4, edge-runtime 4',
  release: 'release-1',
  base: 'base-1',
  codeql: 'codeql-1',
}
const hashes = (b: Map<string, string>, env: { [key: string]: string } = ENV) => {
  const h = new Hasher(reg, b, env)
  return new Map(units.map((u) => [u, h.hash(u)]))
}
const base = hashes(blobs)
/** The units whose hash changes when these files change. */
const changedBy = (files: string[]): Set<string> => {
  const b = new Map(blobs)
  for (const f of files) b.set(f, `changed ${b.get(f)}`)
  const after = hashes(b)
  return new Set(units.filter((u) => after.get(u) !== base.get(u)))
}
/** The units that reach a file in the registry (the coverage check also through the unit tests it reads). */
const reaching = (file: string): Set<string> => {
  const h = new Hasher(reg, blobs, ENV)
  const direct = units.filter((u) => h.closure(u).files.has(file))
  return new Set(direct)
}
const E2E = units.filter((u) => reg.units[u]?.job === 'e2e')

describe('hashes', () => {
  for (const file of [
    'packages/fyrqo/src/core/reactive.ts',
    'packages/fyrqo/src/dom/morph.ts',
    'packages/fyrqo/spec/defs/index.ts',
    'crates/fyrqo/src/lib.rs',
    'packages/fyrqo/test/core/reactive.test.ts',
    'docs/rfcs/0010-one-package.md',
    'examples/blog/src/routes/+page.tsx',
  ])
    test(`a change in ${file} changes the hash of every unit that reaches it, and of no other`, () => {
      const changed = changedBy([file])
      expect([...changed].sort()).toEqual([...reaching(file)].sort())
      expect(changed.size).toBeGreaterThan(0)
      expect(changed.size).toBeLessThan(units.length)
    })

  test('src/core runs the core, dom and compiler tests and the e2e tests, not the crates or a script', () => {
    const changed = changedBy(['packages/fyrqo/src/core/reactive.ts'])
    for (const u of [
      'test:core',
      'test:dom',
      'test:compiler',
      'coverage',
      'e2e:basic',
      'e2e:workflow',
    ])
      expect(changed.has(u), u).toBe(true)
    for (const u of ['cargo-test:fyrqo', 'clippy:fyrqo', 'test:scripts/codeql', 'test:fmt'])
      expect(changed.has(u), u).toBe(false)
  })

  test('a spec def runs the Rust tests of the crates it generates into, and the parity runs', () => {
    const changed = changedBy(['packages/fyrqo/spec/defs/index.ts'])
    for (const u of ['cargo-test:fyrqo', 'cargo-test:fyrqo-server', 'parity:basic', 'test:spec'])
      expect(changed.has(u), u).toBe(true)
    expect(changed.has('cargo-fmt:fyrqo')).toBe(false)
    expect(changed.has('test:core')).toBe(false)
  })

  test('a docs-only change runs the steps that read every file, and nothing else', () => {
    expect([...changedBy(['docs/rfcs/0010-one-package.md'])].sort()).toEqual([
      'coverage',
      'feature-docs',
      'gen-check',
      'test:scripts/code-scanning',
      'test:scripts/preflight-cache',
      // It imports preflight-cache.ts, whose registry.config.ts names docs/.
      'test:scripts/preflight-results',
      // It lists the package's exports with the registry's workspace, whose config names docs/.
      'test:scripts/public-types',
      'test:scripts/registry',
      'test:scripts/tracker',
    ])
  })

  test('a test-only change runs its own unit (and the coverage check over it)', () => {
    const changed = changedBy(['packages/fyrqo/test/core/reactive.test.ts'])
    expect(changed.has('test:core')).toBe(true)
    expect(changed.has('coverage')).toBe(true)
    expect(changed.has('test:dom')).toBe(false)
    expect(E2E.some((u) => changed.has(u))).toBe(false)
  })

  test('the lockfiles, Bun, Node and the system are in every hash; the Rust toolchain in the Rust ones', () => {
    for (const u of units)
      expect(envKeys(reg, u, new Hasher(reg, blobs, ENV).closure(u).files)).toEqual(
        expect.arrayContaining(['lockfile', 'bun', 'node', 'os', 'scripts']),
      )
    for (const key of ['lockfile', 'bun', 'node', 'os', 'scripts']) {
      const moved = hashes(blobs, { ...ENV, [key]: 'other' })
      expect(units.filter((u) => moved.get(u) === base.get(u))).toEqual([])
    }
    const rust = hashes(blobs, { ...ENV, rust: 'rustc 2' })
    const moved = units.filter((u) => rust.get(u) !== base.get(u))
    for (const u of [
      'cargo-test:fyrqo',
      'clippy:fyrqo-worker',
      'wasm32',
      'parity:blog',
      'e2e:basic',
    ])
      expect(moved, u).toContain(u)
    expect(moved).not.toContain('test:core')
    expect(moved).not.toContain('test:dom')
    // Every CLI app can read the bundled guide. Its generated config page reaches rustfmt.
    expect(moved).toContain('e2e:workflow')
    // Cargo.lock is a file of every crate.
    const lock = changedBy(['Cargo.lock'])
    expect(lock.has('cargo-test:fyrqo')).toBe(true)
    expect(lock.has('test:core')).toBe(false)
  })

  test('Chrome and the fonts are in the e2e hashes only; CodeQL, the base commit and the last release in their own', () => {
    const chrome = hashes(blobs, { ...ENV, chrome: 'Chrome 2' })
    expect(units.filter((u) => chrome.get(u) !== base.get(u)).sort()).toEqual(E2E.sort())
    const codeql = hashes(blobs, { ...ENV, codeql: 'codeql-2' })
    expect(units.filter((u) => codeql.get(u) !== base.get(u))).toEqual(['codeql'])
    const from = hashes(blobs, { ...ENV, base: 'base-2' })
    expect(units.filter((u) => from.get(u) !== base.get(u))).toEqual(['feature-docs'])
    const release = hashes(blobs, { ...ENV, release: 'release-2' })
    expect(units.filter((u) => release.get(u) !== base.get(u))).toEqual(['last-release'])
  })

  test('each host an adapter is checked on has a unit: it runs again for the source of any adapter, and for its own runtime', () => {
    const hosts = units.filter((u) => u.startsWith('host:'))
    expect(hosts).toContain('host:node')
    const moved = changedBy(['packages/fyrqo/src/adapters/vercel/index.ts'])
    expect(hosts.filter((u) => !moved.has(u))).toEqual([])
    const deno = hashes(blobs, { ...ENV, deno: 'deno 3' })
    expect(units.filter((u) => deno.get(u) !== base.get(u))).toEqual(['host:deno'])
  })
})

describe('results', () => {
  const run = (result: RunRecord['result'], hash: string): RunRecord => ({
    hash,
    result,
    pass: 1,
    fail: 0,
    skip: 0,
    seconds: 1,
    date: `d-${hash}`,
    commit: '',
    tree: `t-${hash}`,
    env: {},
  })

  test('only a pass with the same hash is reused; --no-cache reuses nothing', () => {
    expect(cached(run('pass', 'a'), 'a', 'test:core', false)).toBe(true)
    expect(cached(run('pass', 'a'), 'b', 'test:core', false)).toBe(false)
    expect(cached(run('fail', 'a'), 'a', 'test:core', false)).toBe(false)
    expect(cached(run('incomplete', 'a'), 'a', 'test:core', false)).toBe(false)
    expect(cached(undefined, 'a', 'test:core', false)).toBe(false)
    expect(cached(run('pass', 'a'), 'a', 'test:core', true)).toBe(false)
    // Never cached: it installs from npm.
    expect(cached(run('pass', 'a'), 'a', 'e2e:package', false)).toBe(false)
  })

  test('a failure, a skipped test, a run with .only or none at all writes no pass', () => {
    const report = (tests: number, failures: number, skipped: number) => ({
      tests,
      failures,
      skipped,
    })
    expect(verdict(0, report(3, 0, 0), []).result).toBe('pass')
    expect(verdict(1, report(3, 0, 0), []).result).toBe('fail')
    expect(verdict(0, report(3, 1, 0), []).result).toBe('fail')
    expect(verdict(0, report(3, 0, 1), []).result).toBe('incomplete')
    expect(verdict(0, report(0, 0, 0), []).result).toBe('incomplete')
    expect(verdict(0, report(3, 0, 0), ['scripts/x.test.ts']).result).toBe('incomplete')
    expect(verdict(0, undefined, []).result).toBe('pass')
    expect(verdict(2, undefined, []).result).toBe('fail')
    const store: Store = { units: {} }
    record(store, 'test:core', run('incomplete', 'a'))
    expect(store.units['test:core']?.passes).toEqual([])
    record(store, 'test:core', run('pass', 'a'))
    expect(passOf(store.units['test:core'], 'a')).toBeTruthy()
    // The same inputs failing now: the pass they had is dropped.
    record(store, 'test:core', run('fail', 'a'))
    expect(passOf(store.units['test:core'], 'a')).toBeUndefined()
    expect(cached(store.units['test:core'], 'a', 'test:core', false)).toBe(false)
  })

  test('reverting a change finds the pass of the tree before it; a unit keeps its last passes', () => {
    const store: Store = { units: {} }
    record(store, 'test:core', run('pass', 'before'))
    record(store, 'test:core', run('pass', 'changed'))
    expect(cached(store.units['test:core'], 'before', 'test:core', false)).toBe(true)
    expect(passOf(store.units['test:core'], 'before')?.date).toBe('d-before')
    for (let i = 0; i < KEEP; i++) record(store, 'test:core', run('pass', `h${i}`))
    expect(store.units['test:core']?.passes?.length).toBe(KEEP)
    expect(cached(store.units['test:core'], 'before', 'test:core', false)).toBe(false)
  })

  test('a coverage report holds only while the files it covers are unchanged', () => {
    const dir = mkdtempSync(join(tmpdir(), 'preflight-cover-'))
    try {
      const lcov = 'SF:packages/fyrqo/src/core/reactive.ts\nDA:1,1\nLF:1\nLH:1\nend_of_record\n'
      const files = new Map([['packages/fyrqo/src/core/reactive.ts', 'blob-1']])
      keepReport('test:core', 'h', lcov, files, dir)
      expect(keptReport('test:core', 'h', files, dir).lcov).toBe(lcov)
      const changed = new Map([['packages/fyrqo/src/core/reactive.ts', 'blob-2']])
      expect(keptReport('test:core', 'h', changed, dir).stale).toBe(
        'packages/fyrqo/src/core/reactive.ts',
      )
      expect(keptReport('test:core', 'other', files, dir).missing).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("a run's counts come from its JUnit report, and a test file with .only is found", () => {
    const xml = `<testsuites name="bun test" tests="3" failures="1" skipped="1"><testsuite name="x">
      <testcase name="a" time="2.5" />
      <testcase name="b" time="1"><failure message="no">no</failure></testcase>
      <testcase name="c" time="0"><skipped /></testcase></testsuite></testsuites>`
    expect(readJunit(xml)).toEqual({ tests: 3, failures: 1, skipped: 1 })
    expect(hasOnly(['scripts/preflight-cache.test.ts', 'scripts/missing.test.ts'])).toEqual([])
  })

  test('a unit test runs with a JUnit and a coverage report; the coverage check reads the merged one', () => {
    const cmd = command(reg, 'test:core', { junit: 'j.xml', coverage: 'c' })
    expect(cmd.slice(0, 2)).toEqual(['bun', 'test'])
    expect(cmd).toContain('--reporter-outfile=j.xml')
    expect(cmd).toContain('--coverage-dir=c')
    expect(command(reg, 'e2e:basic', { junit: 'j.xml', coverage: 'c' })).not.toContain('--coverage')
    expect(command(reg, 'coverage', { junit: '', coverage: '' })).toContain('--merged')
    expect(command(reg, 'feature-docs', { base: 'abc', junit: '', coverage: '' }).at(-1)).toBe(
      'abc',
    )
  })

  // A whole preflight run in a child process: it hashes every file of the tree, about 5 s on a CI runner under coverage.
  test('--no-cache lists every unit to run, whatever the store holds', () => {
    const r = Bun.spawnSync(
      [process.execPath, join(ROOT, 'scripts/preflight.ts'), '--affected', '--no-cache'],
      { cwd: ROOT, stdout: 'pipe', stderr: 'pipe' },
    )
    const out = r.stdout.toString()
    expect(r.exitCode, r.stderr.toString()).toBe(0)
    expect(out).toMatch(/AFFECTED: \d+ to run, 0 cached/)
    expect(out).toContain('test:core: --no-cache')
  }, 60_000)
})

test('a branch that lacks commits of origin/main is told to rebase; one that has them all is not', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fyrqo-behind-'))
  try {
    // Without `GIT_*`: under a git hook, `GIT_DIR` would point these commands at the real repository.
    const git = (...args: string[]) =>
      Bun.spawnSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
        cwd: dir,
        env: withoutGit(),
      })
    git('init', '-q', '-b', 'main')
    git('commit', '-q', '--allow-empty', '-m', 'one')
    git('update-ref', 'refs/remotes/origin/main', 'HEAD')
    git('switch', '-q', '-c', 'feature')
    git('commit', '-q', '--allow-empty', '-m', 'mine')
    expect(behindMain(dir)).toBeUndefined()
    // main moves on: another pull request merged.
    git('switch', '-q', 'main')
    git('commit', '-q', '--allow-empty', '-m', 'two')
    git('update-ref', 'refs/remotes/origin/main', 'HEAD')
    expect(behindMain(dir)).toBeUndefined()
    git('switch', '-q', 'feature')
    expect(behindMain(dir)).toStartWith('behind origin/main by 1 commit:')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 60_000)

test("under a git hook (GIT_DIR set), the scratch repository test leaves the hook's repository alone", () => {
  const decoy = mkdtempSync(join(tmpdir(), 'fyrqo-decoy-'))
  const inDecoy = (...args: string[]) =>
    Bun.spawnSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
      cwd: decoy,
      env: withoutGit(),
    })
      .stdout.toString()
      .trim()
  try {
    inDecoy('init', '-q', '-b', 'trunk')
    inDecoy('commit', '-q', '--allow-empty', '-m', 'x')
    const head = inDecoy('rev-parse', 'HEAD')
    // A child started as the pre-push hook starts the preflight: with GIT_DIR naming the decoy.
    const child = Bun.spawnSync(
      [
        process.execPath,
        'test',
        join(import.meta.dir, 'preflight-cache.test.ts'),
        '-t',
        'is told to rebase',
      ],
      { cwd: join(import.meta.dir, '..'), env: { ...withoutGit(), GIT_DIR: join(decoy, '.git') } },
    )
    expect(child.exitCode, child.stderr.toString()).toBe(0)
    expect(inDecoy('config', '--get', 'core.bare')).toBe('false')
    expect(inDecoy('rev-parse', 'HEAD')).toBe(head)
    expect(inDecoy('branch', '--format=%(refname:short)')).toBe('trunk')
  } finally {
    rmSync(decoy, { recursive: true, force: true })
  }
}, 60_000)

test('withoutGit drops the GIT_* variables a git hook exports, and keeps the rest', () => {
  expect(
    withoutGit({ GIT_DIR: '/repo/.git', GIT_INDEX_FILE: 'i', PATH: '/bin', HOME: '/h' }),
  ).toEqual({
    PATH: '/bin',
    HOME: '/h',
  })
})

test('a unit has no way to the desktop, and one for the oldest Bun finds that one first', () => {
  const env = { DISPLAY: ':0', WAYLAND_DISPLAY: 'w', DBUS_SESSION_BUS_ADDRESS: 'b', PATH: '/bin' }
  const apart = { DBUS_SESSION_BUS_ADDRESS: 'disabled:', PATH: '/bin' }
  expect(unitEnv('e2e', undefined, env)).toEqual(apart)
  expect(unitEnv('oldest', '/old', env)).toEqual({ ...apart, PATH: '/old:/bin' })
  // `gh` asks the desktop's keyring for its token.
  expect(unitEnv('codeql', undefined, env)).toEqual(env)
})

describe("one CI job's units (--no-main, --only, --except)", () => {
  test('the Rust job without the parity runs, and the parity runs alone: together, the whole Rust job', () => {
    const rust = plan(reg, new Set<Job>(['main', 'rust']), 'base')
    const crates = select(reg, rust, { noMain: true, except: ['parity:'] })
    const parity = select(reg, rust, { noMain: true, only: ['parity:'] })
    expect(crates).toContain('clippy:fyrqo')
    expect(crates).toContain('wasm32')
    expect(crates.some((id) => id.startsWith('parity:'))).toBe(false)
    expect(parity).toEqual([
      'parity:values',
      'parity:basic',
      'parity:rust-app',
      'parity:i18n',
      'parity:blog',
      'parity:services',
    ])
    expect([...crates, ...parity].sort()).toEqual(
      rust.filter((id) => reg.units[id]?.job === 'rust').sort(),
    )
    // Nothing of the main job: CI's check job runs it.
    expect(crates.concat(parity).some((id) => reg.units[id]?.job === 'main')).toBe(false)
  })

  test('without the flags, the plan as it is', () => {
    expect(select(reg, units, {})).toEqual(units)
  })
})

describe('how a CI run can end', () => {
  test('a failure fails, a skipped test fails unless allowed, and allowing it never hides a failure', () => {
    expect(outcome(0, 0, false)).toBe(0)
    expect(outcome(0, 1, false)).toBe(2)
    expect(outcome(0, 1, true)).toBe(0)
    expect(outcome(1, 0, true)).toBe(1)
    expect(outcome(1, 1, true)).toBe(1)
  })

  test('a mistyped flag in the workflow is found, and every flag ci.yml passes is known', () => {
    expect(unknownFlags(['--allow-incomplete', '--no-mian'])).toEqual(['--no-mian'])
    const ci = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8')
    const lines = [...ci.matchAll(/run: "?bun run preflight([^"\n]*)/g)].map((m) => m[1] ?? '')
    expect(lines.length).toBe(7)
    for (const line of lines)
      expect(unknownFlags(line.trim().split(/\s+/).filter(Boolean)), line).toEqual([])
  })

  test('a selection that leaves nothing to check is refused, never an empty pass', () => {
    const rust = plan(reg, new Set<Job>(['main', 'rust']), 'base')
    for (const options of [
      { noMain: true, only: ['no-such-unit'] },
      { noMain: true, only: ['parity:'], except: ['parity:'] },
    ])
      expect(checksSomething(reg, select(reg, rust, options)), JSON.stringify(options)).toBe(false)
    // `--no-main` alone: only the install producer of a main-only plan would be left, if any.
    expect(checksSomething(reg, select(reg, units, { noMain: true, only: ['install'] }))).toBe(
      false,
    )
    expect(checksSomething(reg, select(reg, rust, { noMain: true, only: ['parity:'] }))).toBe(true)
  })

  test('a store the cache gives back cut short or in an older shape counts as no store: everything runs', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fyrqo-store-'))
    try {
      mkdirSync(join(dir, '.preflight'))
      for (const text of ['{"units": {"lint": {"hash":', '[]', '{"units": 3}', '']) {
        writeFileSync(join(dir, '.preflight/status.json'), text)
        expect(loadStore(dir), text).toEqual({ units: {} })
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
