/**
 * A page gets the reactive core without what only a server needs (`__FYRQO_BROWSER__`). The other tests run it whole.
 * Those about what both do run here once more, as a browser has it.
 */
import { expect, test } from 'bun:test'
import { join } from 'node:path'

test('the core of the browser build passes the same tests', () => {
  const files = ['reactive', 'own-writes', 'flow'].map((name) =>
    join(import.meta.dir, `${name}.test.ts`),
  )
  const run = Bun.spawnSync(
    [process.execPath, 'test', '--define', '__FYRQO_BROWSER__:true', ...files],
    { stdout: 'ignore', stderr: 'pipe' },
  )
  expect(run.stderr.toString()).toContain(' 0 fail')
  expect(run.exitCode).toBe(0)
})
