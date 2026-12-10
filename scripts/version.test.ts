import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { CARGO_FILES, syncCargo } from './version.ts'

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
