import type { Refusal, Rule } from '../targets/rule.ts'

/** The line and the column of the offset `start` in `source`, both from 1. */
export function position(source: string, start: number): { line: number; column: number } {
  const before = source.slice(0, start)
  return { line: before.split('\n').length, column: start - before.lastIndexOf('\n') }
}

/** A construct the Rust build can't translate, with a code frame pointing at it. */
export class PortableError extends Error {
  override name = 'PortableError'
  readonly file: string
  readonly line: number
  readonly column: number
  /** The rule of the target that the code meets. */
  readonly rule: Rule
  /** What is said of it, without the place. */
  readonly reason: string
  constructor(refusal: Refusal, file: string, source: string, start: number) {
    const { line, column } = position(source, start)
    const lines = source.split('\n')
    const frame = [line - 1, line, line + 1]
      .filter((n) => n >= 1 && n <= lines.length)
      .map(
        (n) =>
          `${n === line ? '>' : ' '} ${String(n).padStart(4)} | ${lines[n - 1]}${n === line ? `\n       | ${' '.repeat(Math.max(0, column - 1))}^` : ''}`,
      )
      .join('\n')
    super(`${file}:${line}:${column}: ${refusal.text}\n${frame}`)
    this.rule = refusal.rule
    this.reason = refusal.text
    this.file = file
    this.line = line
    this.column = column
  }
}
