/**
 * What the code scanning on a pull request refuses, refused here first: a finding there costs a CI round trip,
 * a failure here costs a second. Read from the syntax tree (as `scripts/types.test.ts` does), over every
 * TypeScript file of the repository, tests included: the scanner reads those too.
 *
 * - `text.replace('>', …)` and `text.replace(/>/, …)`: a string, or a regular expression without `g`, replaces the
 *   first occurrence only. For a single mark (`*`, `>`, a quote, a slash) that is rarely what was meant, and it is
 *   reported as an incomplete sanitization (`js/incomplete-sanitization`). Write `replaceAll`. When one occurrence is
 *   the point, name the place with a longer text: `html.replace('<script', …)`.
 * - `value % n` on bytes from `crypto.getRandomValues` favours the low results unless `n` divides 256
 *   (`js/biased-cryptographic-random`). Mask the bits and draw again, or use `crypto.randomUUID()`.
 */
import { expect, test } from 'bun:test'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseSync } from 'oxc-parser'

const ROOT = join(import.meta.dir, '..')
const DIRS = ['packages', 'scripts', 'e2e', 'examples']

interface SyntaxNode {
  type: string
  start: number
  [key: string]: unknown
}

const isNode = (value: unknown): value is SyntaxNode =>
  typeof value === 'object' && value !== null && 'type' in value && 'start' in value

const named = (node: unknown, name: string): boolean =>
  isNode(node) && node.type === 'Identifier' && node.name === name

/** The text of a string written in the source (quoted, or a template without `${}`); `undefined` for anything else. */
function textOf(node: unknown): string | undefined {
  if (!isNode(node)) return undefined
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value
  if (node.type !== 'TemplateLiteral' || !Array.isArray(node.expressions)) return undefined
  if (node.expressions.length > 0 || !Array.isArray(node.quasis)) return undefined
  const [only] = node.quasis
  const value = isNode(only) ? only.value : undefined
  return typeof value === 'object' &&
    value !== null &&
    'cooked' in value &&
    typeof value.cooked === 'string'
    ? value.cooked
    : undefined
}

/**
 * One character that is not a letter or a digit (`*`, `>`, `"`, `/`, a line break): what escaping and sanitizing replace, and
 * what the scanner reports. A longer text (`'__ENTRY__'`, a line of a fixture) names one known place.
 */
const isMark = (text: string | undefined): boolean =>
  text !== undefined && /^([^\p{L}\p{N}\s]|\n)$/u.test(text)

/** Whether `replace` with this pattern changes the first of such marks only: `'>'`, `/>/`, not `/>/g`. */
function firstMark(node: unknown): boolean {
  const regex = isNode(node) && node.type === 'Literal' ? node.regex : undefined
  if (typeof regex !== 'object' || regex === null) return isMark(textOf(node))
  if (!('pattern' in regex && 'flags' in regex)) return false
  const { pattern, flags } = regex
  if (typeof pattern !== 'string' || typeof flags !== 'string' || flags.includes('g')) return false
  // Escaped, or with no meaning of its own in a pattern.
  return pattern.startsWith('\\')
    ? pattern === '\\n' || isMark(pattern.slice(1))
    : isMark(pattern) && !/[.^$|]/.test(pattern)
}

type Finding = 'replace of one mark, first occurrence only' | 'remainder of a random byte'

function findings(file: string, source: string): [Finding, number][] {
  const found: [Finding, number][] = []
  // How many of the functions around the place being read draw random bytes.
  let drawing = 0
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item)
      return
    }
    if (!isNode(value)) return
    if (value.type === 'CallExpression' && Array.isArray(value.arguments)) {
      const callee = value.callee
      if (
        isNode(callee) &&
        callee.type === 'MemberExpression' &&
        named(callee.property, 'replace') &&
        value.arguments.length === 2 &&
        firstMark(value.arguments[0])
      )
        found.push(['replace of one mark, first occurrence only', value.start])
    }
    // Only in a function that draws random bytes: a remainder elsewhere is arithmetic.
    if (drawing > 0 && value.type === 'BinaryExpression' && value.operator === '%') {
      const n = value.right
      const fair =
        isNode(n) && n.type === 'Literal' && typeof n.value === 'number' && 256 % n.value === 0
      if (!fair) found.push(['remainder of a random byte', value.start])
    }
    const draws =
      /Function/.test(value.type) &&
      typeof value.end === 'number' &&
      source.slice(value.start, value.end).includes('getRandomValues(')
    if (draws) drawing++
    for (const key of Object.keys(value)) visit(value[key])
    if (draws) drawing--
  }
  visit(parseSync(file, source).program)
  return found
}

