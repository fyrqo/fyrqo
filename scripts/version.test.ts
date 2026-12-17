import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { addPatchEntry, bumpPatch, CARGO_FILES, followingRelease, syncCargo } from './version.ts'

test('a release moves the crates to the npm version, pinned exactly to each other', () => {
  const toml = `[workspace.package]
version = "0.1.0"
edition = "2024"

[workspace.dependencies]
fyrqo = { path = "crates/fyrqo", version = "=0.1.0" }
serde = { version = "1" }
`
  const out = syncCargo(toml, '0.2.0')
  expect(out).toContain('[workspace.package]\nversion = "0.2.0"')
  expect(out).toContain('fyrqo = { path = "crates/fyrqo", version = "=0.2.0" }')
  expect(out).toContain('serde = { version = "1" }')
  // An app crate (the examples) depends on the release's major.minor.
  expect(syncCargo('[dependencies]\nfyrqo = "0.1"\nserde = "1.0"\n', '0.2.0')).toBe(
    '[dependencies]\nfyrqo = "0.2"\nserde = "1.0"\n',
  )
  // The same written as a table (the built-ins' features off): 0.13.0 shipped first with its examples on 0.12.
  expect(
    syncCargo('[dependencies]\nfyrqo = { version = "0.1", default-features = false }\n', '0.2.0'),
  ).toBe('[dependencies]\nfyrqo = { version = "0.2", default-features = false }\n')
})

test('every example crate that depends on fyrqo is one the release moves', () => {
  const root = join(import.meta.dir, '..')
  const moved = new Set(CARGO_FILES.flatMap((g) => [...new Bun.Glob(g).scanSync(root)]))
  const examples = [...new Bun.Glob('examples/**/Cargo.toml').scanSync(root)].filter(
    (f) => !f.includes('/target/') && /^fyrqo = /m.test(readFileSync(join(root, f), 'utf8')),
  )
  expect(examples.length).toBeGreaterThan(2)
  expect(examples.filter((f) => !moved.has(f))).toEqual([])
})

test('the Cargo files are in sync with the CLI version now', () => {
  const root = join(import.meta.dir, '..')
  const version = JSON.parse(
    readFileSync(join(root, 'packages/fyrqo/package.json'), 'utf8'),
  ).version
  for (const f of CARGO_FILES.flatMap((g) => [...new Bun.Glob(g).scanSync(root)])) {
    const text = readFileSync(join(root, f), 'utf8')
    expect(syncCargo(text, version)).toBe(text)
  }
})

test('create-fyrqo is released when the fyrqo version it writes changes, and only then', () => {
  expect(bumpPatch('0.7.0')).toBe('0.7.1')
  expect(bumpPatch('1.9.9')).toBe('1.9.10')
  // fyrqo 0.7.0 → 0.7.1 with no create-fyrqo changeset: create-fyrqo 0.7.0 → 0.7.1.
  expect(
    followingRelease({ before: '0.7.0', after: '0.7.1' }, { before: '0.7.0', after: '0.7.0' }),
  ).toBe('0.7.1')
  // create-fyrqo has its own changeset: changesets already bumped it.
  expect(
    followingRelease({ before: '0.7.0', after: '0.8.0' }, { before: '0.7.0', after: '0.8.0' }),
  ).toBeUndefined()
  // Only create-fyrqo changed: nothing to follow.
  expect(
    followingRelease({ before: '0.7.1', after: '0.7.1' }, { before: '0.7.0', after: '0.7.1' }),
  ).toBeUndefined()
})

test('the follow-up release goes on top of the changelog', () => {
  const log = '# create-fyrqo\n\n## 0.7.0\n\n### Minor Changes\n\n- one package\n'
  expect(addPatchEntry(log, '0.7.1', 'New apps depend on `fyrqo` ^0.7.1.')).toBe(
    '# create-fyrqo\n\n## 0.7.1\n\n### Patch Changes\n\n- New apps depend on `fyrqo` ^0.7.1.\n\n## 0.7.0\n\n### Minor Changes\n\n- one package\n',
  )
})
