import { expect, test } from 'bun:test'
import { join } from 'node:path'
import type { Call } from './global-scope.ts'

const isCall = (v: unknown): v is Call =>
  typeof v === 'object' &&
  v !== null &&
  typeof Reflect.get(v, 'what') === 'string' &&
  typeof Reflect.get(v, 'stack') === 'string'

test('a Worker starts: nothing Workers forbid in the global scope runs while the modules load and the handler is made', () => {
  // A process of its own: the modules must load after the watch starts (`global-scope.ts` says why).
  const run = Bun.spawnSync([process.execPath, join(import.meta.dir, 'global-scope.ts')], {
    cwd: import.meta.dir,
    stdout: 'pipe',
    stderr: 'pipe',
  })
  if (run.exitCode !== 0) throw new Error(`global-scope.ts failed:\n${run.stderr.toString()}`)
  const parsed: unknown = JSON.parse(run.stdout.toString().trim().split('\n').at(-1) ?? '{}')
  const calls: unknown = Reflect.get(Object(parsed), 'calls')
  expect(Array.isArray(calls)).toBe(true)
  const found = (Array.isArray(calls) ? calls : []).filter(isCall)
  // Where each came from, so a failure names the code to move into the first request.
  expect(found.map((c) => `${c.what}\n${c.stack}`)).toEqual([])
})
