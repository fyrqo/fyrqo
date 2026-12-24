import { existsSync, readFileSync } from 'node:fs'
import { relative } from 'node:path'

/** A problem as Bun's bundler tells it. Its line is one of the code that it was given, which may be compiled. */
export interface BuildProblem {
  message: string
  position?: { file: string; line: number; lineText: string } | null
}

/** Where the source has the problem, `src/card.tsx:3: `. A check that throws names its place itself, and has no line. */
function placeOf({ position }: BuildProblem, root: string): string {
  if (!position?.line || !existsSync(position.file)) return ''
  const source = readFileSync(position.file, 'utf8').split(/\r?\n/)
  const line = source.indexOf(position.lineText) + 1
  return `${relative(root, position.file).split('\\').join('/')}${line ? `:${line}` : ''}: `
}

/** The problems of a build that failed, a line for each: a missing package fails every import of it the same way. */
export function buildErrors(problems: readonly BuildProblem[], root: string): string {
  const first = new Map<string, BuildProblem>()
  for (const problem of problems)
    if (!first.has(problem.message)) first.set(problem.message, problem)
  return [...first.values()].map((p) => `  ${placeOf(p, root)}${p.message}`).join('\n')
}
