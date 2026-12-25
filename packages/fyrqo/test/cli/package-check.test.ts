import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { rustChecker } from '../../src/cli/package-check.ts'
import { packagesCommand, updatePackages } from '../../src/cli/package-list.ts'
import { packageSource } from '../../src/cli/package-source.ts'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

type Files = Record<string, string | object>

/** An app with these packages installed: the files of each, its package.json without name and version. */
function app(packages: Record<string, Files>, dependencies = Object.keys(packages)): string {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-packages-'))
  roots.push(root)
  const put = (path: string, content: string | object): void => {
    const file = join(root, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content))
  }
  put('package.json', {
    name: 'app',
    dependencies: Object.fromEntries(dependencies.map((name) => [name, '1'])),
  })
  for (const [name, files] of Object.entries(packages))
    for (const [path, content] of Object.entries({ 'package.json': {}, ...files }))
      put(
        `node_modules/${name}/${path}`,
        path === 'package.json' && typeof content === 'object'
          ? { name, version: '1.0.0', ...content }
          : content,
      )
  return root
}

const result = (files: Files, others: Record<string, Files> = {}) => {
  const root = app({ it: files, ...others })
  return rustChecker()(join(root, 'node_modules/it'))
}
const TS = { exports: './src/index.ts' }
const DOUBLE = 'export const double = (n: number): number => n * 2'

describe('what a package ships', () => {
  const entries = (files: Files) => {
    const dir = join(app({ it: files }), 'node_modules/it')
    const { entries, without } = packageSource(dir)
    return { files: [...entries].map(([k, f]) => [k, f.slice(dir.length + 1)]), without }
  }

  test('source by any condition of `exports`, by `source` and by the main file', () => {
    const src = { 'src/index.ts': DOUBLE }
    const found = { files: [['.', 'src/index.ts']], without: undefined }
    const exports = { '.': { '@it/source': './src/index.ts', types: './i.d.ts', import: './i.js' } }
    expect(entries({ 'package.json': { exports }, ...src })).toEqual(found)
    expect(entries({ 'package.json': { source: 'src/index.ts', main: 'i.js' }, ...src })).toEqual(
      found,
    )
    expect(entries({ 'package.json': { main: 'src/index.ts' }, ...src })).toEqual(found)
  })

  test('declarations are no source, and a named file that is not there is none either', () => {
    const none = { files: [], without: '.' }
    expect(entries({ 'index.js': '', 'index.d.ts': '' })).toEqual(none)
    expect(entries({ 'package.json': { source: 'src/index.ts', main: 'i.js' } })).toEqual(none)
  })

  test('source by a source map of one file, inside the package', () => {
    const files = (sources: string[]): Files => ({
      'package.json': { exports: './dist/index.js' },
      'dist/index.js.map': { version: 3, sources },
      'src/index.ts': DOUBLE,
      'src/b.ts': DOUBLE,
    })
    expect(entries(files(['../src/index.ts'])).files).toEqual([['.', 'src/index.ts']])
    expect(entries(files(['../src/index.ts', '../src/b.ts'])).without).toBe('.')
    expect(entries(files(['../../../package.json', '../../other/x.ts'])).without).toBe('.')
    expect(entries(files(['../../../outside.ts'])).without).toBe('.')
  })

  test('subpaths, patterns, and files that hold no code', () => {
    expect(
      entries({
        'package.json': {
          exports: {
            './math': './src/math.ts',
            './lang/*': { source: './src/lang/*', import: './lang/*' },
            './part/*': './src/part/*.ts',
            './style.css': './style.css',
            './package.json': './package.json',
            './types': './types.d.ts',
          },
        },
        'src/math.ts': DOUBLE,
        'src/lang/en.ts': DOUBLE,
        'src/part/a.ts': DOUBLE,
      }),
    ).toEqual({
      files: [
        ['./math', 'src/math.ts'],
        ['./lang/en.js', 'src/lang/en.ts'],
        ['./part/a', 'src/part/a.ts'],
      ],
      without: undefined,
    })
  })
})

