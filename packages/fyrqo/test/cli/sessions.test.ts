import { expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { releaseBuildModules, removeStaleSessions } from '../../src/cli/sessions.ts'

test('removes dev build folders of dead processes and keeps live ones', () => {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-dev-'))
  const live = join(root, String(process.pid))
  const dead = join(root, '2147483646')
  const junk = join(root, 'not-a-pid')
  for (const dir of [live, dead, junk]) mkdirSync(join(dir, '1'), { recursive: true })
  removeStaleSessions(root)
  expect(existsSync(live)).toBe(true)
  expect(existsSync(dead)).toBe(false)
  expect(existsSync(junk)).toBe(false)
  removeStaleSessions(join(root, 'missing')) // no folder yet: nothing to do
})

test('only modules in this dev build are released, including query variants', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'fyrqo-dev-cache-')))
  const current = join(root, '1')
  const other = join(root, '10')
  try {
    for (const dir of [current, other]) {
      mkdirSync(join(dir, 'server'), { recursive: true })
      writeFileSync(join(dir, 'server', 'app.js'), 'export const value = 42')
    }
    const path = join(current, 'server', 'app.js')
    const keys = [path, path + '?jobs=1', path + '?api=1']
    const shared = join(other, 'server', 'app.js')
    await Promise.all([...keys, shared].map((id) => import(id)))
    const cached = () => Object.keys(require.cache).filter((id) => keys.includes(id))
    expect(cached()).toHaveLength(keys.length)
    releaseBuildModules(current)
    expect(cached()).toHaveLength(0)
    expect(Object.keys(require.cache)).toContain(shared)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
