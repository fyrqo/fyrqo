import { afterAll, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { HELP, helpOf } from '../../src/cli/help.ts'
import { optionsOf } from '../../src/cli/options.ts'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

test('help before or after subcommands never loads the project or starts work', () => {
  const root = create({ 'fyrqo.config.ts': "throw new Error('config was executed')" })
  for (const args of [
    ['-h'],
    ['build', '--help'],
    ['deploy', 'apply', '--all', '--help'],
    ['deploy', 'proxy', '-h'],
    ['config', 'show', '--help'],
    ['resources', '--help'],
    ['preview', '-h'],
    ['i18n', 'extract', '--help'],
    ['generate', 'page', 'demo', '-h'],
    ['init', '--yes', '--help'],
  ]) {
    const result = Bun.spawnSync(
      [process.execPath, join(import.meta.dir, '../../bin/fyrqo.ts'), ...args],
      { cwd: root, timeout: 5000 },
    )
    expect(result.exitCode, args.join(' ')).toBe(0)
    expect(result.stdout.toString()).toContain('Usage: fyrqo')
  }
  expect(existsSync(join(root, 'dist'))).toBe(false)
  expect(existsSync(join(root, 'src/routes/demo'))).toBe(false)
})

const of = (command: string): string => helpOf(command, optionsOf(command))
/** The commands of the whole help. */
const commands = [
  ...new Set(
    [...(HELP.split('Options:\n')[0] ?? '').matchAll(/^ {2}([a-z0-9]+) /gm)].map(
      ([, name = '']) => name,
    ),
  ),
]

test('the help of a command has its lines, and names every option it reads and no other', () => {
  expect(commands.length).toBeGreaterThan(20)
  for (const command of commands) {
    const text = of(command)
    expect(text).toStartWith(`Usage: fyrqo ${command} `)
    const started = [...text.matchAll(/^ {2}([a-z0-9]+) /gm)].map(([, name]) => name)
    expect(new Set(started)).toEqual(new Set([command]))
    const known = optionsOf(command)
    expect(known.filter((name) => !text.includes(name))).toEqual([])
    const listed = [...text.matchAll(/^ {2}(--[a-z-]+)/gm)].map(([, name = '']) => name)
    expect(listed.filter((name) => !known.includes(name))).toEqual([])
  }
})

test('a word that is no command gets the help of all', () => {
  expect(of('nope')).toBe(HELP)
  expect(of('')).toBe(HELP)
})
