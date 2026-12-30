import type { Refusal, Rule } from './rule.ts'

/** The line and the column of the offset `start` in `source`, both from 1. */
export function position(source: string, start: number): { line: number; column: number } {
  const before = source.slice(0, start)
  return { line: before.split('\n').length, column: start - before.lastIndexOf('\n') }
}

/** The line with a mistake between its neighbours, and a mark below the column. Both count from 1. */
export function codeFrame(source: string, line: number, column: number): string {
  const lines = source.split('\n')
  return [line - 1, line, line + 1]
    .filter((n) => n >= 1 && n <= lines.length)
    .map(
      (n) =>
        `${n === line ? '>' : ' '} ${String(n).padStart(4)} | ${lines[n - 1]}${n === line ? `\n       | ${' '.repeat(Math.max(0, column - 1))}^` : ''}`,
    )
    .join('\n')
}

/** The code at `at` for a message: `ctx.audit(…)`, or the start of its line. */
export function codeAt(source: string, at: number): string | undefined {
  const [line = ''] = source.slice(at).split('\n', 1)
  const called = /^[$\w.?]+(?=\()/.exec(line)?.[0]
  if (called) return `${called}(…)`
  const words = line.trim()
  if (!words || words.includes('`')) return undefined
  return words.length > 40 ? `${words.slice(0, 39)}…` : words
}

/** A construct that a target can't have, with a code frame pointing at it. */
export class PortableError extends Error {
  override name = 'PortableError'
  readonly file: string
  readonly line: number
  readonly column: number
  /** The rule of the target that the code meets. */
  readonly rule: Rule
  /** What is said of it, without the place. */
  readonly reason: string
  /** `and` has said more already. */
  noted = false
  constructor(
    refusal: Refusal,
    file: string,
    private readonly source: string,
    readonly start: number,
  ) {
    const { line, column } = position(source, start)
    super(`${file}:${line}:${column}: ${refusal.text}\n${codeFrame(source, line, column)}`)
    this.rule = refusal.rule
    this.reason = refusal.text
    this.file = file
    this.line = line
    this.column = column
  }

  /** The same with more to say. */
  and(note: string): PortableError {
    const refusal = { rule: this.rule, text: `${this.reason} ${note}` }
    const error = new PortableError(refusal, this.file, this.source, this.start)
    error.noted = true
    return error
  }
}

/**
 * The first error of several parts. The others are tried all the same where code may stay JavaScript: what is found in
 * them can be what the first one needs to know.
 */
export class Held {
  private first: PortableError | undefined
  constructor(private readonly goesOn: boolean) {}

  hold(error: unknown): void {
    if (!this.goesOn || !(error instanceof PortableError)) throw error
    this.first ??= error
  }

  release(): void {
    if (this.first) throw this.first
  }
}
