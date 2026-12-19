import { expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FYRQO_VERSION } from '../packages/create-fyrqo/src/versions.ts'
import { TEMPLATES } from './export-templates.ts'

test('export creates a new destination, checks without writing, and replaces stale starters', () => {
  const root = mkdtempSync(join(tmpdir(), 'starter-export-'))
  const target = join(root, 'new', 'templates')
  const run = (...args: string[]) =>
    Bun.spawnSync([process.execPath, join(import.meta.dir, 'export-templates.ts'), target, ...args])
  try {
    expect(run('--check').exitCode).toBe(1)
    expect(existsSync(target)).toBe(false)
    expect(run().exitCode).toBe(0)
    expect(readdirSync(target).sort()).toEqual(TEMPLATES.map((t) => t.dir).sort())
    for (const { dir } of TEMPLATES) {
      const text = readFileSync(join(target, dir, 'package.json'), 'utf8')
      expect(text).toContain(`"fyrqo": "^${FYRQO_VERSION}"`)
    }
    const extra = join(target, 'bun-app', 'stale.txt')
    writeFileSync(extra, 'old')
    expect(run('--check').exitCode).toBe(1)
    expect(readFileSync(extra, 'utf8')).toBe('old')
    expect(run().exitCode).toBe(0)
    expect(existsSync(extra)).toBe(false)
    expect(run('--check').exitCode).toBe(0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
