import { afterAll, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assertSources, checkSources, compilerOptions, parseJsonc } from '../../src/cli/sources.ts'

const root = mkdtempSync(join(tmpdir(), 'fyrqo-src-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))
const write = (path: string, text: string): void => {
  mkdirSync(join(root, path, '..'), { recursive: true })
  writeFileSync(join(root, path), text)
}

test('parses tsconfig JSONC: comments, trailing commas, strings with slashes', () => {
  expect(parseJsonc('{ // c\n "a": "http://x", /* b */ "c": [1,2,], }')).toEqual({
    a: 'http://x',
    c: [1, 2],
  })
  expect(parseJsonc('{"q": "a\\"//b"}')).toEqual({ q: 'a"//b' })
})

test('follows extends chains', () => {
  write('base.json', '{ "compilerOptions": { "strict": true, "target": "ES2022" } }')
  write(
    'mid.json',
    '{ "extends": "./base.json", "compilerOptions": { "exactOptionalPropertyTypes": true } }',
  )
  write('tsconfig.json', '{ "extends": ["./mid"], "compilerOptions": { "target": "ESNext" } }')
  expect(compilerOptions(join(root, 'tsconfig.json'))).toEqual({
    strict: true,
    exactOptionalPropertyTypes: true,
    target: 'ESNext',
  })
  write('abs/tsconfig.json', JSON.stringify({ extends: join(root, 'base.json') }))
  expect(compilerOptions(join(root, 'abs', 'tsconfig.json'))).toMatchObject({ strict: true })
  // A package's name alone means its tsconfig.json.
  write('node_modules/@acme/preset/package.json', '{ "name": "@acme/preset" }')
  write('node_modules/@acme/preset/tsconfig.json', '{ "compilerOptions": { "strict": true } }')
  write('preset.json', '{ "extends": "@acme/preset" }')
  expect(compilerOptions(join(root, 'preset.json'))).toEqual({ strict: true })
  write('none.json', '{ "extends": "@acme/none" }')
  expect(() => compilerOptions(join(root, 'none.json'))).toThrow('@acme/none')
  write('loop.json', '{ "extends": "./loop.json" }')
  expect(() => compilerOptions(join(root, 'loop.json'))).toThrow('extends itself')
})

test('two presets that extend the same base are not a cycle', () => {
  // An app preset and an organization preset over one base: TypeScript accepts it (5.0, `extends` as a list).
  write('shared/base.json', '{ "compilerOptions": { "strict": true, "target": "ES2022" } }')
  write(
    'shared/app.json',
    '{ "extends": "./base.json", "compilerOptions": { "exactOptionalPropertyTypes": true } }',
  )
  write(
    'shared/org.json',
    '{ "extends": "./base.json", "compilerOptions": { "target": "ESNext" } }',
  )
  write('shared/tsconfig.json', '{ "extends": ["./app.json", "./org.json"] }')
  expect(compilerOptions(join(root, 'shared', 'tsconfig.json'))).toEqual({
    strict: true,
    exactOptionalPropertyTypes: true,
    target: 'ESNext',
  })
  // The same preset named twice, and a base reached at two depths, are fine too.
  write('shared/twice.json', '{ "extends": ["./app.json", "./app.json", "./base.json"] }')
  expect(compilerOptions(join(root, 'shared', 'twice.json'))).toMatchObject({ strict: true })
  mkdirSync(join(root, 'shared', 'src'), { recursive: true })
  expect(checkSources(join(root, 'shared'), join(root, 'shared', 'src'))).toEqual([])
})

test('a real cycle is still refused, whichever file it is entered from', () => {
  write('cycle/a.json', '{ "extends": "./b.json" }')
  write('cycle/b.json', '{ "extends": ["./base.json", "./c.json"] }')
  write('cycle/c.json', '{ "extends": "./a.json" }')
  write('cycle/base.json', '{ "compilerOptions": { "strict": true } }')
  write('cycle/tsconfig.json', '{ "extends": ["./base.json", "./a.json"] }')
  for (const file of ['a.json', 'b.json', 'c.json', 'tsconfig.json'])
    expect(() => compilerOptions(join(root, 'cycle', file))).toThrow(
      /tsconfig extends itself: .*cycle.(a|b|c)\.json/,
    )
})

test('a strict TS app passes; plain JS and loose configs are refused', () => {
  write('src/routes/+page.tsx', 'export default () => null')
  expect(checkSources(root, join(root, 'src'))).toEqual([])
  write('src/lib/old.js', '')
  write('src/lib/node_modules/dep.js', '')
  write('tsconfig.json', '{ "compilerOptions": { "strict": true, "noImplicitAny": false } }')
  expect(checkSources(root, join(root, 'src'))).toEqual([
    'src/lib/old.js: plain JavaScript is not supported; rename it to .ts or .tsx',
    'tsconfig.json: set "compilerOptions.exactOptionalPropertyTypes": true',
    'tsconfig.json: "noImplicitAny": false is not allowed',
  ])
  expect(() => assertSources(root, join(root, 'src'))).toThrow('TypeScript only')
  // Options: the strictness check can be configured or turned off; JS is always refused.
  expect(checkSources(root, join(root, 'src'), { strict: false })).toHaveLength(1)
  expect(checkSources(root, join(root, 'src'), { require: ['strict'] })).toHaveLength(2)
  expect(checkSources(root, join(root, 'src'), { tsconfig: 'nope.json' })).toContain(
    'nope.json is missing: Fyrqo apps need a strict tsconfig',
  )
})
