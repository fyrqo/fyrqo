import { expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { projectCommand } from '../../src/cli/project.ts'
import { buildApp, projects } from './fixtures/app.ts'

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

test('typed generators share the configured layout and reject malformed inputs before writing', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-generate-'))
  const generate = (...args: string[]) => projectCommand('g', args, root)
  const read = (path: string) => readFileSync(join(root, 'app', path), 'utf8')
  try {
    writeFileSync(
      join(root, 'fyrqo.config.ts'),
      "export default {srcDir:'app',routesDir:'pages',channelsDir:'events'}",
    )
    for (const invalid of ['GET,GET', 'GET,', 'BAD', 'GET,patch()', 'get,GET']) {
      await expect(generate('route', '/users', '--methods', invalid)).rejects.toThrow('methods')
    }
    for (const kind of ['channel', 'store', 'island']) {
      await expect(generate(kind, '../escape')).rejects.toThrow('identifier')
      await expect(generate(kind, 'test', '--methods', 'GET')).rejects.toThrow('methods')
      await generate(kind, 'cart')
    }
    expect(read('events/cart.ts')).toContain('export const contract')
    expect(read('components/Cart.tsx')).toContain('function Cart')
    expect(read('stores/cart.ts')).toContain('const cartStore')
    await generate('server', '/ping', '--methods', 'post,GET')
    expect(read('pages/ping/+server.ts')).toContain('function POST')
    await generate('contract', '/health')
    expect(read('contracts/health/contract.ts')).toContain("path: '/health'")
    await expect(generate('route', '/ping')).rejects.toThrow('overwrite')
    expect(existsSync(join(root, 'app/contracts/ping/contract.ts'))).toBe(false)
    const route = ['route', '/users/[id]', '--methods', 'GET,PATCH']
    await generate(...route, '--dry-run')
    expect(existsSync(join(root, 'app/contracts/users'))).toBe(false)
    await generate(...route)
    expect(read('contracts/users/[id]/contract.ts')).toContain("method: 'PATCH'")
    expect(read('pages/users/[id]/+server.ts')).toContain('implement(GETContract')
    expect(read('pages/users/[id]/server.test.ts')).toContain("test('PATCH /users/[id]'")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the generated route builds and its contract tests run', async () => {
  const { create, remove } = projects()
  const root = create({ 'src/contracts/.keep': '' })
  try {
    const modules = join(root, 'node_modules')
    symlinkSync(join(import.meta.dir, '../../../../examples/basic/node_modules'), modules, 'dir')
    await projectCommand('g', ['route', '/users/[id]', '--methods', 'GET,PATCH'], root)
    await projectCommand('g', ['channel', 'chat'], root)
    await projectCommand('g', ['store', 'cart'], root)
    await projectCommand('g', ['island', 'Counter'], root)
    const result = await buildApp(root)
    expect(result.clientInputs).toEqual([])
    const run = Bun.spawnSync([process.execPath, 'test', './src'], { cwd: root, stderr: 'pipe' })
    expect(run.exitCode, run.stderr.toString()).toBe(0)
    expect(run.stderr.toString()).toContain('2 pass')
  } finally {
    remove()
  }
}, 30000)
