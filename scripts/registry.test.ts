/**
 * The test registry (scripts/registry.ts): checked in and current, every file in an area, and the edges that
 * decide what a change runs again.
 */
import { describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { closure, format, generate, listFiles, pathTo, REGISTRY_FILE } from './registry.ts'
import { report, usage } from './registry-usage.ts'

const ROOT = join(import.meta.dir, '..')

/**
 * `git init` in `dir`, and only there. Git hooks export `GIT_DIR` (the pre-push hook runs these tests), and `git init`
 * under it re-initialises that repository instead, marking it bare: every checkout of it then refuses to work.
 */
function gitInit(dir: string): void {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')))
  Bun.spawnSync(['git', 'init', '-q'], { cwd: dir, env })
}
const reg = generate()

describe('registry', () => {
  test('scripts/registry.json is the registry the code makes (`bun run gen`)', () => {
    const current = readFileSync(join(ROOT, REGISTRY_FILE), 'utf8') === format(reg)
    expect(current, 'scripts/registry.json is out of date: run `bun run gen` and commit it').toBe(
      true,
    )
  })

  test('gen:check fails on a stale registry and passes on the current one', () => {
    const manifest: unknown = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
    expect(JSON.stringify(manifest)).toContain('bun scripts/registry.ts --check')
    const dir = mkdtempSync(join(tmpdir(), 'registry-'))
    try {
      const stale = structuredClone(reg)
      delete stale.files['scripts/registry.ts']
      const file = join(dir, 'registry.json')
      writeFileSync(file, format(stale))
      const check = (path: string) =>
        Bun.spawnSync(
          [process.execPath, join(ROOT, 'scripts/registry.ts'), '--check', `--file=${path}`],
          { cwd: ROOT, stderr: 'pipe' },
        )
      const failed = check(file)
      expect(failed.exitCode).toBe(1)
      expect(failed.stderr.toString()).toContain('bun run gen')
      writeFileSync(file, format(reg))
      expect(check(file).exitCode).toBe(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 60_000)

  test('every file of the work tree is in it, in an area; one that no area takes fails', () => {
    expect(Object.keys(reg.files).sort()).toEqual(listFiles(ROOT))
    for (const [path, entry] of Object.entries(reg.files))
      expect(reg.modules[entry.module]?.area, path).toBeTruthy()
    expect(() => generate(ROOT, [...listFiles(ROOT), 'nowhere/stray.txt'])).toThrow(
      'No area for 1 file(s)',
    )
    // The files no unit tests are in the registry too, each kind with its reason.
    expect(reg.modules[reg.files['brand/logo.svg']?.module ?? '']?.area).toBe('not tested')
    expect(reg.untested['brand/']).toBeTruthy()
  })

  test('hierarchy: package → area → module → file', () => {
    const entry = reg.files['packages/fyrqo/src/core/reactive.ts']
    const module = reg.modules[entry?.module ?? '']
    expect(module).toEqual({ package: 'fyrqo', area: 'core' })
    expect(reg.modules[reg.files['crates/fyrqo/src/lib.rs']?.module ?? '']).toEqual({
      package: 'crate fyrqo',
      area: 'crate fyrqo',
    })
    expect(reg.areas.core?.files).toBeGreaterThan(2)
  })

  test('imports follow #<area> and fyrqo/* to their sources; a test of an area runs its folder', () => {
    expect(reg.files['packages/fyrqo/src/dom/index.ts']?.imports).toContain(
      'packages/fyrqo/src/core/index.ts',
    )
    const tests = reg.units['test:core']
    expect(tests?.roots).toContain('packages/fyrqo/test/core/')
    expect(tests?.cmd.slice(0, 2)).toEqual(['bun', 'test'])
    // The unit tests are exactly what `bun test packages scripts` runs, one area or script at a time.
    const units = Object.values(reg.units).filter((u) => u.kind === 'test' && u.job === 'main')
    const all = units.flatMap((u) => u.tests ?? []).sort()
    const bun = listFiles(ROOT).filter(
      (f) => /\.test\.tsx?$/.test(f) && (f.includes('packages') || f.includes('scripts')),
    )
    expect(all).toEqual(bun.sort())
    expect(reg.units.coverage?.after?.length).toBe(units.length)
  })

  test('a spec def reaches the generated Rust, so the crates that use it and the parity runs', () => {
    const def = 'packages/fyrqo/spec/defs/index.ts'
    const c = closure(reg, 'cargo-test:fyrqo')
    expect(c.files.has(def)).toBe(true)
    const path = pathTo(c.trail, def, 'cargo-test:fyrqo')
    expect(path).toContain('generated:spec')
    expect(path).toContain('/src/spec.rs')
    expect(closure(reg, 'parity:basic').files.has(def)).toBe(true)
    // A parity run builds its example, whose path is an argument and not in the script.
    const parity = closure(reg, 'parity:rust-app').files
    expect(parity.has('examples/rust-app/server/src/lib.rs')).toBe(true)
    expect(parity.has('examples/blog/fyrqo.config.ts')).toBe(false)
    // A crate's fmt reads its own files alone.
    expect(closure(reg, 'cargo-fmt:fyrqo').files.has(def)).toBe(false)
  })

  test('an e2e test builds the app it reads: its files, the client runtime, and its crates', () => {
    const c = closure(reg, 'e2e:basic')
    expect(c.files.has('examples/basic/src/routes/+page.tsx')).toBe(true)
    expect(c.files.has('packages/fyrqo/src/core/reactive.ts')).toBe(true)
    // examples/basic has a Rust crate: the build compiles it against crates/fyrqo.
    expect(c.files.has('crates/fyrqo/src/lib.rs')).toBe(true)
    expect(closure(reg, 'e2e:workflow').files.has('crates/fyrqo/src/lib.rs')).toBe(false)
    expect(c.files.has('examples/blog/fyrqo.config.ts')).toBe(false)
  })

  test('steps read what their tools read: docs are not code, Biome does not read Rust', () => {
    expect(closure(reg, 'typecheck').files.has('docs/guide/routing.md')).toBe(false)
    expect(closure(reg, 'typecheck').files.has('crates/fyrqo/src/lib.rs')).toBe(false)
    expect(closure(reg, 'lint').files.has('crates/fyrqo/src/lib.rs')).toBe(false)
    expect(closure(reg, 'lint').files.has(REGISTRY_FILE)).toBe(false)
    expect(closure(reg, 'codeql').files.has('crates/fyrqo/src/lib.rs')).toBe(true)
    expect(closure(reg, 'gen-check').files.has('docs/guide/routing.md')).toBe(true)
  })

  test('--usage lists the exports of every entry point, the apps that import them, and the unused ones', () => {
    const dir = mkdtempSync(join(tmpdir(), 'consumer-'))
    try {
      mkdirSync(join(dir, 'src'))
      writeFileSync(
        join(dir, 'src/app.tsx'),
        "import { signal } from 'fyrqo'\nimport { json } from 'fyrqo/server'\nexport const n = signal(1)\n",
      )
      writeFileSync(join(dir, 'src/page.html'), '<pm-tabs></pm-tabs>')
      writeFileSync(join(dir, 'src/app.css'), "@import '@prismora/elements/css/foundation.css';")
      writeFileSync(join(dir, 'package.json'), '{}')
      gitInit(dir)
      const repo = relative(join(ROOT, '..'), dir)
      const u = usage(ROOT, {
        app: { repo: [repo], why: 'a test' },
        gone: { repo: ['no-such-checkout-here'], why: 'a test' },
      })
      expect(u.used.get('fyrqo signal')?.has('app')).toBe(true)
      expect(u.used.get('fyrqo/server json')?.has('app')).toBe(true)
      expect(u.used.get('fyrqo/jsx-runtime *')?.has('app')).toBe(true)
      expect(u.prismora.get('app')?.elements.has('pm-tabs')).toBe(true)
      expect(u.prismora.get('app')?.stylesheets.has('@prismora/elements/css/foundation.css')).toBe(
        true,
      )
      expect(u.entries.get('fyrqo/server')?.some((e) => e.name === 'json')).toBe(true)
      expect(u.absent.join()).toContain('gone')
      const text = report(u)
      expect(text).toContain('gone (../no-such-checkout-here): not here')
      expect(text).toContain('Used by no real app')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

test("a test's `git init` leaves the repository a git hook names alone", () => {
  // As under the pre-push hook of a linked worktree: `GIT_DIR` is the worktree's git directory.
  const repo = mkdtempSync(join(tmpdir(), 'repo-'))
  const dir = mkdtempSync(join(tmpdir(), 'consumer-'))
  const clean = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')),
  )
  const git = (...args: string[]) =>
    Bun.spawnSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
      cwd: repo,
      env: clean,
    })
  try {
    git('init', '-q')
    git('commit', '-q', '--allow-empty', '-m', 'x')
    git('worktree', 'add', '-q', join(repo, 'wt'))
    const before = process.env.GIT_DIR
    process.env.GIT_DIR = join(repo, '.git', 'worktrees', 'wt')
    try {
      gitInit(dir)
    } finally {
      if (before === undefined) delete process.env.GIT_DIR
      else process.env.GIT_DIR = before
    }
    expect(git('config', '--get', 'core.bare').stdout.toString().trim()).toBe('false')
  } finally {
    rmSync(repo, { recursive: true, force: true })
    rmSync(dir, { recursive: true, force: true })
  }
})
