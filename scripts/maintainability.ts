/**
 * What makes a large codebase hard to change, counted (RFC 0029): files over `MAX_FILE_LINES`, functions over
 * `MAX_FUNCTION_LINES`, and blocks of `DUPLICATE_LINES` or more lines that appear in two places. TypeScript is
 * read from its syntax tree; Rust by rustfmt's layout (a `fn` and its closing brace share an indent).
 * `scripts/maintainability.test.ts` holds today's counts as a ratchet.
 *
 *   bun scripts/maintainability.ts          every file, function and duplicated block over the bar, largest first
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { parseSync } from 'oxc-parser'

export const MAX_FILE_LINES = 800
export const MAX_FUNCTION_LINES = 120
export const DUPLICATE_LINES = 12

const ROOT = join(import.meta.dir, '..')

/** The sources measured, by tree: shipped code and the scripts, not tests, fixtures or generated files. */
export const TREES: Record<string, { dir: string; ext: RegExp }> = {
  ts: { dir: 'packages/fyrqo/src', ext: /\.tsx?$/ },
  scripts: { dir: 'scripts', ext: /\.ts$/ },
  create: { dir: 'packages/create-fyrqo/src', ext: /\.ts$/ },
  rust: { dir: 'crates', ext: /\.rs$/ },
}

/** Generated files: measured where they are generated from. */
const GENERATED = [/\/spec\/types\.ts$/, /\/src\/spec\.rs$/, /\/src\/defaults\.rs$/]

/** Files of a tree, relative to the repository. */
export function sources(tree: keyof typeof TREES, root = ROOT): string[] {
  const t = TREES[tree]
  if (!t) return []
  return readdirSync(join(root, t.dir), { recursive: true })
    .map(String)
    .filter(
      (f) =>
        t.ext.test(f) &&
        !/\.test\.tsx?$/.test(f) &&
        !/(^|\/)(fixtures|tests|target|node_modules)\//.test(f) &&
        !(tree === 'rust' && !/\/src\//.test(f)),
    )
    .map((f) => join(t.dir, f))
    .filter((f) => !GENERATED.some((g) => g.test(f)))
    .sort()
}

export interface Span {
  file: string
  line: number
  lines: number
  name: string
}

/** The functions of a TypeScript file over `max` lines (declarations, methods, and arrows with a body). */
export function longTsFunctions(file: string, text: string, max = MAX_FUNCTION_LINES): Span[] {
  const lineOf = lineIndex(text)
  const out: Span[] = []
  const { program } = parseSync(file, text)
  const visit = (node: unknown, name: string): void => {
    if (Array.isArray(node)) {
      for (const n of node) visit(n, name)
      return
    }
    if (typeof node !== 'object' || node === null) return
    const type: unknown = Reflect.get(node, 'type')
    const here = nameOf(node) ?? name
    if (
      (type === 'FunctionDeclaration' ||
        type === 'FunctionExpression' ||
        type === 'ArrowFunctionExpression') &&
      Reflect.get(node, 'expression') !== true
    ) {
      const start = Number(Reflect.get(node, 'start'))
      const end = Number(Reflect.get(node, 'end'))
      const lines = lineOf(end) - lineOf(start) + 1
      if (lines > max) out.push({ file, line: lineOf(start), lines, name: here || '(anonymous)' })
    }
    for (const [k, v] of Object.entries(node)) if (k !== 'parent') visit(v, here)
  }
  visit(program, '')
  return out
}

/** A declaration's or property's name, to say which function is long. */
function nameOf(node: object): string | undefined {
  for (const key of ['id', 'key']) {
    const id: unknown = Reflect.get(node, key)
    if (typeof id === 'object' && id !== null) {
      const n: unknown = Reflect.get(id, 'name')
      if (typeof n === 'string') return n
    }
  }
  return undefined
}

/** The functions of a rustfmt-formatted Rust file over `max` lines. */
export function longRustFunctions(file: string, text: string, max = MAX_FUNCTION_LINES): Span[] {
  const lines = text.split('\n')
  const out: Span[] = []
  const FN = /^(\s*)(?:pub(?:\([^)]*\))?\s+)?(?:const\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+(\w+)/
  for (let i = 0; i < lines.length; i++) {
    const m = FN.exec(lines[i] ?? '')
    if (!m) continue
    const indent = m[1] ?? ''
    // A declaration without a body (a trait's) ends with `;` before any `{`.
    let j = i
    while (
      j < lines.length &&
      !(lines[j] ?? '').includes('{') &&
      !(lines[j] ?? '').trimEnd().endsWith(';')
    )
      j++
    if ((lines[j] ?? '').trimEnd().endsWith(';') || (lines[j] ?? '').trimEnd().endsWith('}'))
      continue
    for (let k = j + 1; k < lines.length; k++)
      if ((lines[k] ?? '') === `${indent}}`) {
        if (k - i + 1 > max) out.push({ file, line: i + 1, lines: k - i + 1, name: m[2] ?? '' })
        break
      }
  }
  return out
}

/** Line numbers (1-based) by character offset. */
function lineIndex(text: string): (offset: number) => number {
  const starts = [0]
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1)
  return (offset) => {
    let lo = 0
    let hi = starts.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if ((starts[mid] ?? 0) <= offset) lo = mid
      else hi = mid - 1
    }
    return lo + 1
  }
}