/** Folders of dependencies and build output: not sources. */
const SKIP = new Set(['node_modules', 'dist', '.fyrqo', 'target'])

/**
 * The files under `dir`, relative to it. A skipped folder is left before it is entered, and a link is not followed:
 * a checkout from before the one package (RFC 0010) can still hold workspace links in a package's `node_modules`
 * that lead round in a loop, which a recursive `readdirSync` follows until `ELOOP`.
 */
function sources(dir: string, under = ''): string[] {
  const found: string[] = []
  for (const entry of readdirSync(join(dir, under), { withFileTypes: true })) {
    const path = under ? `${under}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      if (!SKIP.has(entry.name)) found.push(...sources(dir, path))
    } else if (entry.isFile()) found.push(path)
  }
  return found
}

// It scans every source file: under a loaded preflight that passed Bun's 5 s default, as #146's scans did.
test('nothing the code scanning refuses is in the sources', () => {
  const at: string[] = []
  for (const dir of DIRS) {
    const base = join(ROOT, dir)
    const files = sources(base).filter(
      (f) =>
        /\.tsx?$/.test(f) &&
        !f.endsWith('.d.ts') &&
        // This file: it holds one of each as a string, to test itself with.
        f !== 'code-scanning.test.ts',
    )
    for (const f of files) {
      const source = readFileSync(join(base, f), 'utf8')
      for (const [kind, offset] of findings(join(base, f), source))
        at.push(`${dir}/${f}:${source.slice(0, offset).split('\n').length}: ${kind}`)
    }
  }
  expect(at, 'see the top of scripts/code-scanning.test.ts for what to write instead').toEqual([])
}, 60_000)

test('the walk skips dependency folders and links, so old workspace links that loop do not stop it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'code-scanning-'))
  try {
    mkdirSync(join(dir, 'a/src'), { recursive: true })
    mkdirSync(join(dir, 'a/node_modules/@fyrqo'), { recursive: true })
    mkdirSync(join(dir, 'b/node_modules/@fyrqo'), { recursive: true })
    writeFileSync(join(dir, 'a/src/x.ts'), '')
    writeFileSync(join(dir, 'a/node_modules/dep.ts'), '')
    // a → b → a, as `openapi → router → data → spec → openapi` was.
    symlinkSync('../../../b/node_modules/@fyrqo/b', join(dir, 'a/node_modules/@fyrqo/a'))
    symlinkSync('../../../a/node_modules/@fyrqo/a', join(dir, 'b/node_modules/@fyrqo/b'))
    symlinkSync('src', join(dir, 'a/link'))
    expect(sources(dir)).toEqual(['a/src/x.ts'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the check sees what it is for', () => {
  const kinds = (source: string): Finding[] => findings('x.ts', source).map(([kind]) => kind)
  expect(kinds("export const a = (s: string) => s.replace('*', 'x')")).toEqual([
    'replace of one mark, first occurrence only',
  ])
  expect(kinds('export const a = (s: string) => s.replace(`>`, "x")')).toEqual([
    'replace of one mark, first occurrence only',
  ])
  // A longer text names one known place: that is a replacement of that place, not an escape.
  expect(kinds("export const a = (s: string) => s.replace('__ENTRY__', 'x')")).toEqual([])
  // A regular expression without `g` is read like the string.
  for (const first of ['/\\*/', '/>/', '/"/i', '/\\n/', '"\\n"'])
    expect(kinds(`export const a = (s: string) => s.replace(${first}, 'x')`)).toEqual([
      'replace of one mark, first occurrence only',
    ])
  for (const other of ['/\\*/g', '/^\\//', '/<script/', '/./', '/\\s/'])
    expect(
      kinds(`export const a = (s: string) => s.replace(${other}, 'x').replaceAll('*', 'x')`),
    ).toEqual([])
  expect(
    kinds(
      'export const a = () => [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b % 31)',
    ),
  ).toEqual(['remainder of a random byte'])
  expect(
    kinds(
      'export const a = () => [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b % 16)',
    ),
  ).toEqual([])
})
