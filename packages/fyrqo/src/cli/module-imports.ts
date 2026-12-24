/** What a module imports, read from its source without running it. */
import { readFileSync } from 'node:fs'
import { parseSync } from 'oxc-parser'

export interface Import {
  /** As it is written: `./parts/Card.tsx`, `fyrqo/server`. */
  from: string
  /** Whether it runs the module: `import type` does not. */
  runs: boolean
}

/** `require('./x')` and `new URL('./x', import.meta.url)`. */
const CALLS = /\b(?:require|URL)\s*\(\s*['"`]([^'"`$]+)['"`]/g
/** Every import of a file that the parser cannot read to its end. */
const WRITTEN = /\b(?:from|import|require|URL)\s*\(?\s*['"`]([^'"`$]+)['"`]/g

function read(file: string, source: string): Import[] {
  const { module, comments, errors } = parseSync(file, source)
  const running = (from: string): Import => ({ from, runs: true })
  if (errors.length > 0)
    return [...source.matchAll(WRITTEN)].flatMap(([, from]) => (from ? [running(from)] : []))
  const inComment = (at: number): boolean => comments.some((c) => c.start <= at && at < c.end)
  return [
    ...module.staticImports.map(({ moduleRequest, entries }) => ({
      from: moduleRequest.value,
      runs: entries.length === 0 || entries.some((e) => !e.isType),
    })),
    ...module.staticExports
      .flatMap((e) => e.entries)
      .flatMap(({ moduleRequest, isType }) =>
        moduleRequest ? [{ from: moduleRequest.value, runs: !isType }] : [],
      ),
    ...module.dynamicImports.flatMap(({ moduleRequest: { start, end } }) => {
      const from = /^['"`]([^$]+)['"`]$/.exec(source.slice(start, end))?.[1]
      return from ? [running(from)] : []
    }),
    ...[...source.matchAll(CALLS)].flatMap((m) =>
      m[1] && !inComment(m.index) ? [running(m[1])] : [],
    ),
  ]
}

/** What a dev server read of a file, as long as the file stays the same. */
const known = new Map<string, { hash: bigint | number; imports: readonly Import[] }>()

/** The imports of `file`: its own, and those of what it exports from elsewhere. */
export function importsOf(file: string): readonly Import[] {
  const source = readFileSync(file, 'utf8')
  const hash = Bun.hash(source)
  const before = known.get(file)
  if (before?.hash === hash) return before.imports
  const imports = read(file, source)
  known.set(file, { hash, imports })
  return imports
}
