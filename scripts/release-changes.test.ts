// The `Changes:` paragraphs of changesets: how they are read, there and in the changelog, and the "Upgrading" text.
import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  changesIn,
  changesOf,
  changesSince,
  type Difference,
  names,
  upgrading,
} from './release-changes.ts'

const FILES = `---
'fyrqo': patch
---

Files keep their type.

Changes: a file carries \`X-Content-Type-Options: nosniff\`,
also in a range.

A value of your own stays.

**What to do:** give each file its type.
`
const LAYOUTS = `---
'fyrqo': minor
---

Changes: an endpoint has the layouts of its folder. What to do: nothing.

Changes: the build names each layout.

**What to do** in an app with endpoints:

- Read the list.
  - Each line of it.
- Build again.

More about layouts.
`
const WHAT = 'a file carries `X-Content-Type-Options: nosniff`,\nalso in a range.'
const LIST =
  '**What to do** in an app with endpoints:\n\n- Read the list.\n  - Each line of it.\n- Build again.'

test('a changeset tells what changes, and below it what to do', () => {
  expect(changesIn(FILES)).toEqual([
    { what: WHAT, todo: '**What to do:** give each file its type.' },
  ])
  expect(changesIn(LAYOUTS)).toEqual([
    { what: 'an endpoint has the layouts of its folder.', todo: 'What to do: nothing.' },
    { what: 'the build names each layout.', todo: LIST },
  ])
  expect(changesIn('---\nfyrqo: patch\n---\n\nThis changes: nothing.\n')).toEqual([])
})

test('the changelog tells the same', () => {
  // As `changeset version` writes them: the commit, and two spaces in front of every other line.
  const entries = [FILES, 'A fix.\n', LAYOUTS].map((file, i) => {
    const [first, ...rest] = (file.split('---\n').at(-1) ?? '').trim().split('\n')
    return [`- 1a2b3c${i}: ${first}`, ...rest.map((line) => `  ${line}`)].join('\n')
  })
  const log = `# fyrqo\n\n## 1.2.0\n\n### Minor Changes\n\n${entries.join('\n')}\n\n## 1.1.0\n`
  expect(changesIn(log)).toEqual([...changesIn(FILES), ...changesIn(LAYOUTS)])
})