describe('what compiles', () => {
  test('source by the rules, over several files', () => {
    expect(
      result({
        'package.json': TS,
        'src/index.ts':
          "import { by } from './by.js'\nexport const twice = (n: number) => by(n, 2)",
        'src/by.ts': 'export const by = (a: number, b: number): number => a * b',
      }),
    ).toBe('compiled')
  })

  test('one refused line keeps the package JavaScript, and is named by its place in the package', () => {
    expect(
      result({
        'package.json': TS,
        'src/index.ts': "import { ok } from './b.ts'\nexport const a = (s: string) => ok(s)",
        'src/b.ts': 'export const ok = (s: string): boolean =>\n  /a/.test(s)',
      }),
    ).toEqual({
      javascript:
        'src/b.ts:2: Regular expressions are not portable: use string methods (`includes`, `startsWith`, `split`, `replaceAll`).',
    })
  })

  test('an export that nothing could import, and types, which nothing has to', () => {
    const exporting = (code: string) => result({ 'package.json': TS, 'src/index.ts': code })
    for (const code of ['export enum A { B }', 'enum A { B }\nexport { A }'])
      expect(exporting(code)).toEqual({
        javascript: "src/index.ts exports the enum `A`, which Rust can't import",
      })
    for (const code of ['export class A {}', 'export namespace A { export const b = 1 }'])
      expect(exporting(code)).not.toBe('compiled')
    for (const types of [
      'export type A = number',
      'export interface A { b: 1 }',
      'type A = 1\nexport type { A }',
      'interface A { b: 1 }\nexport { type A }',
      'export declare const A: number',
    ])
      expect([types, exporting(`${types}\n${DOUBLE}`)]).toEqual([types, 'compiled'])
  })

  test('an entry that passes on what other files and packages export', () => {
    const other: Files = { 'package.json': TS, 'src/index.ts': DOUBLE }
    const files = (index: string): Files => ({
      'package.json': TS,
      'src/index.ts': index,
      'src/a.ts':
        "import { four } from './index.js'\nexport const eight = (n: number) => four(n) * 2",
      'src/four.ts':
        "import { double } from 'other'\nexport const four = (n: number) => double(double(n))",
    })
    const index = "export * from './a.js'\nexport { four } from './four.js'\nexport * from 'other'"
    expect(result(files(index), { other })).toBe('compiled')
    expect(result(files(index), { other: { 'index.js': '' } })).toEqual({
      javascript: 'imports other, which stays JavaScript',
    })
    expect(result(files("export { five } from './four.js'"), { other })).toEqual({
      javascript: 'src/index.ts:1: "./four.js" has no portable export `five`.',
    })
  })

  test('a file that is not on the way from the entry is not read', () => {
    expect(
      result({ 'package.json': TS, 'src/index.ts': DOUBLE, 'src/bench.ts': 'class A {}' }),
    ).toBe('compiled')
  })

  test('no source, no code, and one subpath without source', () => {
    expect(result({ 'index.js': '' })).toEqual({ javascript: 'ships no TypeScript source' })
    expect(result({ 'package.json': { exports: { './a.css': './a.css' } } })).toEqual({
      javascript: 'has no code to import',
    })
    expect(
      result({
        'package.json': { exports: { '.': './src/index.ts', './b': './b.js' } },
        'src/index.ts': DOUBLE,
      }),
    ).toEqual({ javascript: 'ships no TypeScript source of ./b' })
  })

  test('a package follows those that it imports', () => {
    const it: Files = {
      'package.json': TS,
      'src/index.ts':
        "import { double } from 'other'\nexport const four = (n: number) => double(double(n))",
    }
    expect(result(it, { other: { 'package.json': TS, 'src/index.ts': DOUBLE } })).toBe('compiled')
    expect(result(it, { other: { 'index.js': '' } })).toEqual({
      javascript: 'imports other, which stays JavaScript',
    })
    expect(result(it)).toEqual({ javascript: 'imports other, which is not installed' })
    // Types are gone before anything runs.
    const types = { ...it, 'src/index.ts': `import type { A } from 'other'\n${DOUBLE}` }
    expect(result(types)).toBe('compiled')
  })

  test('two packages that import each other stay JavaScript', () => {
    const uses = (name: string): Files => ({
      'package.json': TS,
      'src/index.ts': `import { f } from '${name}'\nexport const g = () => f()`,
    })
    expect(result(uses('other'), { other: uses('it') })).toEqual({
      javascript: 'imports other, which stays JavaScript',
    })
  })

  test('what only a JavaScript server has', () => {
    const code = "import { hostname } from 'node:os'\nexport const host = () => hostname()"
    expect(result({ 'package.json': TS, 'src/index.ts': code })).not.toBe('compiled')
    const bare = code.replace('node:os', 'os')
    expect(result({ 'package.json': TS, 'src/index.ts': bare })).not.toBe('compiled')
  })

  test('a name that the build reads itself', () => {
    expect(result({ 'package.json': TS, 'src/index.ts': 'export const docs = { a: 1 }' })).toEqual({
      javascript: 'src/index.ts exports `docs`, a name the build reads itself',
    })
  })
})