/** A line as duplication sees it: trimmed; blank lines, comments, imports and lone brackets don't count. */
function normalized(line: string): string | undefined {
  const t = line.trim()
  if (t.length < 4) return undefined
  if (/^(\/\/|\/\*|\*|#\[|use |import |export \{|} from )/.test(t)) return undefined
  return t
}

export interface Duplicate {
  lines: number
  at: { file: string; line: number }[]
}

/**
 * Blocks of at least `size` meaningful lines that appear more than once, across all the files given: each
 * maximal run is reported once, with every place it appears.
 */
export function duplicates(
  files: { file: string; text: string }[],
  size = DUPLICATE_LINES,
): Duplicate[] {
  type Line = { file: string; line: number; text: string }
  const docs: Line[][] = files.map(({ file, text }) =>
    text.split('\n').flatMap((l, i) => {
      const n = normalized(l)
      return n === undefined ? [] : [{ file, line: i + 1, text: n }]
    }),
  )
  const windows = new Map<string, { doc: number; at: number }[]>()
  docs.forEach((d, doc) => {
    for (let at = 0; at + size <= d.length; at++) {
      const key = d
        .slice(at, at + size)
        .map((l) => l.text)
        .join('\n')
      const list = windows.get(key) ?? []
      list.push({ doc, at })
      windows.set(key, list)
    }
  })
  // Runs: a window repeated at the same places as the one before it extends that block instead of starting one.
  const out: Duplicate[] = []
  const covered = new Set<string>()
  for (const [doc, d] of docs.entries())
    for (let at = 0; at + size <= d.length; at++) {
      if (covered.has(`${doc}:${at}`)) continue
      const key = d
        .slice(at, at + size)
        .map((l) => l.text)
        .join('\n')
      const places = windows.get(key) ?? []
      if (places.length < 2) continue
      let length = size
      while (
        places.every((p) => {
          const a = docs[p.doc]?.[p.at + length]
          const b = d[at + length]
          return a !== undefined && b !== undefined && a.text === b.text
        })
      )
        length++
      for (const p of places)
        for (let k = 0; k <= length - size; k++) covered.add(`${p.doc}:${p.at + k}`)
      out.push({
        lines: length,
        at: places.map((p) => ({
          file: docs[p.doc]?.[p.at]?.file ?? '',
          line: docs[p.doc]?.[p.at]?.line ?? 0,
        })),
      })
    }
  return out
}

export interface Report {
  longFiles: Span[]
  longFunctions: Span[]
  duplicates: Duplicate[]
}

/** Everything over the bar in one tree. */
export function measure(tree: keyof typeof TREES, root = ROOT): Report {
  const files = sources(tree, root).map((file) => ({
    file,
    text: readFileSync(join(root, file), 'utf8'),
  }))
  const longFiles: Span[] = []
  const longFunctions: Span[] = []
  for (const { file, text } of files) {
    const n = text.split('\n').length
    if (n > MAX_FILE_LINES) longFiles.push({ file, line: 1, lines: n, name: '' })
    longFunctions.push(
      ...(tree === 'rust' ? longRustFunctions(file, text) : longTsFunctions(file, text)),
    )
  }
  return { longFiles, longFunctions, duplicates: duplicates(files) }
}

if (import.meta.main) {
  for (const tree of Object.keys(TREES)) {
    const r = measure(tree)
    console.log(`\n${tree} (${TREES[tree]?.dir})`)
    for (const f of r.longFiles.sort((a, b) => b.lines - a.lines))
      console.log(`  file      ${f.lines} lines  ${f.file}`)
    for (const f of r.longFunctions.sort((a, b) => b.lines - a.lines))
      console.log(`  function  ${f.lines} lines  ${f.name} ${f.file}:${f.line}`)
    for (const d of r.duplicates.sort((a, b) => b.lines - a.lines))
      console.log(
        `  duplicate ${d.lines} lines  ${d.at.map((a) => `${relative('.', a.file)}:${a.line}`).join('  ')}`,
      )
  }
}
