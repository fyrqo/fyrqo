import { afterAll, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { staticAdapter } from '../../../src/adapters/static/index.ts'

const scratch = mkdtempSync(join(tmpdir(), 'fyrqo-static-'))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

test('the static adapter only empties a folder inside outDir', async () => {
  const root = mkdtempSync(join(scratch, 'dir-'))
  const outDir = join(root, 'dist')
  mkdirSync(outDir)
  writeFileSync(join(root, 'keep.txt'), 'mine')
  for (const dir of ['..', '.', '../..', 'a/../..']) {
    const build = staticAdapter({ dir }).build({
      outDir,
      clientDir: join(outDir, 'client'),
      serverEntry: join(outDir, 'server.js'),
      log: () => {},
    })
    await expect(build).rejects.toThrow('must be a folder inside outDir')
  }
  expect(existsSync(join(root, 'keep.txt'))).toBe(true)
})

test('static pages cannot overwrite a build input or expose server output through preview', async () => {
  const outDir = mkdtempSync(join(scratch, 'private-'))
  const server = join(outDir, 'server')
  mkdirSync(server)
  symlinkSync(server, join(outDir, 'indirect'))
  for (const dir of [
    'client',
    'server',
    'security',
    'sourcemaps/client',
    'one/../server',
    'indirect',
  ]) {
    await expect(
      staticAdapter({ dir }).build({
        outDir,
        clientDir: join(outDir, 'client'),
        serverEntry: join(server, 'entry.js'),
        log: () => {},
      }),
    ).rejects.toThrow('overlaps reserved output')
  }
})

test('a folder that is inside outDir only by name (through a symlink) is refused', async () => {
  const root = mkdtempSync(join(scratch, 'link-'))
  const outDir = join(root, 'dist')
  mkdirSync(join(outDir, 'client'), { recursive: true })
  mkdirSync(join(root, 'src'))
  writeFileSync(join(root, 'src', 'keep.txt'), 'mine')
  // `dist/up` is the project: `up/src` names the sources.
  symlinkSync(root, join(outDir, 'up'))
  const build = staticAdapter({ dir: 'up/src' }).build({
    outDir,
    clientDir: join(outDir, 'client'),
    serverEntry: join(outDir, 'server.js'),
    log: () => {},
  })
  await expect(build).rejects.toThrow('must be a folder inside outDir')
  expect(existsSync(join(root, 'src', 'keep.txt'))).toBe(true)
})
