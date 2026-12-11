import { expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { staticAdapter } from '../../../src/adapters/static/index.ts'

test('the static adapter only empties a folder inside outDir', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-static-dir-'))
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
