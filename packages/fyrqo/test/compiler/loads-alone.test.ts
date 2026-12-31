import { expect, test } from 'bun:test'
import { availableParallelism } from 'node:os'
import { join, relative } from 'node:path'

const SRC = join(import.meta.dir, '../../src/compiler')

/** What Bun says when it loads only `file`, or nothing. */
async function loading(file: string): Promise<string> {
  const code = `await import(${JSON.stringify(file)})`
  const child = Bun.spawn([process.execPath, '-e', code], { stdout: 'ignore', stderr: 'pipe' })
  const said = await new Response(child.stderr).text()
  return (await child.exited) === 0 ? '' : `${relative(SRC, file)}: ${said.trim()}`
}

// Two files that import each other work from one side: from the other a constant is read before it is there. Which
// side comes first depends on what a program loads first.
test('every file of the compiler loads by itself', async () => {
  const files = [...new Bun.Glob('**/*.ts').scanSync({ cwd: SRC, absolute: true })].sort()
  expect(files.length).toBeGreaterThan(100)
  const failed: string[] = []
  const work = async (): Promise<void> => {
    for (let file = files.pop(); file; file = files.pop()) {
      const said = await loading(file)
      if (said) failed.push(said)
    }
  }
  await Promise.all(Array.from({ length: Math.min(8, availableParallelism()) }, work))
  expect(failed).toEqual([])
}, 120_000)
