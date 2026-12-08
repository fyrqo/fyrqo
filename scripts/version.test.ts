import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { syncCargo } from './version.ts'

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
})

test('the Cargo files are in sync with the CLI version now', () => {
  const root = join(import.meta.dir, '..')
  const version = JSON.parse(readFileSync(join(root, 'packages/cli/package.json'), 'utf8')).version
  for (const f of ['Cargo.toml', ...new Bun.Glob('crates/*/Cargo.toml').scanSync(root)]) {
    const text = readFileSync(join(root, f), 'utf8')
    expect(syncCargo(text, version)).toBe(text)
  }
})
