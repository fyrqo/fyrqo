/** The parts of `scripts/codeql.ts` that decide what is scanned and what counts as new. */
import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { alertsOf, newAlerts, stillThere, workflowConfig, workflowLanguages } from './codeql.ts'

const workflow = readFileSync(
  join(import.meta.dir, '..', '.github', 'workflows', 'codeql.yml'),
  'utf8',
)

test("the scan reads the workflow's own languages and paths-ignore list", () => {
  expect(workflowLanguages(workflow)).toContain('javascript-typescript')
  const config = workflowConfig(workflow)
  expect(config.startsWith('paths-ignore:\n')).toBe(true)
  expect(config).toContain("  - '**/node_modules'\n")
  // Nothing of the step that follows the block.
  expect(config).not.toContain('uses:')
})

test('an alert that was dismissed and then repaired is new when it comes back', () => {
  const lines = 'rule\ta.ts\t\nrule\ta.ts\t\nrule\tb.ts\t2026-12-24T07:59:22Z\n'
  expect([...stillThere(lines)]).toEqual([['rule\ta.ts', 2]])
})

test('an alert is new when main has fewer of that rule in that file', () => {
  const sarif = {
    runs: [
      {
        results: [
          {
            ruleId: 'js/polynomial-redos',
            message: { text: 'May run slow.\nSecond line.' },
            locations: [
              {
                physicalLocation: {
                  artifactLocation: { uri: 'src/a.ts' },
                  region: { startLine: 7 },
                },
              },
            ],
          },
          {
            ruleId: 'js/polynomial-redos',
            message: { text: 'May run slow.' },
            locations: [
              {
                physicalLocation: {
                  artifactLocation: { uri: 'src/a.ts' },
                  region: { startLine: 40 },
                },
              },
            ],
          },
          {
            ruleId: 'js/xss',
            message: { text: 'Cross-site scripting.' },
            locations: [
              { physicalLocation: { artifactLocation: { uri: 'src/b.ts' }, region: {} } },
            ],
          },
        ],
      },
    ],
  }
  const found = alertsOf(sarif)
  expect(found).toEqual([
    { rule: 'js/polynomial-redos', file: 'src/a.ts', line: 7, message: 'May run slow.' },
    { rule: 'js/polynomial-redos', file: 'src/a.ts', line: 40, message: 'May run slow.' },
    { rule: 'js/xss', file: 'src/b.ts', line: 0, message: 'Cross-site scripting.' },
  ])
  // Main has one of the two in a.ts and the one in b.ts: the second in a.ts is the new one.
  const known = new Map([
    ['js/polynomial-redos\tsrc/a.ts', 1],
    ['js/xss\tsrc/b.ts', 1],
  ])
  expect(newAlerts(found, known).map((a) => a.line)).toEqual([40])
  expect(newAlerts(found, new Map())).toHaveLength(3)
  // On a changed line it is new for GitHub, whatever main has.
  const all = new Map(known).set('js/polynomial-redos\tsrc/a.ts', 2)
  expect(newAlerts(found, all, (a) => a.line === 7).map((a) => a.line)).toEqual([7])
  // Not a SARIF file: no alerts, no throw.
  expect(alertsOf('nothing')).toEqual([])
})
