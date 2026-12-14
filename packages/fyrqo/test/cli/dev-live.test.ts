import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { changeKind, inputWatches } from '../../src/cli/dev.ts'

const temp = mkdtempSync(join(tmpdir(), 'fyrqo-dev-inputs-'))
afterAll(() => rmSync(temp, { recursive: true, force: true }))

const file = (path: string): string => {
  const full = join(temp, path)
  mkdirSync(join(full, '..'), { recursive: true })
  writeFileSync(full, '')
  return full
}

describe('inputWatches', () => {
  const src = join(temp, 'app', 'src')
  const pub = join(temp, 'app', 'public')
  const page = file('app/src/routes/+page.tsx')
  const installed = file('app/node_modules/lib/index.js')
  const outside = file('content/intro.md.ts')
  const linkedCss = file('linked/dist/theme.css')
  const linkedJs = file('linked/dist/index.js')
  mkdirSync(pub, { recursive: true })
  // A linked package: node_modules holds a link to a folder outside the project.
  symlinkSync(join(temp, 'linked'), join(temp, 'app', 'node_modules', 'pkg'), 'dir')
  const viaLink = join(temp, 'app', 'node_modules', 'pkg', 'dist', 'theme.css')

  test('watches what the folder watchers miss, by folder, at its real path', () => {
    const got = inputWatches([page, installed, outside, linkedCss, linkedJs, viaLink], [src, pub])
    expect([...got.keys()].sort()).toEqual(
      [join(temp, 'content'), join(temp, 'linked', 'dist')].sort(),
    )
    expect([...(got.get(join(temp, 'linked', 'dist')) ?? [])].sort()).toEqual([
      'index.js',
      'theme.css',
    ])
  })

  test('leaves out files under the watched folders, installed packages and missing files', () => {
    const got = inputWatches([page, installed, join(temp, 'gone.ts')], [src, pub])
    expect(got.size).toBe(0)
  })
})

describe('changeKind', () => {
  test('only CSS: the stylesheets are swapped', () => {
    expect(changeKind(['/a/app.css', '/b/theme.css'])).toBe('css')
  })
  test('anything else: the page is updated in place', () => {
    expect(changeKind(['/a/app.css', '/a/+page.tsx'])).toBe('update')
    expect(changeKind([null])).toBe('update')
    expect(changeKind([])).toBe('update')
  })
  test('the config: the page reloads', () => {
    expect(changeKind(['/a/fyrqo.config.ts', '/a/app.css'])).toBe('reload')
    expect(changeKind(['C:\\app\\fyrqo.config.js'])).toBe('reload')
    expect(changeKind(['/a/not-fyrqo.config.tsx'])).toBe('update')
  })
})
