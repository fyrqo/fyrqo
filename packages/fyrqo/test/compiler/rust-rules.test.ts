/** The list of rules of the Rust target against what the Rust build does: the example of each one, compiled. */
import { describe, expect, test } from 'bun:test'
import { PortableError, scanModule } from '../../src/compiler/rust/index.ts'
import { WRITTEN_ANY } from '../../src/compiler/rust/rules/compiled.ts'
import { RUST_RULES } from '../../src/compiler/rust/rules/index.ts'
import { writtenAny } from '../../src/compiler/rust/untyped.ts'
import type { Rule } from '../../src/compiler/targets/rule.ts'
import { compileExample } from './rule-examples.ts'

/** The rule that stops the build on an example, if one does. */
function stopping(example: NonNullable<Rule['example']>): Rule | undefined {
  try {
    compileExample(example)
  } catch (error) {
    if (error instanceof PortableError) return error.rule
    throw error
  }
  return undefined
}

describe('the example of each rule is refused by this rule, or compiled where the list says so', () => {
  for (const { title, rules } of RUST_RULES)
    test(title, () => {
      for (const rule of rules) {
        if (!rule.example) continue
        const met = stopping(rule.example)
        const expected = rule.state === 'refused' ? rule : undefined
        expect([rule.example.code, met?.about]).toEqual([rule.example.code, expected?.about])
        expect(met).toBe(expected)
      }
    })
})

test('the build warns of the example of each rule that the list says it warns of', () => {
  const warned = RUST_RULES.flatMap(({ rules }) => rules.filter(({ state }) => state === 'warned'))
  expect(warned).toEqual([WRITTEN_ANY.rule])
  const code = WRITTEN_ANY.rule.example?.code ?? ''
  const scan = scanModule('/app/src/lib/m.ts', 'src/lib/m.ts', code)
  expect(writtenAny(scan, code)).toEqual([`/app/src/lib/m.ts:1:27: ${WRITTEN_ANY().text}`])
})

test('every rule is about something else', () => {
  const all = RUST_RULES.flatMap(({ rules }) => rules.map(({ about }) => about))
  expect(all.filter((about, i) => all.indexOf(about) !== i)).toEqual([])
})

/** Rules without an example: what code of an app can't meet by itself. One more has to be a decision. */
test('few rules have no example', () => {
  const without = RUST_RULES.flatMap(({ rules }) => rules.filter(({ example }) => !example))
  expect(without.length).toBe(17)
})
