/** Which addresses are no file's, by the names that the folder of the files has. */
import { afterAll, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { listed, nodeFiles } from '../../src/serve/files.ts'

const dir = mkdtempSync(join(tmpdir(), 'fyrqo-files-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
mkdirSync(join(dir, 'docs'))
for (const name of ['index.html', 'about.html', 'plain', 'docs/first.html'])
  writeFileSync(join(dir, name), '')
symlinkSync(join(dir, 'docs'), join(dir, 'linked'))
const files = listed(nodeFiles, dir)

test.each([
  ['/orders', true],
  ['/orders/7', true],
  ['/docs/second', true],
  // A file of that name, and the page of one.
  ['/plain', false],
  ['/about.html', false],
  ['/about', false],
  ['/docs/first', false],
  // What may come later, or was not looked into.
  ['/.well-known/acme', false],
  ['/linked/first', false],
])('%s is no file: %p', (name, none) => {
  expect(files.lacks?.(name)).toBe(none)
  // The two questions that it stands for.
  expect(!files.has?.(name) && !files.has?.(`${name}.html`)).toBe(none)
})
