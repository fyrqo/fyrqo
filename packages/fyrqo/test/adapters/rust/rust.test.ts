import { expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dockerfile, rustAdapter } from '../../../src/adapters/rust/index.ts'

test('declares the rust runtime', () => {
  expect(rustAdapter().runtimes).toEqual(['rust'])
})

test('fails clearly without a binary', async () => {
  const outDir = mkdtempSync(join(tmpdir(), 'fyrqo-rust-'))
  await expect(rustAdapter().build({ outDir, log: () => {} })).rejects.toThrow('--runtime rust')
})

test('writes a Dockerfile for the binary', async () => {
  const outDir = mkdtempSync(join(tmpdir(), 'fyrqo-rust-'))
  const binary = join(outDir, 'app')
  writeFileSync(binary, '')
  const logs: string[] = []
  await rustAdapter({ docker: { port: 8080 } }).build({
    outDir,
    rust: { binary },
    log: (m) => logs.push(m),
  })
  const file = readFileSync(join(outDir, 'Dockerfile'), 'utf8')
  expect(file).toContain('ENTRYPOINT ["/app/server/app"]')
  expect(file).toContain('EXPOSE 8080')
  expect(logs.length).toBe(1)
})

test('docker: false skips the Dockerfile', async () => {
  const outDir = mkdtempSync(join(tmpdir(), 'fyrqo-rust-'))
  const binary = join(outDir, 'app')
  writeFileSync(binary, '')
  await rustAdapter({ docker: false }).build({ outDir, rust: { binary }, log: () => {} })
  expect(existsSync(join(outDir, 'Dockerfile'))).toBe(false)
  expect(dockerfile('srv', 'img', 1)).toContain('FROM img')
})
