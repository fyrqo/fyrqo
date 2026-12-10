import { expect, test } from 'bun:test'
import { bumps, undocumented } from './feature-docs.ts'

const set = (body: string, level = 'minor') => `---\n"fyrqo": ${level}\n---\n\n${body}\n`

test('bump levels come from the frontmatter only', () => {
  expect(bumps(set('x'))).toEqual(['minor'])
  expect(bumps('---\n"fyrqo": patch\n"create-fyrqo": minor\n---\n\nmajor: not this')).toEqual([
    'patch',
    'minor',
  ])
  expect(bumps('no frontmatter: minor')).toEqual([])
})

test('a feature changeset with no docs change is reported', () => {
  const files: Record<string, string> = {
    '.changeset/a.md': set('New option.'),
    '.changeset/b.md': set('A fix.', 'patch'),
    '.changeset/c.md': set('Internal.\n\n<!-- docs: none, the option is not public yet -->'),
    '.changeset/d.md': set('Bare marker.\n\n<!-- docs: none -->'),
  }
  const read = (p: string) => files[p] ?? ''
  const added = Object.keys(files).map((path) => ({ status: 'A', path }))
  expect(undocumented(added, read)).toEqual(['.changeset/a.md', '.changeset/d.md'])
  expect(undocumented([...added, { status: 'M', path: 'docs/guide/config.md' }], read)).toEqual([])
  // An existing changeset edited, or the version PR deleting them all: not this PR's feature.
  expect(undocumented([{ status: 'M', path: '.changeset/a.md' }], read)).toEqual([])
  expect(undocumented([{ status: 'D', path: '.changeset/a.md' }], read)).toEqual([])
})
