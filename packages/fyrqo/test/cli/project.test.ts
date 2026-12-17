import { expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { projectCommand } from '../../src/cli/project.ts'

test('generate respects route folders, previews, collisions and project boundaries', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-project-'))
  const generate = (...args: string[]) => projectCommand('generate', args, root)
  try {
    writeFileSync(join(root, 'fyrqo.config.ts'), "export default {srcDir:'app',routesDir:'pages'}")
    const file = join(root, 'app/pages/blog/[slug]/+page.tsx')
    await generate('page', 'blog/[slug]', '--dry-run')
    expect(existsSync(file)).toBe(false)
    await generate('page', 'blog/[slug]')
    expect(readFileSync(file, 'utf8')).toContain('function Page')
    await expect(generate('page', 'blog/[slug]')).rejects.toThrow('overwrite')
    await expect(generate('server', '../outside')).rejects.toThrow('Invalid route')
    if (process.platform !== 'win32') {
      symlinkSync(tmpdir(), join(root, 'app/pages/out'))
      await expect(generate('layout', 'out')).rejects.toThrow('overwrite')
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
