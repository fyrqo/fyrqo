/**
 * The docs keep up with the code: every import path `fyrqo` publishes and every command and option of its CLI is in
 * docs/guide (the docs www.fyrqo.com serves). A new export or command without docs fails here, in the same PR.
 */
import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { BUDGETS } from '../packages/fyrqo/src/cli/framework-sizes.ts'
import { HELP } from '../packages/fyrqo/src/cli/help.ts'

const root = join(import.meta.dir, '..')
const guide = join(root, 'docs', 'guide')
const docs = readdirSync(guide)
  .filter((f) => f.endsWith('.md'))
  .map((f) => readFileSync(join(guide, f), 'utf8'))
  .join('\n')
const cliDoc = readFileSync(join(guide, 'cli.md'), 'utf8')

/** Exports an app never imports by name, and who does. */
const NOT_FOR_APPS: Record<string, string> = {
  './package.json': 'package metadata',
  './jsx-runtime': 'loaded by TypeScript and the compiler from `"jsxImportSource": "fyrqo"`',
  './jsx-dev-runtime': 'loaded by TypeScript and the compiler from `"jsxImportSource": "fyrqo"`',
  './adapters/cloudflare/runtime': 'imported by the Worker the Cloudflare adapter generates',
  './framework-sizes': "www.fyrqo.com's build measures the runtime with it",
}

test('every import path fyrqo publishes is documented in docs/guide', () => {
  const pkg: unknown = JSON.parse(
    readFileSync(join(root, 'packages', 'fyrqo', 'package.json'), 'utf8'),
  )
  const exports =
    typeof pkg === 'object' && pkg !== null ? Object.keys(Reflect.get(pkg, 'exports') ?? {}) : []
  expect(exports.length).toBeGreaterThan(10)
  const missing = exports
    .filter((e) => !(e in NOT_FOR_APPS))
    .map((e) => (e === '.' ? 'fyrqo' : `fyrqo/${e.slice(2)}`))
    .filter((spec) => !docs.includes(`'${spec}'`) && !docs.includes(`\`${spec}\``))
  expect(missing).toEqual([])
})

test('every command and option of `fyrqo --help` is in docs/guide/cli.md', () => {
  const [commands = '', options = ''] = (HELP.split('Commands:')[1] ?? '').split('Options:')
  const names: string[] = []
  for (const [, cmd = '', sub = ''] of commands.matchAll(
    /^ {2}([a-z0-9]+)(?: (<[^>]+>|[a-z][a-z-]*))?/gm,
  )) {
    if (sub.startsWith('<'))
      for (const s of sub.slice(1, -1).split('|')) names.push(`fyrqo ${cmd} ${s}`)
    else names.push(sub ? `fyrqo ${cmd} ${sub}` : `fyrqo ${cmd}`)
  }
  expect(names.length).toBeGreaterThan(8)
  const flags = [...options.matchAll(/--[a-z][a-z-]*/g)].map((m) => m[0])
  expect(flags.length).toBeGreaterThan(4)
  const missing = [
    ...names.filter((n) => !cliDoc.includes(`\`${n}`)),
    ...flags.filter((f) => !cliDoc.includes(f)),
  ]
  expect(missing).toEqual([])
})

test('the sizes the README and the guide quote are the budgets the size check enforces', () => {
  const kb = (bytes: number): number => Number((bytes / 1024).toFixed(2))
  const router = Math.round(kb(BUDGETS.router))
  const about = (bytes: number): string => (bytes / 1024).toFixed(1)
  // Where a size is quoted, and the sentence it is quoted in: a budget that moves fails here until the
  // sentence says the new number.
  const quoted: [file: string, text: string][] = [
    ['README.md', `is **${kb(BUDGETS.runtime)} KB brotli**`],
    ['README.md', `under **${kb(BUDGETS.loader)} KB**`],
    ['README.md', `client navigation (${router} KB)`],
    ['README.md', `opt-in ${router} KB client router`],
    [
      'docs/guide/contributing.md',
      `the runtime must stay under ${kb(BUDGETS.runtime)} KB brotli, the loader under ${kb(BUDGETS.loader)} KB, the store under ${kb(BUDGETS.store)} KB and the client router under ${kb(BUDGETS.router)} KB`,
    ],
    ['docs/guide/navigation.md', `about ${router} KB, loaded once`],
    ['docs/guide/navigation.md', `(about ${router} KB, compressed)`],
    ['README.md', `cookie consent if you need to. About ${about(BUDGETS.store)} KB.`],
    ['docs/guide/i18n.md', `the runtime is about ${about(BUDGETS.i18n)} KB`],
  ]
  const missing = quoted.filter(
    ([file, text]) => !readFileSync(join(root, file), 'utf8').includes(text),
  )
  expect(missing).toEqual([])
})

test('AGENTS.md names every example app', () => {
  const agents = readFileSync(join(root, 'AGENTS.md'), 'utf8')
  const row = agents.split('\n').find((l) => l.startsWith('| `examples/` |')) ?? ''
  const named = [...row.matchAll(/`([a-z0-9-]+)`/g)].map((m) => m[1]).sort()
  const apps = readdirSync(join(root, 'examples'), { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort()
  expect(named).toEqual(apps)
})
