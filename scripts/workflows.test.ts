import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const dir = join(import.meta.dir, '..', '.github', 'workflows')

test('every action in the workflows is pinned to a commit, with its version beside it', () => {
  const loose: string[] = []
  for (const file of readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)))
    for (const [i, line] of readFileSync(join(dir, file), 'utf8').split('\n').entries()) {
      const m = /^\s*(?:-\s+)?uses:\s*(\S+)(.*)$/.exec(line)
      if (!m?.[1] || m[1].startsWith('./')) continue
      if (!/@[0-9a-f]{40}$/.test(m[1]) || !/#\s*\S/.test(m[2] ?? ''))
        loose.push(`${file}:${i + 1} ${m[1]}`)
    }
  expect(loose).toEqual([])
})
