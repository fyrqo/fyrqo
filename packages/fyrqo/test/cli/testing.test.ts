/**
 * `fyrqo/test` used the way an app uses it: an app folder with `preload = ["fyrqo/test/dom"]` runs its own
 * tests (rendering an island, its server HTML, a loader, a store, the whole app in-process, its jobs, time and
 * fetch).
 */
import { expect, test } from 'bun:test'
import { cpSync, mkdtempSync, renameSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const repo = join(import.meta.dir, '..', '..', '..', '..')

test('an app runs its tests with fyrqo/test', async () => {
  const app = mkdtempSync(join(tmpdir(), 'fyrqo-testing-'))
  try {
    cpSync(join(import.meta.dir, 'fixtures', 'testing-app'), app, { recursive: true })
    symlinkSync(join(repo, 'examples', 'basic', 'node_modules'), join(app, 'node_modules'), 'dir')
    // Named so this repo's own test run skips it: it needs the app's preload.
    renameSync(join(app, 'app-test.tsx'), join(app, 'app.test.tsx'))
    const proc = Bun.spawn(['bun', 'test'], { cwd: app, stdout: 'pipe', stderr: 'pipe' })
    const [out, err] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ])
    const code = await proc.exited
    if (code !== 0) console.error(out, err)
    expect(err).toContain('10 pass')
    expect(code).toBe(0)
  } finally {
    rmSync(app, { recursive: true, force: true })
  }
}, 60_000)
