/**
 * Long files, long functions and duplicated blocks only go down (RFC 0029). Each budget is today's exact count,
 * as in `scripts/types.test.ts`: one more fails, and one fewer must be written down here, so a gain is kept.
 * `bun scripts/maintainability.ts` lists each one, largest first.
 */
import { describe, expect, test } from 'bun:test'
import {
  duplicates,
  longRustFunctions,
  longTsFunctions,
  measure,
  TREES,
} from './maintainability.ts'

/**
 * Counts on 2026-12-14. The largest: compiler/rust/emit.ts (2,332 lines), createHandler (816 lines). 9 files since
 * route rules (RFC 0019 §7): `config/defaults.ts` holds every default of both runtimes by rule, so it cannot split.
 */
const BUDGETS: Record<
  keyof typeof TREES,
  { files: number; functions: number; duplicates: number }
> = {
  ts: { files: 9, functions: 27, duplicates: 0 },
  scripts: { files: 1, functions: 3, duplicates: 0 },
  create: { files: 0, functions: 0, duplicates: 0 },
  rust: { files: 4, functions: 6, duplicates: 0 },
}

describe('maintainability ratchet', () => {
  for (const [tree, budget] of Object.entries(BUDGETS)) {
    test(`${TREES[tree]?.dir}: at most today's long files, long functions and duplicated blocks`, () => {
      const r = measure(tree)
      const list = (xs: { file: string; line: number; lines: number; name: string }[]) =>
        xs.map((x) => `${x.file}:${x.line} ${x.name} (${x.lines} lines)`)
      expect({
        files: r.longFiles.length,
        functions: r.longFunctions.length,
        duplicates: r.duplicates.length,
      }).toEqual(budget)
      // On a failure the lists above say which (`bun scripts/maintainability.ts`).
      expect(list(r.longFiles).length).toBe(budget.files)
    })
  }
})

describe('the measures', () => {
  const block = (tag: string) =>
    Array.from({ length: 12 }, (_, i) => `  const value${i} = compute(${i}, '${tag}')`).join('\n')

  test('a block of 12 meaningful lines in two places is one duplicate, however long the run', () => {
    const a = `${block('x')}\n  const extra = 1 + 2 + 3\n// a comment\n`
    const b = `function f() {\n${block('x')}\n  const extra = 1 + 2 + 3\n}\n`
    const found = duplicates([
      { file: 'a.ts', text: a },
      { file: 'b.ts', text: b },
    ])
    expect(found).toEqual([
      {
        lines: 13,
        at: [
          { file: 'a.ts', line: 1 },
          { file: 'b.ts', line: 2 },
        ],
      },
    ])
    // Eleven lines in common, or comments and brackets only, are not.
    expect(
      duplicates([
        { file: 'a.ts', text: block('x').split('\n').slice(1).join('\n') },
        { file: 'b.ts', text: block('y') },
      ]),
    ).toEqual([])
  })

  test('TypeScript functions are measured from the syntax tree, named by declaration or property', () => {
    const body = Array.from({ length: 5 }, (_, i) => `  call(${i})`).join('\n')
    const text = `export function big() {\n${body}\n}\nconst o = { method() {\n${body}\n} }\nconst f = (x: number) => x\n`
    expect(longTsFunctions('t.ts', text, 5).map((s) => [s.name, s.line, s.lines])).toEqual([
      ['big', 1, 7],
      ['method', 8, 7],
    ])
  })

  test('Rust functions are measured by rustfmt layout; declarations without a body are not', () => {
    const body = Array.from({ length: 5 }, (_, i) => `        call(${i});`).join('\n')
    const text = `impl A {\n    pub async fn big(&self) {\n${body}\n    }\n    fn short() {}\n}\ntrait T {\n    fn decl(&self);\n}\n`
    expect(longRustFunctions('a.rs', text, 5).map((s) => [s.name, s.line, s.lines])).toEqual([
      ['big', 2, 7],
    ])
  })
})
