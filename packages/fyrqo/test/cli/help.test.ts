import { afterAll, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

test('help before or after subcommands never loads the project or starts work', () => {
  const root = create({ 'fyrqo.config.ts': "throw new Error('config was executed')" })
  for (const args of [
    ['-h'],
    ['build', '--help'],
    ['deploy', 'apply', '--all', '--help'],
    ['deploy', 'proxy', '-h'],
    ['config', 'show', '--help'],
    ['resources', '--help'],
    ['preview', '-h'],
    ['i18n', 'extract', '--help'],
    ['generate', 'page', 'demo', '-h'],
    ['init', '--yes', '--help'],
  ]) {
    const result = Bun.spawnSync(
      [process.execPath, join(import.meta.dir, '../../bin/fyrqo.ts'), ...args],
      { cwd: root, timeout: 5000 },
    )
    expect(result.exitCode, args.join(' ')).toBe(0)
    expect(result.stdout.toString()).toContain('Usage: fyrqo')
  }
  expect(existsSync(join(root, 'dist'))).toBe(false)
  expect(existsSync(join(root, 'src/routes/demo'))).toBe(false)
})