describe('fyrqo packages', () => {
  const run = (
    root: string,
    options: { names?: string[]; target?: string; check?: boolean } = {},
  ) => {
    const lines: string[] = []
    const ok = packagesCommand(root, '1.2.3', {
      names: options.names ?? [],
      target: options.target,
      check: options.check ?? false,
      equivalents: { b: { builtin: 'fyrqo/fmt', note: 'dates' }, c: { crate: 'slug' } },
      log: (line) => lines.push(line.trim()),
    })
    return { ok, lines }
  }
  const PACKAGES: Record<string, Files> = {
    b: { 'package.json': { dependencies: { c: '1' } }, 'index.js': '' },
    a: { 'package.json': TS, 'src/index.ts': DOUBLE },
    c: { 'index.js': '' },
    fyrqo: { 'package.json': { dependencies: { inside: '1' } } },
    inside: { 'index.js': '' },
    'only-mac': { 'package.json': { os: ['darwin'] }, 'index.js': '' },
  }
  const direct = ['b', 'a', 'fyrqo', 'only-mac']
  const none = { rust: { javascript: 'ships no TypeScript source' } }

  test('writes a sorted file without what is of one machine, and Fyrqo itself', () => {
    const root = app(PACKAGES, direct)
    expect(run(root)).toEqual({
      ok: true,
      lines: [
        '1 of 3 npm packages compile to Rust',
        'a 1.0.0: compiles to Rust',
        'b 1.0.0: stays JavaScript, ships no TypeScript source',
        '`fyrqo/fmt` does this in Fyrqo (dates)',
        'and 1 that these bring in: see fyrqo.packages.json',
        'fyrqo.packages.json written',
      ],
    })
    const text = readFileSync(join(root, 'fyrqo.packages.json'), 'utf8')
    expect(JSON.parse(text)).toEqual({
      fyrqo: '1.2.3',
      packages: { 'a@1.0.0': { rust: 'compiled' }, 'b@1.0.0': none, 'c@1.0.0': none },
    })
    expect(text).not.toContain(root)
    // The same packages in another folder, named in another order: the same bytes.
    const other = app(PACKAGES, [...direct].reverse())
    run(other)
    expect(readFileSync(join(other, 'fyrqo.packages.json'), 'utf8')).toBe(text)
    expect(run(root).lines.at(-1)).toBe('fyrqo.packages.json is up to date')
  })

  test('--check writes nothing, and fails on a missing file and an old one', () => {
    const root = app(PACKAGES, direct)
    const file = join(root, 'fyrqo.packages.json')
    expect(run(root, { check: true }).ok).toBe(false)
    expect(existsSync(file)).toBe(false)
    run(root)
    expect(run(root, { check: true }).ok).toBe(true)
    // A checkout with the line ends of Windows is the same list.
    writeFileSync(file, readFileSync(file, 'utf8').replaceAll('\n', '\r\n'))
    expect(run(root, { check: true }).ok).toBe(true)
    writeFileSync(file, readFileSync(file, 'utf8').replace('"compiled"', '"x"'))
    expect(run(root, { check: true })).toMatchObject({ ok: false })
    expect(readFileSync(file, 'utf8')).toContain('"x"')
    expect(updatePackages(root, '1.2.3')).toBe(true)
    expect(updatePackages(root, '1.2.3')).toBe(false)
  })

  test('names narrow what is shown, also of a package that no dependency names', () => {
    const root = app(PACKAGES, ['a'])
    expect(run(root, { names: ['c'] }).lines).toEqual([
      'c 1.0.0: stays JavaScript, ships no TypeScript source',
      'Rust has the crate slug: `fyrqo add crate:slug`',
      'fyrqo.packages.json written',
    ])
    expect(readFileSync(join(root, 'fyrqo.packages.json'), 'utf8')).not.toContain('c@1.0.0')
    expect(() => run(root, { names: ['nowhere'] })).toThrow('nowhere is not installed')
    expect(() => run(root, { target: 'go' })).toThrow('--target is one of rust, not go')
  })
})
