import { afterAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { affected } from './affected.ts'

test('each change runs the checks for what it touches', () => {
  expect(affected(['recipes/bun.lock'])).toEqual({ ts: true, rust: false, docs: false })
  expect(affected(['docs/guide/routing.md'])).toEqual({ ts: false, rust: false, docs: true })
  expect(affected(['docs/guide/deployment.md'])).toEqual({ ts: true, rust: false, docs: true })
  expect(affected(['README.md', 'docs/rfcs/0013-dependencies.md'])).toEqual({
    ts: false,
    rust: false,
    docs: false,
  })
  expect(affected(['packages/fyrqo/src/dom/index.ts'])).toEqual({
    ts: true,
    rust: false,
    docs: false,
  })
  expect(affected(['crates/fyrqo/src/app.rs'])).toEqual({ ts: false, rust: true, docs: false })
  expect(affected(['packages/fyrqo/spec/defs/index.ts'])).toEqual({
    ts: true,
    rust: true,
    docs: false,
  })
  expect(affected(['examples/basic/src/routes/+page.tsx']).rust).toBe(true)
})

test('workflow changes and unknown files run everything', () => {
  const all = { ts: true, rust: true, docs: true }
  expect(affected(['.github/workflows/ci.yml'])).toEqual(all)
  expect(affected(['something-new.toml'])).toEqual(all)
})

test('areas of the fyrqo package that both runtimes share run the Rust checks too', () => {
  for (const f of [
    'packages/fyrqo/src/config/defaults.ts',
    'packages/fyrqo/src/compiler/rust/module.ts',
    'packages/fyrqo/src/cli/crates.ts',
    'packages/fyrqo/test/spec/fixtures/serve.json',
    'packages/fyrqo/src/adapters/cloudflare/index.ts',
    'packages/fyrqo/src/targets/tauri/init.ts',
  ])
    expect(affected([f])).toEqual({ ts: true, rust: true, docs: false })
  expect(affected(['packages/fyrqo/src/cli/build.ts'])).toEqual({
    ts: true,
    rust: false,
    docs: false,
  })
})

describe('the base of a push', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fyrqo-affected-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  const git = (...args: string[]): string => {
    const r = Bun.spawnSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
      cwd: dir,
    })
    if (r.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
    return r.stdout.toString().trim()
  }
  const commit = (files: Record<string, string>): string => {
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
    git('add', '--all')
    git('commit', '--quiet', '-m', Object.keys(files).join(' '))
    return git('rev-parse', 'HEAD')
  }
  const areas = (...args: string[]): Record<string, string> =>
    Object.fromEntries(
      Bun.spawnSync(['bun', join(import.meta.dir, 'affected.ts'), ...args], { cwd: dir })
        .stdout.toString()
        .trim()
        .split('\n')
        .map((line) => line.split('=')),
    )
  const all = { ts: 'true', rust: 'true', docs: 'true' }

  git('init', '--quiet', '-b', 'main')
  const older = commit({ 'package.json': '1' })
  const green = commit({ 'package.json': '2' })
  // A version commit whose own run failed, or was cancelled; then a commit no job has anything to check in.
  const unchecked = commit({ 'package.json': '3', 'Cargo.toml': '3' })
  const head = commit({ 'README.md': 'text' })

  test('is the newest green commit: what a run that was not green left unchecked is checked again', () => {
    expect(areas(unchecked)).toEqual({ ts: 'false', rust: 'false', docs: 'false' })
    expect(areas('--green', green, older)).toEqual({ ts: 'true', rust: 'true', docs: 'false' })
  })

  test('is never the commit itself: its run again checks what it checked before', () => {
    expect(areas('--green', head, green, older)).toEqual({
      ts: 'true',
      rust: 'true',
      docs: 'false',
    })
  })

  test('a file that moves out of an area is a change in that area', () => {
    const before = commit({ 'Cargo.lock': 'one\ntwo\nthree\n' })
    git('mv', 'Cargo.lock', 'notes.md')
    git('commit', '--quiet', '-m', 'move')
    expect(areas(before)).toMatchObject({ rust: 'true' })
  })

  test('skips commits this one is not built on, and without any everything runs', () => {
    git('checkout', '--quiet', '--orphan', 'elsewhere')
    const elsewhere = commit({ 'other.md': 'x' })
    git('checkout', '--quiet', 'main')
    expect(areas('--green', elsewhere, green)).toMatchObject({ rust: 'true', docs: 'false' })
    expect(areas('--green', elsewhere, 'f'.repeat(40))).toEqual(all)
    expect(areas('--green')).toEqual(all)
    expect(areas()).toEqual(all)
  })
})
