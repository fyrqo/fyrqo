import { expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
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

test('the Dockerfile has Bun and the copied packages only for an app that needs them', async () => {
  const outDir = mkdtempSync(join(tmpdir(), 'fyrqo-rust-'))
  const binary = join(outDir, 'app')
  writeFileSync(binary, '')
  const written = async (docker?: { bun: string }, beside = true) => {
    const rust = { binary, ...(beside ? { beside } : {}) }
    await rustAdapter(docker ? { docker } : {}).build({ outDir, rust, log: () => {} })
    return readFileSync(join(outDir, 'Dockerfile'), 'utf8')
  }
  expect(await written(undefined, false)).not.toContain('bun')
  expect(await written()).toContain(
    'COPY --from=oven/bun:1 /usr/local/bin/bun /usr/local/bin/bun\n',
  )
  expect(await written({ bun: 'own/bun:2' })).toContain('--from=own/bun:2 ')
  expect(await written()).not.toContain('node_modules')
  mkdirSync(join(outDir, 'node_modules'))
  expect(await written()).toContain('COPY node_modules/ /app/node_modules/\n')
})

test('the Dockerfile runs the binary as a numeric non-root user, which docker.user changes', async () => {
  const outDir = mkdtempSync(join(tmpdir(), 'fyrqo-rust-'))
  const binary = join(outDir, 'app')
  writeFileSync(binary, '')
  await rustAdapter().build({ outDir, rust: { binary }, log: () => {} })
  const lines = readFileSync(join(outDir, 'Dockerfile'), 'utf8').split('\n')
  // Kubernetes' runAsNonRoot can only check a numeric user, and the user must come before the entrypoint.
  expect(lines).toContain('USER 65532:65532')
  expect(lines.indexOf('USER 65532:65532')).toBeLessThan(
    lines.findIndex((l) => l.startsWith('ENTRYPOINT')),
  )
  expect(dockerfile('app', 'img', 1, '1000:1000')).toContain('USER 1000:1000\n')
  await rustAdapter({ docker: { user: '10001:10001' } }).build({
    outDir,
    rust: { binary },
    log: () => {},
  })
  expect(readFileSync(join(outDir, 'Dockerfile'), 'utf8')).toContain('USER 10001:10001\n')
})
