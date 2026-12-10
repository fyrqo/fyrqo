import { expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeStaleSessions } from '../../src/cli/sessions.ts'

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
