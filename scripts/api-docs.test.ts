/**
 * The API reference keeps up with the package: every import path an app uses has its reference in
 * docs/guide/api.md, every value in it says what it does, and the pages hold what the generator writes today.
 */
import { beforeAll, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildDeclarations, entryPoints, exportsOf } from './api-docs.ts'
import { referenced, summary, withReferences } from './gen-api-docs.ts'

const root = join(import.meta.dir, '..')
const guide = join(root, 'docs', 'guide')

/** Import paths without a reference, and why. */
const NOT_LISTED: Record<string, string> = {
  'fyrqo/server-only': 'exports nothing: importing it marks a module as server code',
  'fyrqo/test/dom': 'exports nothing: a test preload that registers a DOM (see the Testing page)',
  'fyrqo/jsx-runtime': 'loaded by TypeScript and the compiler from `"jsxImportSource": "fyrqo"`',
  'fyrqo/jsx-dev-runtime':
    'loaded by TypeScript and the compiler from `"jsxImportSource": "fyrqo"`',
  'fyrqo/adapters/cloudflare/runtime': 'imported by the Worker the Cloudflare adapter generates',
  'fyrqo/framework-sizes': "www.fyrqo.com's build measures the runtime with it",
}

beforeAll(buildDeclarations)

test('every import path an app uses has its whole reference in docs/guide/api.md', () => {
  const whole = referenced()
    .filter((r) => r.page === 'api.md' && r.names.length === 0)
    .map((r) => r.entry)
  const wanted = entryPoints().filter((e) => !(e in NOT_LISTED))
  expect(wanted.length).toBeGreaterThan(20)
  expect(wanted.filter((e) => !whole.includes(e))).toEqual([])
  // And nothing is listed twice, or listed that the package no longer has.
  expect(whole.filter((e, i) => whole.indexOf(e) !== i)).toEqual([])
  expect(whole.filter((e) => !wanted.includes(e))).toEqual([])
})

test('a summary is a whole sentence: code and brackets in it are closed', () => {
  expect(summary('Options for `make({ retry: 2 })`. More.')).toBe(
    'Options for `make({ retry: 2 })`.',
  )
  expect(summary('A tag (`app.etag: true` before). More.')).toBe('A tag (`app.etag: true` before).')
  expect(summary('What it gives:\n\n  code()')).toBe('What it gives.')
  const count = (text: string, mark: string): number => text.split(mark).length - 1
  const cut = readFileSync(join(guide, 'api.md'), 'utf8')
    .split('\n')
    .filter((line) => line.startsWith('| `'))
    .filter(
      (line) => count(line, '`') % 2 !== 0 || /`[^`]*[.:]\s\|$/.test(line.replace(/`[^`]*`/g, '')),
    )
  expect(cut).toEqual([])
})

test('every function, constant and class an app can import says what it does', () => {
  const silent: string[] = []
  for (const entry of entryPoints()) {
    if (entry in NOT_LISTED) continue
    for (const e of exportsOf(entry).values()) {
      const value = e.kind === 'function' || e.kind === 'const' || e.kind === 'class'
      if (value && !e.doc) silent.push(`${entry}: ${e.name} (${e.file})`)
    }
  }
  expect(silent).toEqual([])
})

test('the references in docs/guide are what the generator writes (bun run gen)', () => {
  const stale = readdirSync(guide)
    .filter((f) => f.endsWith('.md'))
    .filter((f) => {
      const page = readFileSync(join(guide, f), 'utf8')
      return withReferences(page) !== page
    })
  expect(stale).toEqual([])
})

test('a reference of chosen exports names exports the entry point has', () => {
  for (const r of referenced()) {
    const all = exportsOf(r.entry)
    expect(r.names.filter((n) => !all.has(n)).map((n) => `${r.page}: ${r.entry} ${n}`)).toEqual([])
  }
})

test('the offline guide contains resolved bundle sizes and budgets for this build', () => {
  const path = join(root, 'packages/fyrqo/dist/docs')
  for (const name of readdirSync(guide).filter((name) => name.endsWith('.md'))) {
    const contents = readFileSync(join(path, name), 'utf8')
    expect(contents.match(/\{\{(?:size|budget):[^}]+\}\}/g), name).toBeNull()
    if (name === 'budgets.md') expect(contents).toMatch(/Runtime \(signals \+ DOM\) \| \d+\.\d+ KB/)
  }
})
