/**
 * Type escapes in `fyrqo`'s source only go down. Every `any`, double cast or suppressed error is a place where the
 * compiler stops checking, and where a change (often an AI agent's) can be wrong without a type error. The budgets
 * are today's counts: removing escapes means lowering the number here, adding one fails this test. Prefer `unknown`
 * with a type guard, a generic, or a better type.
 */
import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const SRC = join(import.meta.dir, '..', 'packages', 'fyrqo', 'src')

/** Each escape, and how many the source may have. */
const BUDGET = {
  /** `any` in a type. Today: JSX's `ElementType`, the untyped API client, a realtime peer. */
  any: { pattern: /\bas any\b|:\s*any\b|<any>|\bany\[\]/g, max: 4 },
  /** `x as unknown as T`: a cast the compiler would refuse. */
  'as unknown as': { pattern: /\bas unknown as\b/g, max: 37 },
  /** `as never`: silences every check on a value. */
  'as never': { pattern: /\bas never\b/g, max: 15 },
  /** Suppressed errors: none, ever. */
  '@ts-ignore / @ts-expect-error / @ts-nocheck': {
    pattern: /@ts-(?:ignore|expect-error|nocheck)\b/g,
    max: 0,
  },
} as const

const files = readdirSync(SRC, { recursive: true })
  .map(String)
  .filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.d.ts'))

for (const [name, { pattern, max }] of Object.entries(BUDGET)) {
  test(`type escapes: ${name} at most ${max}`, () => {
    const found: string[] = []
    for (const f of files) {
      const lines = readFileSync(join(SRC, f), 'utf8').split('\n')
      lines.forEach((line, i) => {
        for (const _ of line.matchAll(pattern)) found.push(`${f}:${i + 1}`)
      })
    }
    expect(found.length, found.join('\n')).toBeLessThanOrEqual(max)
  })
}