test('what changes since a version is in the changesets that wait and in the newer versions', () => {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-changes-'))
  const file = (path: string, text: string): void => writeFileSync(join(root, path), text)
  const entry = (version: string): string =>
    `## ${version}\n\n### Patch Changes\n\n- 1a2b3c4: Changes: this came with ${version}.\n\n`
  const told = (changes: { what: string }[]): string[] => changes.map((change) => change.what)
  try {
    for (const dir of ['.changeset', 'packages/fyrqo'])
      mkdirSync(join(root, dir), { recursive: true })
    file('.changeset/one.md', FILES)
    file('.changeset/README.md', 'Changes: nobody reads this.\n')
    const log = ['1.2.0', '1.1.0', '1.0.0'].map(entry).join('')
    file('packages/fyrqo/CHANGELOG.md', `# fyrqo\n\n${log}`)
    expect(told(changesSince('1.2.0', root))).toEqual([WHAT])
    expect(told(changesSince('1.1.0', root))).toEqual([WHAT, 'this came with 1.2.0.'])
    expect(() => changesSince('1.1.1', root)).toThrow('no entry for 1.1.1')
    const { changes, before } = changesOf('1.1.0', root)
    expect([told(changes), before]).toEqual([['this came with 1.1.0.'], '1.0.0'])
    expect(changesOf('1.0.0', root).before).toBe('')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a paragraph names a header by its name, and what a page says by its words', () => {
  const at = { app: 'examples/shop', request: 'GET', address: '/files' }
  const header: Difference = {
    ...{ ...at, part: 'cache-control' },
    ...{ old: 'stale-while-revalidate=9', new: 's-maxage=60' },
  }
  const body: Difference = {
    ...at,
    part: 'body',
    old: '<p>One apple</p>',
    new: '<p>Two apples</p>',
  }
  const status: Difference = { ...at, part: 'status', old: '200', new: '404' }
  const build: Difference = {
    ...{ app: 'examples/shop', request: 'fyrqo build for rust', address: '', part: 'result' },
    ...{ old: 'works', new: "src/till.ts:3: no export 'sum' in ../sum.ts, which the loader needs" },
  }
  const json: Difference = {
    ...{ ...at, part: 'body', address: '/api/jobs' },
    ...{ old: '{"job":null}', new: '{"job":{"id":7}}' },
  }
  // An island's data, as a page has it.
  const data: Difference = { ...at, part: 'body', old: '', new: '<i data-p="{&quot;n&quot;:1}">' }
  // Its sides are only the names and sizes of files.
  const code: Difference = {
    ...{ ...at, part: 'client code', address: '' },
    ...{ old: '/_fyrqo/Set-<hash>.js: 9 bytes', new: '/_fyrqo/Set-<hash>.js: 8 bytes' },
  }
  const script: Difference = {
    ...{ ...at, part: 'body', address: '/' },
    ...{
      old: '<script type="module">a(null)</script>',
      new: '<script type="module">b(null)</script>',
    },
  }
  // A page that is empty now. The script that every such page has does not tell that.
  const page: Difference = {
    ...{ ...at, part: 'body', address: '/about', new: '' },
    old: '<html><body><h1>About</h1><script type="module">a(null)</script></body></html>',
  }
  const tells = (what: string): string[] =>
    [header, body, status, build, json, page, data, code, script]
      .filter((d) => names({ what, todo: '' }, d))
      .map((d) => (d === json ? 'json' : d === page ? 'page' : d.part))
  expect(tells('`Cache-Control: s-maxage=60`')).toEqual(['cache-control'])
  expect(tells('pages with `s-maxage`')).toEqual([])
  expect(tells('pages with `revalidate` say `Cache-Control: s-maxage…`')).toEqual(['cache-control'])
  expect(tells('`/files` says `<p>Two…</p>`')).toEqual(['body'])
  expect(tells('`/files` answers `404`')).toEqual(['status'])
  expect(tells('an island gets `"n":1`')).toEqual(['body'])
  expect(tells('only `examples/shop /files`')).toEqual([])
  expect(tells('`<p>Two…</p>` and `three`')).toEqual([])
  expect(tells('no code')).toEqual([])
  expect(tells('part of a word is no word: `app`, `Two app`')).toEqual([])
  // Code has many words, and none of them says that it is meant.
  expect(tells('a driver gets fewer calls of `set`')).toEqual([])
  expect(tells('an empty field is `null`')).toEqual([])
  // An app that stops building is told by the command and a piece of its message.
  expect(tells('`fyrqo build` stops when `../sum.ts` has no such export')).toEqual(['result'])
  expect(tells('a page may read `../sum.ts`')).toEqual([])
  expect(tells('`fyrqo build` lists each `loader`')).toEqual([])
  // Neither does a word in an answer mean it, or a number alone. With the address beside it, it does.
  expect(tells('an address that is not there answers `404`')).toEqual([])
  expect(tells('`/api/jobs` no longer says `null`')).toEqual(['json'])
  expect(tells('the first page, `/`, no longer says `null`')).toEqual([])
  expect(tells('`/about` has no `<h1>` any more')).toEqual(['page'])
  expect(tells('the loader, `<script type="module"…>`')).toEqual(['body'])
  expect(tells('an app loads other `client code`')).toEqual(['client code'])
})

test('how much more an app loads tells of every app that loads less than that', () => {
  const more = (size: string): Difference => ({
    ...{ app: 'examples/shop', request: 'file', address: '', part: 'client code', old: '' },
    new: `at most ${size} KB more with Brotli`,
  })
  const what = 'an app with islands loads other `client code` than before, `at most 1.2 KB more`.'
  const told = ['0', '0.9', '1.2', '1.3', '10'].filter((size) =>
    names({ what, todo: '' }, more(size)),
  )
  expect(told).toEqual(['0', '0.9', '1.2'])
})

test('the upgrading text begins with what an app has to do', () => {
  const text = upgrading([...changesIn(LAYOUTS), ...changesIn(FILES)], '1.1.0')
  expect(text).toBe(`## Upgrading from 1.1.0

### What your app has to do

- The build names each layout.

  **What to do** in an app with endpoints:

  - Read the list.
    - Each line of it.
  - Build again.

- A file carries \`X-Content-Type-Options: nosniff\`,
  also in a range.

  **What to do:** give each file its type.

### What you may notice

- An endpoint has the layouts of its folder.

  What to do: nothing.`)
  expect(upgrading([], '1.1.0')).toContain('names nothing that changes in your app')
})

test('a changeset that says what to do says what changes, in the changelog of fyrqo', async () => {
  const dir = join(import.meta.dir, '..', '.changeset')
  for (const file of new Bun.Glob('*.md').scanSync(dir)) {
    const text = await Bun.file(join(dir, file)).text()
    const todos = text.match(/^\**What to do\b/gm)?.length ?? 0
    const changes = changesIn(text)
    expect(`${file}: ${changes.filter((change) => change.todo).length}`).toBe(`${file}: ${todos}`)
    if (changes.length) expect(text, file).toMatch(/^["']?fyrqo["']?: /m)
  }
})
