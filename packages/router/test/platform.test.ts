/**
 * `Platform` is empty until generated declarations fill it in (RFC 0003 §2). Each fixture is
 * its own TypeScript program, because a module augmentation applies to the whole program.
 */
import { expect, test } from 'bun:test'
import { dirname, join } from 'node:path'

const tsc = join(dirname(Bun.resolveSync('typescript/package.json', import.meta.dir)), 'bin', 'tsc')
const fixtures = join(import.meta.dir, 'fixtures', 'platform')

async function check(name: string): Promise<string> {
  const proc = Bun.spawn([process.execPath, tsc, '-p', join(fixtures, name, 'tsconfig.json')], {
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [out, err] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return proc.exitCode === 0 ? '' : out + err
}

test('augmented: ctx.platform.env is typed in loaders, hooks and channel handlers', async () => {
  expect(await check('augmented')).toBe('')
}, 60_000)

test('un-augmented: Platform reads nothing without a cast, and casts still compile', async () => {
  expect(await check('plain')).toBe('')
}, 60_000)
