import { expect, test } from 'bun:test'
import { affected } from './affected.ts'

test('each change runs the checks for what it touches', () => {
  expect(affected(['recipes/bun.lock'])).toEqual({ ts: true, rust: false, docs: false })
  expect(affected(['docs/guide/routing.md'])).toEqual({ ts: false, rust: false, docs: true })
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
