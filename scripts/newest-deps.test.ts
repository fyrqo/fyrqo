import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { starterPackages } from '../packages/create-fyrqo/src/scaffold.ts'
import { behind, installed, WAIT_DAYS } from './newest-deps.ts'

const ROOT = join(import.meta.dir, '..')
const OUT = Date.parse('2026-12-22T00:00:00Z')
const DAY = 86_400_000
const npm = { latest: '0.164.0', time: { '0.164.0': '2026-12-22T00:00:00Z' } }

test('the newest version holds nothing up, whatever its age', () => {
  expect(behind('parser', '0.164.0', npm, OUT + 100 * DAY)).toBeUndefined()
})

test('an older version holds a release up once the newest is out long enough', () => {
  expect(behind('parser', '0.163.0', npm, OUT + WAIT_DAYS * DAY - 1)).toBeUndefined()
  const problem = behind('parser', '0.163.0', npm, OUT + WAIT_DAYS * DAY)
  expect(problem).toStartWith(`parser 0.163.0: 0.164.0 is out for ${WAIT_DAYS} days.`)
})

test('a new app gets the newest version of each package, or the release waits', () => {
  const later = OUT + WAIT_DAYS * DAY
  expect(behind('elements', '^0.164.0', npm, later)).toBeUndefined()
  expect(behind('elements', '^0.15.0 || ^0.16.0', npm, later)).toContain('0.164.0 is out')
  const names = starterPackages().map(([name]) => name)
  expect(names).toContain('@prismora/elements')
  expect(names).toContain('typescript')
  expect(new Set(names).size).toBe(names.length)
})

test('a version without a date is a problem, not a pass', () => {
  expect(behind('parser', '0.163.0', { latest: '0.164.0', time: {} }, OUT)).toContain('0.164.0')
})

test('every package that an install of fyrqo brings is asked for with one exact version', () => {
  expect(installed().map(([name]) => name)).toEqual(['oxc-parser'])
  for (const [, version] of installed()) expect(version).toMatch(/^\d+\.\d+\.\d+$/)
})

test('the release looks before it prepares a version, and not while it publishes one', () => {
  const release = readFileSync(join(ROOT, '.github/workflows/release.yml'), 'utf8')
  const run = 'run: bun scripts/newest-deps.ts'
  expect(release.split(run)).toHaveLength(2)
  expect(release.indexOf(run)).toBeLessThan(release.indexOf('run: bun run version'))
})
