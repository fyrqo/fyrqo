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

test('the CI run Release waits on uses Linux runners only, so a macOS or Windows queue cannot hold a release', () => {
  const ci = readFileSync(join(dir, 'ci.yml'), 'utf8')
  const release = readFileSync(join(dir, 'release.yml'), 'utf8')
  // Release's gate reads the conclusion of ci.yml's run for its commit (a cancelled job fails that run).
  expect(release).toContain('actions/workflows/ci.yml/runs')
  expect(ci).not.toMatch(/macos-|windows-/)
  for (const m of ci.matchAll(/^\s*runs-on:\s*(.+)$/gm)) expect(m[1]?.trim()).toBe('ubuntu-latest')
  // The other systems still build, after a merge, in their own workflow.
  const platforms = readFileSync(join(dir, 'platforms.yml'), 'utf8')
  expect(platforms).toContain('macos-latest')
  expect(platforms).toContain('windows-latest')
})

test('release attachments consume the Changesets v2 package list and fail on missing output', () => {
  const workflow = readFileSync(join(dir, 'release.yml'), 'utf8')
  expect(workflow).toContain('steps.changesets.outputs.published-packages')
  expect(workflow).toContain('jq -er')
})
