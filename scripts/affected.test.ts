import { expect, test } from 'bun:test'
import { affected } from './affected.ts'

test('each change runs the checks for what it touches', () => {
  expect(affected(['docs/guide/routing.md'])).toEqual({ ts: false, rust: false, docs: true })
  expect(affected(['README.md', 'docs/ROADMAP.md'])).toEqual({
    ts: false,
    rust: false,
    docs: false,
  })
  expect(affected(['packages/dom/src/index.ts'])).toEqual({ ts: true, rust: false, docs: false })
  expect(affected(['crates/fyrqo/src/app.rs'])).toEqual({ ts: false, rust: true, docs: false })
  expect(affected(['packages/spec/defs/index.ts'])).toEqual({ ts: true, rust: true, docs: false })
  expect(affected(['examples/basic/src/routes/+page.tsx']).rust).toBe(true)
})

test('workflow changes and unknown files run everything', () => {
  const all = { ts: true, rust: true, docs: true }
  expect(affected(['.github/workflows/ci.yml'])).toEqual(all)
  expect(affected(['something-new.toml'])).toEqual(all)
})
