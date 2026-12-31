/** The tests that stand in the server's own parts in Duoryn. The portable compiler has no command for them, so they become a program. */
import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { COMPILER } from './duoryn-run.ts'

const PARTS = join(import.meta.dir, '../../src/compiler/duoryn/server')
const HEAD = /^test "([^"]*)"(?: uses ([\w, ]+))? \{$/gm

/** The part with a function for each of its tests, and a program that calls them one after the other. */
function program(code: string): { code: string; names: string[] } {
  const names: string[] = []
  const used = new Set(['console'])
  const functions = code.replace(HEAD, (_, name: string, uses: string | undefined) => {
    for (const one of uses?.split(', ') ?? []) used.add(one)
    return `private fn part_test_${names.push(name)}()${uses ? ` uses ${uses}` : ''} {`
  })
  const calls = names.map((name, i) => `    part_test_${i + 1}()\n    print("${name}")\n`)
  return {
    code: `${functions}\nfn main() uses ${[...used].join(', ')} {\n${calls.join('')}}\n`,
    names,
  }
}

const parts = readdirSync(PARTS).filter(
  (file) => file.endsWith('.duo') && readFileSync(join(PARTS, file), 'utf8').includes('\ntest "'),
)

test('some parts have tests of their own', () => {
  expect(parts).toContain('gate.duo')
})

test.each(COMPILER && process.platform === 'linux' && process.arch === 'x64' ? parts : [])(
  'the tests in %s pass',
  (file) => {
    const folder = mkdtempSync(join(tmpdir(), 'fyrqo-parts-'))
    try {
      const { code, names } = program(readFileSync(join(PARTS, file), 'utf8'))
      writeFileSync(join(folder, 'app.duo'), code)
      for (const other of readdirSync(PARTS)) copyFileSync(join(PARTS, other), join(folder, other))
      const compiler = /\.[cm]?js$/.test(COMPILER ?? '')
        ? [process.execPath, COMPILER ?? '']
        : [COMPILER ?? '']
      const [command = '', ...before] = compiler
      const built = spawnSync(command, [...before, 'build', 'app.duo', '-o', 'app'], {
        cwd: folder,
        encoding: 'utf8',
      })
      expect([built.status, built.stdout + built.stderr]).toEqual([0, expect.any(String)])
      const ran = spawnSync(join(folder, 'app'), { cwd: folder, encoding: 'utf8' })
      expect([ran.status, ran.stderr, ran.stdout.trim().split('\n')]).toEqual([0, '', names])
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  },
  60_000,
)
